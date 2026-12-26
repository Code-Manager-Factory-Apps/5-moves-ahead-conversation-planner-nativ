/**
 * Multi-Stage StorageAdapter Factory
 * Default to Zero-Backend First: Tier 1 (Native atomic JSON / localStorage) or Tier 2 (P2P CRDT).
 */
import type { StorageAdapter } from "./types.ts";
import { LocalShareAdapter } from "./tier1-local.ts";
import { P2pCrdtAdapter, type P2pRoomConfig } from "./tier2-p2p-crdt.ts";
import { NativeTauriAdapter, type TauriInvokeFn } from "./tierNative.ts";

export {
  validateStorageKey,
  type ChangeListener,
  type PortableBundle,
  type StorageAdapter,
  type StoredRecord,
} from "./types.ts";
export { LocalShareAdapter } from "./tier1-local.ts";
export { P2pCrdtAdapter, type P2pRoomConfig } from "./tier2-p2p-crdt.ts";
export {
  NativeTauriAdapter,
  isTauriRuntime,
  type NativeAdapterOptions,
  type TauriInvokeFn,
} from "./tierNative.ts";

export type AdapterOptions =
  | {
      tier: 1;
      appId: string;
      collection?: string;
      preferNative?: boolean;
      invokeFn?: TauriInvokeFn;
    }
  | ({ tier: 2 } & P2pRoomConfig);

export function createStorageAdapter<T = Record<string, unknown>>(
  opts: AdapterOptions
): StorageAdapter<T> {
  if (opts.tier === 1) {
    if (opts.preferNative === false) {
      return new LocalShareAdapter<T>(opts.appId, opts.collection ?? "records");
    }
    return new NativeTauriAdapter<T>({
      appId: opts.appId,
      collection: opts.collection ?? "records",
      invokeFn: opts.invokeFn,
    });
  }
  if (opts.tier === 2) {
    return new P2pCrdtAdapter<T>(opts);
  }
  throw new Error(
    "This offline-first application supports Tier 1 (local/native) and Tier 2 (P2P) storage."
  );
}
