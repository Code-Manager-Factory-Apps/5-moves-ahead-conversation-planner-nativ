/**
 * Plan Repository — Domain-level persistence facade over StorageAdapter<T>.
 * UI layers import `planRepository` or `StorageAdapter` (never direct FS, Tauri invoke, or DB).
 */
import {
  createStorageAdapter,
  type PortableBundle,
  type StorageAdapter,
  type StoredRecord,
} from "./index.ts";

export type ConversationTone = "friendly" | "firm" | "formal" | "informal";
export type ConversationStakes = "low" | "medium" | "high";

export interface ConversationPlanRecord {
  id: string;
  title: string;
  goal: string;
  counterpart: string;
  context: string;
  tone: ConversationTone;
  stakes: ConversationStakes;
  stakesNote?: string;
  objections: string[];
  rootNode: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface RehearsalLogRecord {
  id: string;
  planId: string;
  startedAt: string;
  completedAt: string;
  visitedNodeIds: string[];
  unrehearsedBranchIds: string[];
  riskiestObjection?: string;
  readinessScore: number;
  notes?: string;
}

export interface PairedDeviceRecord {
  id: string;
  deviceName: string;
  roomCode: string;
  pairedAt: string;
  lastSyncedAt?: string;
}

export interface PlanRepositoryAdapters {
  plans: StorageAdapter<ConversationPlanRecord>;
  rehearsals: StorageAdapter<RehearsalLogRecord>;
  devices: StorageAdapter<PairedDeviceRecord>;
}

const APP_ID = "five-moves-ahead";

export class PlanRepository {
  private plansAdapter: StorageAdapter<ConversationPlanRecord>;
  private rehearsalsAdapter: StorageAdapter<RehearsalLogRecord>;
  private devicesAdapter: StorageAdapter<PairedDeviceRecord>;

  constructor(adapters?: Partial<PlanRepositoryAdapters>) {
    this.plansAdapter =
      adapters?.plans ??
      createStorageAdapter<ConversationPlanRecord>({
        tier: 1,
        appId: APP_ID,
        collection: "plans",
      });
    this.rehearsalsAdapter =
      adapters?.rehearsals ??
      createStorageAdapter<RehearsalLogRecord>({
        tier: 1,
        appId: APP_ID,
        collection: "rehearsals",
      });
    this.devicesAdapter =
      adapters?.devices ??
      createStorageAdapter<PairedDeviceRecord>({
        tier: 1,
        appId: APP_ID,
        collection: "devices",
      });
  }

  /**
   * Swaps the plans adapter to a Tier 2 P2P CRDT room (or back to Tier 1)
   * without changing any UI call sites.
   */
  swapPlansAdapter(adapter: StorageAdapter<ConversationPlanRecord>): void {
    this.plansAdapter = adapter;
  }

  getPlansAdapter(): StorageAdapter<ConversationPlanRecord> {
    return this.plansAdapter;
  }

  // --- Named Plans ---

  async listPlans(): Promise<ConversationPlanRecord[]> {
    const rows = await this.plansAdapter.list();
    return rows.map((r: StoredRecord<ConversationPlanRecord>) => r.data);
  }

  async getPlan(id: string): Promise<ConversationPlanRecord | null> {
    const rec = await this.plansAdapter.get(id);
    return rec ? rec.data : null;
  }

  async savePlan(plan: ConversationPlanRecord): Promise<ConversationPlanRecord> {
    const now = new Date().toISOString();
    const normalized: ConversationPlanRecord = {
      ...plan,
      createdAt: plan.createdAt || now,
      updatedAt: now,
    };
    const saved = await this.plansAdapter.upsert(normalized.id, normalized);
    return saved.data;
  }

  async duplicatePlan(
    sourceId: string,
    newId: string,
    newTitle: string
  ): Promise<ConversationPlanRecord | null> {
    const existing = await this.getPlan(sourceId);
    if (!existing) return null;
    const now = new Date().toISOString();
    const copy: ConversationPlanRecord = {
      ...structuredClone(existing),
      id: newId,
      title: newTitle,
      createdAt: now,
      updatedAt: now,
    };
    return this.savePlan(copy);
  }

  async deletePlan(id: string): Promise<boolean> {
    return this.plansAdapter.remove(id);
  }

  subscribePlans(listener: (plans: ConversationPlanRecord[]) => void): () => void {
    return this.plansAdapter.subscribe((records) => {
      listener(records.map((r) => r.data));
    });
  }

  async exportPlansBundle(): Promise<PortableBundle<ConversationPlanRecord>> {
    return this.plansAdapter.exportBundle();
  }

  async importPlansBundle(
    bundle: PortableBundle<ConversationPlanRecord>,
    mode: "merge" | "replace" = "merge"
  ): Promise<number> {
    return this.plansAdapter.importBundle(bundle, mode);
  }

  // --- Rehearsal Logs ---

  async listRehearsalLogs(planId?: string): Promise<RehearsalLogRecord[]> {
    const rows = await this.rehearsalsAdapter.list();
    const logs = rows.map((r) => r.data);
    return planId ? logs.filter((l) => l.planId === planId) : logs;
  }

  async saveRehearsalLog(log: RehearsalLogRecord): Promise<RehearsalLogRecord> {
    const saved = await this.rehearsalsAdapter.upsert(log.id, log);
    return saved.data;
  }

  async deleteRehearsalLog(id: string): Promise<boolean> {
    return this.rehearsalsAdapter.remove(id);
  }

  // --- Paired Devices ---

  async listPairedDevices(): Promise<PairedDeviceRecord[]> {
    const rows = await this.devicesAdapter.list();
    return rows.map((r) => r.data);
  }

  async savePairedDevice(device: PairedDeviceRecord): Promise<PairedDeviceRecord> {
    const saved = await this.devicesAdapter.upsert(device.id, device);
    return saved.data;
  }

  async removePairedDevice(id: string): Promise<boolean> {
    return this.devicesAdapter.remove(id);
  }
}

export function createPlanRepository(
  adapters?: Partial<PlanRepositoryAdapters>
): PlanRepository {
  return new PlanRepository(adapters);
}

export const planRepository = createPlanRepository();
