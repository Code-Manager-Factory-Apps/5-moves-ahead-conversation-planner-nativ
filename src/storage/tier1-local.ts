/**
 * Tier 1: Solo / Personal ($0 forever)
 * Local-first storage + 1-tap Share Sheet JSON export/import.
 * Uses localStorage when available, with an in-memory fallback for non-DOM test runtimes.
 */
import {
  validateStorageKey,
  type ChangeListener,
  type PortableBundle,
  type StorageAdapter,
  type StoredRecord,
} from "./types.ts";

export class LocalShareAdapter<T = Record<string, unknown>> implements StorageAdapter<T> {
  readonly tier = 1 as const;
  private readonly key: string;
  private readonly appId: string;
  private readonly listeners = new Set<ChangeListener<T>>();
  private memoryFallback: Record<string, StoredRecord<T>> = {};

  constructor(appId: string, collection = "records") {
    this.appId = validateStorageKey(appId, "appId");
    const safeCollection = validateStorageKey(collection, "collection");
    this.key = `cmf:t1:${this.appId}:${safeCollection}:v1`;
  }

  private readMap(): Record<string, StoredRecord<T>> {
    try {
      const ls = globalThis.localStorage;
      if (!ls) return { ...this.memoryFallback };
      const raw = ls.getItem(this.key);
      return raw ? (JSON.parse(raw) as Record<string, StoredRecord<T>>) : {};
    } catch {
      return { ...this.memoryFallback };
    }
  }

  private writeMap(map: Record<string, StoredRecord<T>>): void {
    const ls = globalThis.localStorage;
    if (ls) {
      ls.setItem(this.key, JSON.stringify(map));
    } else {
      this.memoryFallback = { ...map };
    }
    const sorted = this.sortRecords(map);
    for (const fn of this.listeners) fn(sorted);
  }

  private sortRecords(map: Record<string, StoredRecord<T>>): StoredRecord<T>[] {
    return Object.values(map).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async list(): Promise<StoredRecord<T>[]> {
    return this.sortRecords(this.readMap());
  }

  async get(id: string): Promise<StoredRecord<T> | null> {
    validateStorageKey(id, "id");
    return this.readMap()[id] ?? null;
  }

  async upsert(id: string, data: T): Promise<StoredRecord<T>> {
    validateStorageKey(id, "id");
    const map = this.readMap();
    const rec: StoredRecord<T> = { id, updatedAt: new Date().toISOString(), data };
    map[id] = rec;
    this.writeMap(map);
    return rec;
  }

  async remove(id: string): Promise<boolean> {
    validateStorageKey(id, "id");
    const map = this.readMap();
    if (!(id in map)) return false;
    delete map[id];
    this.writeMap(map);
    return true;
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
    const map: Record<string, StoredRecord<T>> = mode === "replace" ? {} : this.readMap();
    let count = 0;
    for (const rec of bundle.records) {
      if (!rec || typeof rec.id !== "string" || typeof rec.updatedAt !== "string") continue;
      validateStorageKey(rec.id, "id");
      const prev = map[rec.id];
      if (!prev || rec.updatedAt >= prev.updatedAt) {
        map[rec.id] = rec;
        count += 1;
      }
    }
    this.writeMap(map);
    return count;
  }
}
