/**
 * Serverless P2P LAN/CRDT Sync Service & Offline Pairing Codec.
 *
 * Implements:
 * - Short room-code & invite-URI codec (fma-p2p:// & cmf-p2p://)
 * - Tier 2 P2pCrdtAdapter<T> (LWW-CRDT merge + BroadcastChannel/localStorage/in-memory fallback)
 * - Paired-devices persistence with unpair key revocation
 * - Tauri v2 IPC bridge to Rust ChaCha20-Poly1305 LAN TCP sync & UDP discovery
 */

import { renderQrSvg, renderQrSvgDataUrl, type QrSvgOptions } from "./qrEncoder";

// ---------------------------------------------------------------------------
// 4-Tier StorageAdapter<T> Contract (aligned with Tier 2 P2pCrdtAdapter)
// ---------------------------------------------------------------------------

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

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function createDefaultKeyValueStore(): KeyValueStore {
  if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
    return globalThis.localStorage;
  }
  const mem = new Map<string, string>();
  return {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => {
      mem.set(k, v);
    },
    removeItem: (k) => {
      mem.delete(k);
    },
  };
}

export interface P2pRoomConfig {
  appId: string;
  roomCode: string;
  roomSecret?: string;
  signalingUrls?: string[];
  kvStore?: KeyValueStore;
  yMap?: {
    get(k: string): unknown;
    set(k: string, v: unknown): void;
    delete(k: string): void;
    forEach(cb: (v: unknown, k: string) => void): void;
    observe(cb: () => void): void;
    unobserve(cb: () => void): void;
  };
}

function lwwWins<T>(incoming: StoredRecord<T>, existing: StoredRecord<T> | undefined): boolean {
  if (!existing) return true;
  if (incoming.updatedAt > existing.updatedAt) return true;
  if (incoming.updatedAt < existing.updatedAt) return false;
  // Deterministic tie-breaker for identical timestamps so merge order never diverges
  return JSON.stringify(incoming.data) > JSON.stringify(existing.data);
}

export class P2pCrdtAdapter<T = Record<string, unknown>> implements StorageAdapter<T> {
  readonly tier = 2 as const;
  private readonly cfg: P2pRoomConfig;
  private readonly storageKey: string;
  private readonly kv: KeyValueStore;
  private readonly listeners = new Set<ChangeListener<T>>();
  private readonly channel: BroadcastChannel | null;

  constructor(cfg: P2pRoomConfig) {
    this.cfg = cfg;
    this.kv = cfg.kvStore ?? createDefaultKeyValueStore();
    this.storageKey = `cmf:t2:${cfg.appId}:${normalizeRoomCode(cfg.roomCode)}:v1`;
    this.channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(this.storageKey) : null;
    if (this.channel) {
      this.channel.onmessage = (ev) => {
        if (ev.data && typeof ev.data === "object") {
          void this.importBundle(ev.data as PortableBundle<T>, "merge");
        }
      };
    }
    if (this.cfg.yMap) {
      this.cfg.yMap.observe(() => {
        void this.list().then((rows) => {
          for (const fn of this.listeners) fn(rows);
        });
      });
    }
  }

  getInviteUri(): string {
    return buildInviteUri({
      appId: this.cfg.appId,
      roomCode: this.cfg.roomCode,
      roomSecret: this.cfg.roomSecret,
    });
  }

  close(): void {
    if (this.channel) {
      this.channel.close();
    }
    this.listeners.clear();
  }

  private readFallback(): Record<string, StoredRecord<T>> {
    try {
      const raw = this.kv.getItem(this.storageKey);
      return raw ? (JSON.parse(raw) as Record<string, StoredRecord<T>>) : {};
    } catch {
      return {};
    }
  }

  private writeFallback(map: Record<string, StoredRecord<T>>, broadcast = true): void {
    this.kv.setItem(this.storageKey, JSON.stringify(map));
    const sorted = Object.values(map).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    for (const fn of this.listeners) fn(sorted);
    if (broadcast && this.channel) {
      this.channel.postMessage({
        schemaVersion: 1,
        appId: this.cfg.appId,
        exportedAt: new Date().toISOString(),
        records: sorted,
      });
    }
  }

