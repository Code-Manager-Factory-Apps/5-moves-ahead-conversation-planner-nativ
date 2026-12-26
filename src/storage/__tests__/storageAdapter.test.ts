import { test } from "vitest";
import assert from "node:assert/strict";
import {
  LocalShareAdapter,
  NativeTauriAdapter,
  P2pCrdtAdapter,
  createStorageAdapter,
  type PortableBundle,
  type StoredRecord,
  type TauriInvokeFn,
} from "../index.ts";
import {
  createPlanRepository,
  type ConversationPlanRecord,
} from "../planRepository.ts";

function installMockLocalStorage(): Map<string, string> {
  const backing = new Map<string, string>();
  const mockStorage = {
    getItem(key: string): string | null {
      return backing.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      backing.set(key, value);
    },
    removeItem(key: string): void {
      backing.delete(key);
    },
    clear(): void {
      backing.clear();
    },
    key(index: number): string | null {
      return Array.from(backing.keys())[index] ?? null;
    },
    get length(): number {
      return backing.size;
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  return backing;
}

function makeSamplePlan(id: string, title: string): ConversationPlanRecord {
  const now = new Date().toISOString();
  return {
    id,
    title,
    goal: "Renew annual retainer with 15% rate adjustment",
    counterpart: "VP of Operations",
    context: "Quarterly review after 12 months of delivery.",
    tone: "firm",
    stakes: "high",
    objections: ["Budget is frozen", "Need more scope", "Let's revisit next quarter"],
    rootNode: { id: "node-1", speaker: "me", line: "Opening anchor" },
    createdAt: now,
    updatedAt: now,
  };
}

test("Tier 1 LocalShareAdapter supports CRUD, subscriptions, and persistence across reloads", async () => {
  installMockLocalStorage();

  const adapter1 = new LocalShareAdapter<{ name: string }>("test-app", "items");
  const events: number[] = [];
  const unsub = adapter1.subscribe((rows) => events.push(rows.length));

  await adapter1.upsert("item_1", { name: "Alpha" });
  await adapter1.upsert("item-2", { name: "Beta" });
  assert.deepEqual(events, [1, 2]);
  unsub();

  const fetched = await adapter1.get("item_1");
  assert.equal(fetched?.data.name, "Alpha");

  // Simulate app reload by constructing a new adapter reading from the same localStorage
  const adapter2 = new LocalShareAdapter<{ name: string }>("test-app", "items");
  const reloaded = await adapter2.list();
  assert.equal(reloaded.length, 2);
  assert.ok(reloaded.some((r) => r.id === "item_1" && r.data.name === "Alpha"));
  assert.ok(reloaded.some((r) => r.id === "item-2" && r.data.name === "Beta"));

  const removed = await adapter2.remove("item_1");
  assert.equal(removed, true);
  assert.equal(await adapter2.remove("item_1"), false);
  assert.equal((await adapter2.list()).length, 1);
});

test("Storage keys reject path traversal and invalid characters", async () => {
  installMockLocalStorage();
  const adapter = createStorageAdapter<{ v: number }>({
    tier: 1,
    appId: "test-app",
    collection: "plans",
    preferNative: false,
  });

  for (const badKey of ["", "../etc", "a/b", "a\\b", "foo.json", "bad key"]) {
    await assert.rejects(() => adapter.get(badKey), /Invalid id/);
    await assert.rejects(() => adapter.upsert(badKey, { v: 1 }), /Invalid id/);
    await assert.rejects(() => adapter.remove(badKey), /Invalid id/);
  }
});

test("LWW merge importBundle and exportBundle work across Tier 1 and Tier 2", async () => {
  installMockLocalStorage();
  const tier1 = new LocalShareAdapter<{ title: string }>("test-app", "lww");

  const older: StoredRecord<{ title: string }> = {
    id: "plan_a",
    updatedAt: "2026-12-26T10:00:00.000Z",
    data: { title: "Older Title" },
  };
  const newer: StoredRecord<{ title: string }> = {
    id: "plan_a",
    updatedAt: "2026-12-26T12:00:00.000Z",
    data: { title: "Newer Title" },
  };
  const stale: StoredRecord<{ title: string }> = {
    id: "plan_a",
    updatedAt: "2026-12-26T09:00:00.000Z",
    data: { title: "Stale Title" },
  };

  await tier1.importBundle({
    schemaVersion: 1,
    appId: "test-app",
    exportedAt: "2026-12-26T10:00:00.000Z",
    records: [older],
  });
  assert.equal((await tier1.get("plan_a"))?.data.title, "Older Title");

  // Newer overwrites older
  await tier1.importBundle({
    schemaVersion: 1,
    appId: "test-app",
    exportedAt: "2026-12-26T12:00:00.000Z",
    records: [newer],
  });
  assert.equal((await tier1.get("plan_a"))?.data.title, "Newer Title");

  // Stale does NOT overwrite newer
  await tier1.importBundle({
    schemaVersion: 1,
    appId: "test-app",
    exportedAt: "2026-12-26T13:00:00.000Z",
    records: [stale],
  });
  assert.equal((await tier1.get("plan_a"))?.data.title, "Newer Title");

  // Export and import into Tier 2 P2P CRDT adapter
  const bundle: PortableBundle<{ title: string }> = await tier1.exportBundle();
  const tier2 = new P2pCrdtAdapter<{ title: string }>({
    appId: "test-app",
    roomCode: "ROOM42",
    roomSecret: "secret99",
  });
  assert.match(tier2.getInviteUri(), /^cmf-p2p:\/\/test-app\?room=ROOM42&k=secret99$/);

  const applied = await tier2.importBundle(bundle, "merge");
  assert.equal(applied, 1);
  assert.equal((await tier2.get("plan_a"))?.data.title, "Newer Title");

  // Replace mode clears old records not present in bundle
  await tier2.upsert("plan_b", { title: "Temporary" });
  assert.equal((await tier2.list()).length, 2);
  await tier2.importBundle(bundle, "replace");
  assert.equal((await tier2.list()).length, 1);
  assert.equal(await tier2.get("plan_b"), null);
  tier2.close();
});

test("NativeTauriAdapter routes through Tauri IPC when invokeFn is available", async () => {
  const nativeStore = new Map<string, StoredRecord<{ label: string }>>();
  const invokeCalls: string[] = [];

  const mockInvoke: TauriInvokeFn = async <R>(
    cmd: string,
    args?: Record<string, unknown>
  ): Promise<R> => {
    invokeCalls.push(cmd);
    if (cmd === "storage_list") {
      return Array.from(nativeStore.values()) as unknown as R;
    }
    if (cmd === "storage_get") {
      return (nativeStore.get(String(args?.key)) ?? null) as unknown as R;
    }
    if (cmd === "storage_put") {
      const rec = args?.record as StoredRecord<{ label: string }>;
      nativeStore.set(String(args?.key), rec);
      return rec as unknown as R;
    }
    if (cmd === "storage_delete") {
      return nativeStore.delete(String(args?.key)) as unknown as R;
    }
    throw new Error(`Unexpected command: ${cmd}`);
  };

  const nativeAdapter = new NativeTauriAdapter<{ label: string }>({
    appId: "test-app",
    collection: "plans",
    invokeFn: mockInvoke,
  });

  await nativeAdapter.upsert("p1", { label: "Native Plan" });
  const got = await nativeAdapter.get("p1");
  assert.equal(got?.data.label, "Native Plan");
  assert.equal(await nativeAdapter.remove("p1"), true);
  assert.equal(await nativeAdapter.get("p1"), null);
  assert.ok(invokeCalls.includes("storage_put"));
  assert.ok(invokeCalls.includes("storage_get"));
  assert.ok(invokeCalls.includes("storage_delete"));
});

test("PlanRepository manages named plans, rehearsal logs, paired devices, and reload persistence", async () => {
  installMockLocalStorage();

  const repo1 = createPlanRepository();
  const plan = makeSamplePlan("retainer_2026", "Annual Retainer Renewal");
  await repo1.savePlan(plan);
  await repo1.duplicatePlan("retainer_2026", "retainer_copy", "Annual Retainer (Alt)");

  await repo1.saveRehearsalLog({
    id: "reh_1",
    planId: "retainer_2026",
    startedAt: "2026-12-26T10:00:00.000Z",
    completedAt: "2026-12-26T10:05:00.000Z",
    visitedNodeIds: ["node-1", "node-2"],
    unrehearsedBranchIds: ["node-3"],
    riskiestObjection: "Budget is frozen",
    readinessScore: 72,
  });

  await repo1.savePairedDevice({
    id: "dev_1",
    deviceName: "Teammate Phone",
    roomCode: "SYNC88",
    pairedAt: "2026-12-26T10:00:00.000Z",
  });

  // Simulate reload with a fresh PlanRepository
  const repo2 = createPlanRepository();
  const plans = await repo2.listPlans();
  assert.equal(plans.length, 2);
  assert.equal((await repo2.getPlan("retainer_copy"))?.title, "Annual Retainer (Alt)");

  const logs = await repo2.listRehearsalLogs("retainer_2026");
  assert.equal(logs.length, 1);
  assert.equal(logs[0].readinessScore, 72);

  const devices = await repo2.listPairedDevices();
  assert.equal(devices.length, 1);
  assert.equal(devices[0].deviceName, "Teammate Phone");

  assert.equal(await repo2.removePairedDevice("dev_1"), true);
  assert.equal((await repo2.listPairedDevices()).length, 0);
});
