/**
 * Native Tauri StorageAdapter<T>
 * Uses Tauri v2 IPC commands (`storage_list`, `storage_get`, `storage_put`, `storage_delete`)
 * backed by the pure-Rust atomic JSON store in `app_data_dir` when running inside Tauri,
 * and falls back transparently to LocalShareAdapter<T> in web or Node test runtimes.
 */
import { LocalShareAdapter } from "./tier1-local.ts";
import {
  validateStorageKey,
  type ChangeListener,
  type PortableBundle,
  type StorageAdapter,
  type StoredRecord,
} from "./types.ts";

export type TauriInvokeFn = <R = unknown>(
  cmd: string,
  args?: Record<string, unknown>
) => Promise<R>;

export interface NativeAdapterOptions {
  appId: string;
  collection: string;
  /** Optional custom invoke function for testing native IPC without a Tauri WebView. */
  invokeFn?: TauriInvokeFn;
}

export function isTauriRuntime(): boolean {
  return (
    typeof globalThis !== "undefined" &&
    typeof (globalThis as Record<string, unknown>).window === "object" &&
    (globalThis as { window?: Record<string, unknown> }).window !== null &&
    "__TAURI_INTERNALS__" in ((globalThis as { window?: Record<string, unknown> }).window ?? {})
  );
}

async function resolveTauriInvoke(override?: TauriInvokeFn): Promise<TauriInvokeFn | null> {
  if (override) return override;
  if (!isTauriRuntime()) return null;
  const mod = await import("@tauri-apps/api/core");
  return mod.invoke;
}

export class NativeTauriAdapter<T = Record<string, unknown>> implements StorageAdapter<T> {
  readonly tier = 1 as const;
  private readonly appId: string;
  private readonly collection: string;
  private readonly invokeOverride?: TauriInvokeFn;
  private readonly fallback: LocalShareAdapter<T>;
  private readonly listeners = new Set<ChangeListener<T>>();

  constructor(opts: NativeAdapterOptions) {
    this.appId = validateStorageKey(opts.appId, "appId");
    this.collection = validateStorageKey(opts.collection, "collection");
    this.invokeOverride = opts.invokeFn;
    this.fallback = new LocalShareAdapter<T>(this.appId, this.collection);
    this.fallback.subscribe((records) => {
      for (const fn of this.listeners) fn(records);
    });
  }

  private async notifyListenersFromNative(invoke: TauriInvokeFn): Promise<void> {
    const records = await invoke<StoredRecord<T>[]>("storage_list", {
      collection: this.collection,
    });
    for (const fn of this.listeners) fn(records);
  }

  async list(): Promise<StoredRecord<T>[]> {
    const invoke = await resolveTauriInvoke(this.invokeOverride);
    if (!invoke) return this.fallback.list();
    return invoke<StoredRecord<T>[]>("storage_list", { collection: this.collection });
  }

  async get(id: string): Promise<StoredRecord<T> | null> {
    validateStorageKey(id, "id");
    const invoke = await resolveTauriInvoke(this.invokeOverride);
    if (!invoke) return this.fallback.get(id);
    return invoke<StoredRecord<T> | null>("storage_get", {
      collection: this.collection,
      key: id,
    });
  }

  async upsert(id: string, data: T): Promise<StoredRecord<T>> {
    validateStorageKey(id, "id");
    const invoke = await resolveTauriInvoke(this.invokeOverride);
    if (!invoke) return this.fallback.upsert(id, data);
    const record: StoredRecord<T> = {
      id,
      updatedAt: new Date().toISOString(),
      data,
    };
    const saved = await invoke<StoredRecord<T>>("storage_put", {
      collection: this.collection,
      key: id,
      record,
    });
    await this.notifyListenersFromNative(invoke);
    return saved;
  }

  async remove(id: string): Promise<boolean> {
    validateStorageKey(id, "id");
    const invoke = await resolveTauriInvoke(this.invokeOverride);
    if (!invoke) return this.fallback.remove(id);
    const removed = await invoke<boolean>("storage_delete", {
      collection: this.collection,
      key: id,
    });
    if (removed) {
      await this.notifyListenersFromNative(invoke);
    }
    return removed;
  }

  subscribe(listener: ChangeListener<T>): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async exportBundle(): Promise<PortableBundle<T>> {
    return {
      schemaVersion: 1,
      appId: this.appId,
      exportedAt: new Date().toISOString(),
      records: await this.list(),
    };
  }

  async importBundle(bundle: PortableBundle<T>, mode: "merge" | "replace" = "merge"): Promise<number> {
    if (!bundle || bundle.schemaVersion !== 1 || !Array.isArray(bundle.records)) {
      throw new Error("Invalid portable bundle");
    }
    const invoke = await resolveTauriInvoke(this.invokeOverride);
    if (!invoke) return this.fallback.importBundle(bundle, mode);

    const existing = await this.list();
    const existingMap = new Map<string, StoredRecord<T>>();
    for (const rec of existing) {
      existingMap.set(rec.id, rec);
    }

    if (mode === "replace") {
      const incomingIds = new Set(
        bundle.records.filter((r) => r && typeof r.id === "string").map((r) => r.id)
      );
      for (const oldRec of existing) {
        if (!incomingIds.has(oldRec.id)) {
          await invoke<boolean>("storage_delete", {
            collection: this.collection,
            key: oldRec.id,
          });
        }
      }
      existingMap.clear();
    }

    let applied = 0;
    for (const rec of bundle.records) {
      if (!rec || typeof rec.id !== "string" || typeof rec.updatedAt !== "string") continue;
      validateStorageKey(rec.id, "id");
      const prev = existingMap.get(rec.id);
      if (!prev || rec.updatedAt >= prev.updatedAt) {
        await invoke<StoredRecord<T>>("storage_put", {
          collection: this.collection,
          key: rec.id,
          record: rec,
        });
        existingMap.set(rec.id, rec);
        applied += 1;
      }
    }
    await this.notifyListenersFromNative(invoke);
    return applied;
  }
}