  async list(): Promise<StoredRecord<T>[]> {
    if (this.cfg.yMap) {
      const out: StoredRecord<T>[] = [];
      this.cfg.yMap.forEach((v) => {
        if (v && typeof v === "object") out.push(v as StoredRecord<T>);
      });
      return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
    return Object.values(this.readFallback()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async get(id: string): Promise<StoredRecord<T> | null> {
    if (this.cfg.yMap) {
      return (this.cfg.yMap.get(id) as StoredRecord<T> | undefined) ?? null;
    }
    return this.readFallback()[id] ?? null;
  }

  async upsert(id: string, data: T, updatedAt?: string): Promise<StoredRecord<T>> {
    const rec: StoredRecord<T> = {
      id,
      updatedAt: updatedAt ?? new Date().toISOString(),
      data,
    };
    if (this.cfg.yMap) {
      this.cfg.yMap.set(id, rec);
      return rec;
    }
    const map = this.readFallback();
    map[id] = rec;
    this.writeFallback(map);
    return rec;
  }

  async remove(id: string): Promise<boolean> {
    if (this.cfg.yMap) {
      if (!this.cfg.yMap.get(id)) return false;
      this.cfg.yMap.delete(id);
      return true;
    }
    const map = this.readFallback();
    if (!(id in map)) return false;
    delete map[id];
    this.writeFallback(map);
    return true;
  }

  subscribe(listener: ChangeListener<T>): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async exportBundle(): Promise<PortableBundle<T>> {
    return {
      schemaVersion: 1,
      appId: this.cfg.appId,
      exportedAt: new Date().toISOString(),
      records: await this.list(),
    };
  }

  async importBundle(bundle: PortableBundle<T>, mode: "merge" | "replace" = "merge"): Promise<number> {
    if (!bundle || bundle.schemaVersion !== 1 || !Array.isArray(bundle.records)) {
      throw new Error("Invalid CRDT portable bundle");
    }
    if (this.cfg.yMap) {
      let applied = 0;
      for (const rec of bundle.records) {
        const prev = this.cfg.yMap.get(rec.id) as StoredRecord<T> | undefined;
        if (lwwWins(rec, prev)) {
          this.cfg.yMap.set(rec.id, rec);
          applied += 1;
        }
      }
      return applied;
    }
    const map: Record<string, StoredRecord<T>> = mode === "replace" ? {} : this.readFallback();
    let applied = 0;
    for (const rec of bundle.records) {
      const prev = map[rec.id];
      if (lwwWins(rec, prev)) {
        map[rec.id] = rec;
        applied += 1;
      }
    }
    if (applied > 0 || mode === "replace") {
      this.writeFallback(map, false);
    }
    return applied;
  }
}

// ---------------------------------------------------------------------------
// Short Room-Code & Invite-URI Codec
// ---------------------------------------------------------------------------

export const DEFAULT_APP_ID = "five-moves-ahead";
const ROOM_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const ROOM_CODE_REGEX = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    throw new Error("Secure random number generator unavailable");
  }
  return bytes;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Generate a human-friendly 6-character room code formatted as XXX-XXX.
 */
export function generateRoomCode(): string {
  const bytes = randomBytes(6);
  let raw = "";
  for (let i = 0; i < 6; i += 1) {
    raw += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
  }
  return `${raw.slice(0, 3)}-${raw.slice(3, 6)}`;
}

/**
 * Generate a 256-bit ephemeral room secret encoded as URL-safe base64.
 */
export function generateRoomSecret(): string {
  return toBase64Url(randomBytes(32));
}

/**
 * Normalize a room code (uppercase, strip hyphens/spaces).
 */
export function normalizeRoomCode(code: string): string {
  return code.trim().toUpperCase().replace(/[\s-]+/g, "");
}

/**
 * Format a normalized 6-char room code as XXX-XXX for display.
 */
export function formatRoomCode(code: string): string {
  const norm = normalizeRoomCode(code);
  if (norm.length !== 6) return norm;
  return `${norm.slice(0, 3)}-${norm.slice(3, 6)}`;
}

export function isValidRoomCode(code: string): boolean {
  return ROOM_CODE_REGEX.test(normalizeRoomCode(code));
}

export interface InviteUriParams {
  appId?: string;
  roomCode: string;
  roomSecret?: string;
  planId?: string;
  hostName?: string;
  lanAddr?: string;
}

export interface ParsedInviteUri {
  scheme: "fma-p2p" | "cmf-p2p";
  appId: string;
  roomCode: string;
  formattedRoomCode: string;
  roomSecret: string;
  planId?: string;
  hostName?: string;
  lanAddr?: string;
}

/**
 * Encode a serverless P2P pairing invite URI suitable for QR codes or direct sharing.
 */
export function buildInviteUri(params: InviteUriParams): string {
  const normCode = normalizeRoomCode(params.roomCode);
  if (!isValidRoomCode(normCode)) {
    throw new Error(`Invalid room code: "${params.roomCode}"`);
  }
  const query = new URLSearchParams();
  query.set("r", formatRoomCode(normCode));
  if (params.roomSecret) query.set("k", params.roomSecret);
  if (params.planId) query.set("p", params.planId);
  if (params.hostName) query.set("n", params.hostName);
  if (params.lanAddr) query.set("a", params.lanAddr);

  const host = params.appId ?? DEFAULT_APP_ID;
  return `fma-p2p://${host}?${query.toString()}`;
}

/**
 * Parse and validate an fma-p2p:// or cmf-p2p:// invite URI.
 */
export function parseInviteUri(uri: string): ParsedInviteUri {
  const trimmed = uri.trim();
  const match = /^(fma-p2p|cmf-p2p):\/\/([^?]+)\?(.*)$/i.exec(trimmed);
  if (!match) {
    throw new Error("Invalid P2P invite URI format");
  }
  const scheme = match[1].toLowerCase() as "fma-p2p" | "cmf-p2p";
  const appId = match[2];
  const params = new URLSearchParams(match[3]);

  const rawRoom = params.get("r") ?? params.get("room") ?? "";
  const roomCode = normalizeRoomCode(rawRoom);
  if (!isValidRoomCode(roomCode)) {
    throw new Error("Invite URI is missing a valid room code");
  }
  const roomSecret = params.get("k") ?? "";
  if (!roomSecret) {
    throw new Error("Invite URI is missing the room secret");
  }

  return {
    scheme,
    appId,
    roomCode,
    formattedRoomCode: formatRoomCode(roomCode),
    roomSecret,
    planId: params.get("p") ?? undefined,
    hostName: params.get("n") ?? undefined,
    lanAddr: params.get("a") ?? undefined,
  };
}

// ---------------------------------------------------------------------------
// Paired-Devices Persistence & Unpair Key Revocation
// ---------------------------------------------------------------------------

export interface PairedDevice {
  deviceId: string;
  deviceName: string;
  roomCode: string;
  roomSecret: string;
  lanAddr?: string;
  planId?: string;
  pairedAt: string;
  lastSyncedAt?: string;
}

const PAIRED_DEVICES_STORAGE_KEY = "fma:p2p:paired-devices:v1";
const REVOKED_ROOMS_STORAGE_KEY = "fma:p2p:revoked-rooms:v1";

export class PairedDevicesStore {
  private readonly kv: KeyValueStore;

  constructor(kv?: KeyValueStore) {
    this.kv = kv ?? createDefaultKeyValueStore();
  }

  listDevices(): PairedDevice[] {
    try {
      const raw = this.kv.getItem(PAIRED_DEVICES_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as PairedDevice[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  getDevice(deviceId: string): PairedDevice | null {
    return this.listDevices().find((d) => d.deviceId === deviceId) ?? null;
  }

  listRevokedRooms(): string[] {
    try {
      const raw = this.kv.getItem(REVOKED_ROOMS_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as string[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  isRoomRevoked(roomCode: string): boolean {
    const norm = normalizeRoomCode(roomCode);
    return this.listRevokedRooms().includes(norm);
  }

  addOrUpdateDevice(device: PairedDevice): PairedDevice {
    const normRoom = normalizeRoomCode(device.roomCode);
    if (this.isRoomRevoked(normRoom)) {
      throw new Error(`Room ${formatRoomCode(normRoom)} has been revoked and cannot be re-paired`);
    }
    const devices = this.listDevices().filter((d) => d.deviceId !== device.deviceId);
    const saved: PairedDevice = { ...device, roomCode: normRoom };
    devices.push(saved);
    this.kv.setItem(PAIRED_DEVICES_STORAGE_KEY, JSON.stringify(devices));
    return saved;
  }

  markSynced(deviceId: string, syncedAt = new Date().toISOString()): PairedDevice | null {
    const devices = this.listDevices();
    const idx = devices.findIndex((d) => d.deviceId === deviceId);
    if (idx === -1) return null;
    devices[idx] = { ...devices[idx], lastSyncedAt: syncedAt };
    this.kv.setItem(PAIRED_DEVICES_STORAGE_KEY, JSON.stringify(devices));
    return devices[idx];
  }

  /**
   * Unpair a device: revokes its local room secret and removes it from the paired list.
   */
  unpairDevice(deviceId: string): { removed: boolean; revokedRoomCode: string | null } {
    const devices = this.listDevices();
    const target = devices.find((d) => d.deviceId === deviceId);
    if (!target) {
      return { removed: false, revokedRoomCode: null };
    }

    const revokedRoom = normalizeRoomCode(target.roomCode);
    // Clear secret in memory before removing
    target.roomSecret = "";

    const remaining = devices.filter((d) => d.deviceId !== deviceId);
    this.kv.setItem(PAIRED_DEVICES_STORAGE_KEY, JSON.stringify(remaining));

    const revoked = new Set(this.listRevokedRooms());
    revoked.add(revokedRoom);
    this.kv.setItem(REVOKED_ROOMS_STORAGE_KEY, JSON.stringify(Array.from(revoked)));

    return { removed: true, revokedRoomCode: revokedRoom };
  }
}

// ---------------------------------------------------------------------------
// Transport Abstraction (Tauri Native Rust AEAD TCP/UDP or Fallback)
// ---------------------------------------------------------------------------

export interface P2pTransport {
  startSession?(input: {
    roomCode: string;
    roomSecret: string;
    deviceId: string;
    deviceName: string;
    bundleJson: string;
  }): Promise<{ tcpPort: number; lanAddr?: string }>;
  stopSession?(): Promise<void>;
  syncWithPeer(input: {
    peerAddr: string;
    roomCode: string;
    roomSecret: string;
    bundleJson: string;
  }): Promise<{ remoteBundleJson: string; peerDeviceId: string; peerDeviceName: string }>;
  revokeRoom(roomCode: string): Promise<void>;
}

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function createTauriTransport(): Promise<P2pTransport> {
  const { invoke } = await import("@tauri-apps/api/core");
  return {
    async startSession(input) {
      const res = await invoke<{ tcp_port: number; lan_addr?: string }>("p2p_start_session", {
        config: {
          room_code: input.roomCode,
          room_secret: input.roomSecret,
          device_id: input.deviceId,
          device_name: input.deviceName,
          bundle_json: input.bundleJson,
        },
      });
      return { tcpPort: res.tcp_port, lanAddr: res.lan_addr };
    },
    async stopSession() {
      await invoke("p2p_stop_session");
    },
    async syncWithPeer(input) {
      const res = await invoke<{
        remote_bundle_json: string;
        peer_device_id: string;
        peer_device_name: string;
      }>("p2p_sync_with_peer", {
        peerAddr: input.peerAddr,
        roomCode: input.roomCode,
        roomSecret: input.roomSecret,
        bundleJson: input.bundleJson,
      });
      return {
        remoteBundleJson: res.remote_bundle_json,
        peerDeviceId: res.peer_device_id,
        peerDeviceName: res.peer_device_name,
      };
    },
    async revokeRoom(roomCode) {
      await invoke("p2p_revoke_room", { roomCode });
    },
  };
}

// ---------------------------------------------------------------------------
// High-Level P2P Sync Coordinator
// ---------------------------------------------------------------------------

export interface PairingSession {
  roomCode: string;
  formattedRoomCode: string;
  roomSecret: string;
  inviteUri: string;
  qrSvg: string;
  qrDataUrl: string;
  tcpPort?: number;
  lanAddr?: string;
}

export interface P2pSyncServiceOptions {
  appId?: string;
  deviceId?: string;
  deviceName?: string;
  kvStore?: KeyValueStore;
  transport?: P2pTransport;
}

export class P2pSyncService<T = Record<string, unknown>> {
  readonly appId: string;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly pairedStore: PairedDevicesStore;
  private readonly kv: KeyValueStore;
  private readonly adapters = new Map<string, P2pCrdtAdapter<T>>();
  private transport: P2pTransport | null;

  constructor(options: P2pSyncServiceOptions = {}) {
    this.appId = options.appId ?? DEFAULT_APP_ID;
    this.deviceId = options.deviceId ?? `dev-${toBase64Url(randomBytes(6))}`;
    this.deviceName = options.deviceName ?? "My Device";
    this.kv = options.kvStore ?? createDefaultKeyValueStore();
    this.pairedStore = new PairedDevicesStore(this.kv);
    this.transport = options.transport ?? null;
  }

  private async resolveTransport(): Promise<P2pTransport | null> {
    if (this.transport) return this.transport;
    if (isTauriRuntime()) {
      this.transport = await createTauriTransport();
      return this.transport;
    }
    return null;
  }

  getRoomAdapter(roomCode: string, roomSecret?: string): P2pCrdtAdapter<T> {
    const norm = normalizeRoomCode(roomCode);
    const existing = this.adapters.get(norm);
    if (existing) return existing;
    const adapter = new P2pCrdtAdapter<T>({
      appId: this.appId,
      roomCode: norm,
      roomSecret,
      kvStore: this.kv,
    });
    this.adapters.set(norm, adapter);
    return adapter;
  }

  /**
   * Create a new pairing session with an ephemeral room secret and offline SVG QR code.
   */
  async createPairingSession(options: {
    planId?: string;
    initialPlan?: { id: string; data: T; updatedAt?: string };
    qrOptions?: QrSvgOptions;
  } = {}): Promise<PairingSession> {
    const formattedRoomCode = generateRoomCode();
    const roomCode = normalizeRoomCode(formattedRoomCode);
    const roomSecret = generateRoomSecret();
    const adapter = this.getRoomAdapter(roomCode, roomSecret);

    if (options.initialPlan) {
      await adapter.upsert(options.initialPlan.id, options.initialPlan.data, options.initialPlan.updatedAt);
    }

    let tcpPort: number | undefined;
    let lanAddr: string | undefined;
    const transport = await this.resolveTransport();
    if (transport?.startSession) {
      const bundle = await adapter.exportBundle();
      const started = await transport.startSession({
        roomCode,
        roomSecret,
        deviceId: this.deviceId,
        deviceName: this.deviceName,
        bundleJson: JSON.stringify(bundle),
      });
      tcpPort = started.tcpPort;
      lanAddr = started.lanAddr;
    }

    const inviteUri = buildInviteUri({
      appId: this.appId,
      roomCode,
      roomSecret,
      planId: options.planId ?? options.initialPlan?.id,
      hostName: this.deviceName,
      lanAddr,
    });

    return {
      roomCode,
      formattedRoomCode,
      roomSecret,
      inviteUri,
      qrSvg: renderQrSvg(inviteUri, options.qrOptions),
      qrDataUrl: renderQrSvgDataUrl(inviteUri, options.qrOptions),
      tcpPort,
      lanAddr,
    };
  }

  /**
   * Pair with a peer using a scanned QR invite URI.
   */
  async pairWithInviteUri(uri: string, peerDeviceId?: string): Promise<PairedDevice> {
    const parsed = parseInviteUri(uri);
    if (this.pairedStore.isRoomRevoked(parsed.roomCode)) {
      throw new Error(`Room ${parsed.formattedRoomCode} was unpaired and its key has been revoked`);
    }
    const device: PairedDevice = {
      deviceId: peerDeviceId ?? `peer-${parsed.roomCode}`,
      deviceName: parsed.hostName ?? `Peer (${parsed.formattedRoomCode})`,
      roomCode: parsed.roomCode,
      roomSecret: parsed.roomSecret,
      lanAddr: parsed.lanAddr,
      planId: parsed.planId,
      pairedAt: new Date().toISOString(),
    };
    this.getRoomAdapter(parsed.roomCode, parsed.roomSecret);
    return this.pairedStore.addOrUpdateDevice(device);
  }

  /**
   * Pair with a peer using a short room code and shared secret.
   */
  async pairWithRoomCode(
    roomCode: string,
    roomSecret: string,
    options: { deviceId?: string; deviceName?: string; lanAddr?: string; planId?: string } = {}
  ): Promise<PairedDevice> {
    const norm = normalizeRoomCode(roomCode);
    if (!isValidRoomCode(norm)) {
      throw new Error(`Invalid room code: "${roomCode}"`);
    }
    if (!roomSecret) {
      throw new Error("Room secret is required");
    }
    if (this.pairedStore.isRoomRevoked(norm)) {
      throw new Error(`Room ${formatRoomCode(norm)} was unpaired and its key has been revoked`);
    }
    const device: PairedDevice = {
      deviceId: options.deviceId ?? `peer-${norm}`,
      deviceName: options.deviceName ?? `Peer (${formatRoomCode(norm)})`,
      roomCode: norm,
      roomSecret,
      lanAddr: options.lanAddr,
      planId: options.planId,
      pairedAt: new Date().toISOString(),
    };
    this.getRoomAdapter(norm, roomSecret);
    return this.pairedStore.addOrUpdateDevice(device);
  }

  /**
   * Exchange CRDT plan bundles with a paired peer and deterministically merge updates.
   */
  async syncWithPairedDevice(deviceId: string): Promise<{ appliedCount: number; records: StoredRecord<T>[] }> {
    const device = this.pairedStore.getDevice(deviceId);
    if (!device) {
      throw new Error(`Device "${deviceId}" is not paired`);
    }
    if (this.pairedStore.isRoomRevoked(device.roomCode)) {
      throw new Error(`Room ${formatRoomCode(device.roomCode)} has been revoked`);
    }

    const adapter = this.getRoomAdapter(device.roomCode, device.roomSecret);
    const localBundle = await adapter.exportBundle();
    const transport = await this.resolveTransport();

    let appliedCount = 0;
    if (transport && device.lanAddr) {
      const response = await transport.syncWithPeer({
        peerAddr: device.lanAddr,
        roomCode: device.roomCode,
        roomSecret: device.roomSecret,
        bundleJson: JSON.stringify(localBundle),
      });
      if (response.remoteBundleJson) {
        const remoteBundle = JSON.parse(response.remoteBundleJson) as PortableBundle<T>;
        appliedCount = await adapter.importBundle(remoteBundle, "merge");
      }
    }

    this.pairedStore.markSynced(deviceId);
    return {
      appliedCount,
      records: await adapter.list(),
    };
  }

  /**
   * Unpair a device, revoke its local room secret, and notify the native Rust backend.
   */
  async unpairDevice(deviceId: string): Promise<boolean> {
    const { removed, revokedRoomCode } = this.pairedStore.unpairDevice(deviceId);
    if (!removed || !revokedRoomCode) return false;

    const adapter = this.adapters.get(revokedRoomCode);
    if (adapter) {
      adapter.close();
      this.adapters.delete(revokedRoomCode);
    }

    const transport = await this.resolveTransport();
    if (transport) {
      await transport.revokeRoom(revokedRoomCode);
    }
    return true;
  }

  listPairedDevices(): PairedDevice[] {
    return this.pairedStore.listDevices();
  }
}
