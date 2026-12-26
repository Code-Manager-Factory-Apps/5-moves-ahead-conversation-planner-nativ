/**
 * Universal 4-Tier StorageAdapter Contract
 * Design Rule: UI components NEVER import filesystem, Tauri invoke, or DB primitives directly.
 * All reads/writes go strictly through StorageAdapter<T> / planRepository so the app can scale
 * across Tier 1 (Solo Local/Native) -> Tier 2 (Small-Group P2P CRDT) -> Tier 3 -> Tier 4
 * by swapping a single adapter factory call.
 */

export interface StoredRecord<T = Record<string, unknown>> {
  id: string;
  updatedAt: string;
  data: T;
}

export interface PortableBundle<T = Record<string, unknown>> {
  schemaVersion: number;
  appId: string;
  exportedAt: string;
  records: StoredRecord<T>[];
}

export type ChangeListener<T> = (records: StoredRecord<T>[]) => void;

export interface StorageAdapter<T = Record<string, unknown>> {
  readonly tier: 1 | 2 | 3 | 4;
  list(): Promise<StoredRecord<T>[]>;
  get(id: string): Promise<StoredRecord<T> | null>;
  upsert(id: string, data: T): Promise<StoredRecord<T>>;
  remove(id: string): Promise<boolean>;
  subscribe(listener: ChangeListener<T>): () => void;
  exportBundle(): Promise<PortableBundle<T>>;
  importBundle(bundle: PortableBundle<T>, mode?: "merge" | "replace"): Promise<number>;
}

const SAFE_KEY_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Validates that a collection name or record key contains only ASCII alphanumeric
 * characters, hyphens, or underscores (1..=128 chars), preventing path traversal.
 */
export function validateStorageKey(raw: string, label = "key"): string {
  if (!SAFE_KEY_PATTERN.test(raw)) {
    throw new Error(
      `Invalid ${label}: must be 1-128 characters of ASCII alphanumeric, '-' or '_'`
    );
  }
  return raw;
}
