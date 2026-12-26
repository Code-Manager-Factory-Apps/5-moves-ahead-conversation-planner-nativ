import { describe, expect, it, vi } from "vitest";
import { encodeQrMatrix, renderQrSvg, renderQrSvgDataUrl } from "../qrEncoder";
import {
  P2pCrdtAdapter,
  P2pSyncService,
  PairedDevicesStore,
  buildInviteUri,
  formatRoomCode,
  generateRoomCode,
  generateRoomSecret,
  isValidRoomCode,
  normalizeRoomCode,
  parseInviteUri,
  type KeyValueStore,
  type P2pTransport,
} from "../p2pSyncService";

function createMemoryKvStore(): KeyValueStore {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

describe("Offline Pure-TS SVG QR Encoder", () => {
  it("encodes a short invite URI with valid finder and timing patterns", () => {
    const uri = "fma-p2p://five-moves-ahead?r=ABC-234&k=secretKey123";
    const matrix = encodeQrMatrix(uri);

    expect(matrix.version).toBeGreaterThanOrEqual(1);
    expect(matrix.size).toBe(21 + 4 * (matrix.version - 1));
    expect(matrix.modules.length).toBe(matrix.size);
    expect(matrix.modules[0].length).toBe(matrix.size);

    // Top-left 7x7 finder pattern outer border & 3x3 center
    expect(matrix.modules[0][0]).toBe(true);
    expect(matrix.modules[0][6]).toBe(true);
    expect(matrix.modules[6][0]).toBe(true);
    expect(matrix.modules[3][3]).toBe(true);
    expect(matrix.modules[1][1]).toBe(false);

    // Top-right & bottom-left finder corners
    const s = matrix.size;
    expect(matrix.modules[0][s - 7]).toBe(true);
    expect(matrix.modules[s - 7][0]).toBe(true);

    // Timing pattern row 6 alternating
    expect(matrix.modules[6][8]).toBe(true);
    expect(matrix.modules[6][9]).toBe(false);
    expect(matrix.modules[6][10]).toBe(true);
  });

  it("renders a valid self-contained SVG and data URL without innerHTML", () => {
    const uri = "fma-p2p://five-moves-ahead?r=K7M-9PQ&k=ephemeral-key-abc&p=plan-1";
    const svg = renderQrSvg(uri, { size: 200, ariaLabel: 'Invite "Team"' });

    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg).toContain('width="200" height="200"');
    expect(svg).toContain('aria-label="Invite &quot;Team&quot;"');
    expect(svg).toContain("<rect ");
    expect(svg.endsWith("</svg>")).toBe(true);

    const dataUrl = renderQrSvgDataUrl(uri);
    expect(dataUrl.startsWith("data:image/svg+xml;utf8,")).toBe(true);
  });

  it("handles longer invite URIs up to Version 10 and rejects empty/oversized payloads", () => {
    const longUri = `fma-p2p://five-moves-ahead?r=K7M-9PQ&k=${"a".repeat(64)}&p=retainer-renewal-2026&a=192.168.1.42:51234`;
    const matrix = encodeQrMatrix(longUri);
    expect(matrix.version).toBeGreaterThanOrEqual(4);
    expect(matrix.version).toBeLessThanOrEqual(10);

    expect(() => encodeQrMatrix("")).toThrow(/empty/i);
    expect(() => encodeQrMatrix("x".repeat(300))).toThrow(/too large/i);
  });
});

describe("Short Room-Code & Invite-URI Codec", () => {
  it("generates, normalizes, and validates unambiguous 6-character room codes", () => {
    const code = generateRoomCode();
    expect(code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{3}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{3}$/);
    expect(isValidRoomCode(code)).toBe(true);
    expect(normalizeRoomCode(`  ${code.toLowerCase()} `)).toBe(code.replace("-", ""));
    expect(formatRoomCode(code.replace("-", ""))).toBe(code);

    expect(isValidRoomCode("0OL-1I2")).toBe(false); // Ambiguous 0, O, 1, I, L excluded
    expect(isValidRoomCode("ABC")).toBe(false);
  });

  it("round-trips invite URIs and rejects malformed URIs", () => {
    const roomCode = generateRoomCode();
    const roomSecret = generateRoomSecret();
    const uri = buildInviteUri({
      roomCode,
      roomSecret,
      planId: "plan-retainer",
      hostName: "Alice",
      lanAddr: "192.168.1.15:49100",
    });

    const parsed = parseInviteUri(uri);
    expect(parsed.scheme).toBe("fma-p2p");
    expect(parsed.formattedRoomCode).toBe(roomCode);
    expect(parsed.roomCode).toBe(normalizeRoomCode(roomCode));
    expect(parsed.roomSecret).toBe(roomSecret);
    expect(parsed.planId).toBe("plan-retainer");
    expect(parsed.hostName).toBe("Alice");
    expect(parsed.lanAddr).toBe("192.168.1.15:49100");

    expect(() => parseInviteUri("https://example.com?r=ABC-234&k=123")).toThrow();
    expect(() => parseInviteUri("fma-p2p://five-moves-ahead?r=ABC-234")).toThrow(/secret/i);
    expect(() => parseInviteUri("fma-p2p://five-moves-ahead?k=secret")).toThrow(/room code/i);
  });
});

describe("Two-Peer Pairing, LWW-CRDT Merge & Unpair Key Revocation", () => {
  it("pairs two peers via QR invite URI, exchanges bundles, and merges deterministically", async () => {
    const kvA = createMemoryKvStore();
    const kvB = createMemoryKvStore();

    let peerARoomSecret = "";
    let peerARoomCode = "";

    // Simulated LAN transport enforcing roomCode + roomSecret match
    const transportForA: P2pTransport = {
      async startSession(input) {
        peerARoomCode = input.roomCode;
        peerARoomSecret = input.roomSecret;
        return { tcpPort: 45123, lanAddr: "127.0.0.1:45123" };
      },
      async syncWithPeer() {
        throw new Error("Not needed for A");
      },
      async revokeRoom() {
        peerARoomSecret = "";
      },
    };

    const peerA = new P2pSyncService<{ title: string; moves: number }>({
      deviceId: "dev-alice",
      deviceName: "Alice Laptop",
      kvStore: kvA,
      transport: transportForA,
    });

    const session = await peerA.createPairingSession({
      planId: "plan-retainer",
      initialPlan: {
        id: "plan-retainer",
        data: { title: "Annual Retainer Renewal", moves: 5 },
        updatedAt: "2026-12-26T10:00:00.000Z",
      },
    });

    expect(session.qrSvg).toContain("<svg");
    expect(session.lanAddr).toBe("127.0.0.1:45123");

    const adapterA = peerA.getRoomAdapter(session.roomCode, session.roomSecret);

    const transportForB: P2pTransport = {
      async syncWithPeer(input) {
        if (input.roomCode !== peerARoomCode || input.roomSecret !== peerARoomSecret || !peerARoomSecret) {
          throw new Error("AEAD authentication failed: invalid or revoked room secret");
        }
        const incomingBundle = JSON.parse(input.bundleJson);
        await adapterA.importBundle(incomingBundle, "merge");
        const bundleA = await adapterA.exportBundle();
        return {
          remoteBundleJson: JSON.stringify(bundleA),
          peerDeviceId: "dev-alice",
          peerDeviceName: "Alice Laptop",
        };
      },
      async revokeRoom() {},
    };

    const peerB = new P2pSyncService<{ title: string; moves: number }>({
      deviceId: "dev-bob",
      deviceName: "Bob Phone",
      kvStore: kvB,
      transport: transportForB,
    });

    // Peer B pairs using the QR invite URI
    const pairedAlice = await peerB.pairWithInviteUri(session.inviteUri, "dev-alice");
    expect(pairedAlice.roomCode).toBe(session.roomCode);

    // Peer B syncs and receives Alice's plan
    const syncRes = await peerB.syncWithPairedDevice("dev-alice");
    expect(syncRes.appliedCount).toBe(1);
    expect(syncRes.records).toHaveLength(1);
    expect(syncRes.records[0].id).toBe("plan-retainer");
    expect(syncRes.records[0].data.title).toBe("Annual Retainer Renewal");
  });

  it("converges deterministically under concurrent LWW-CRDT edits regardless of merge order", async () => {
    const adapter1 = new P2pCrdtAdapter<{ title: string }>({
      appId: "five-moves-ahead",
      roomCode: "K7M-9PQ",
      kvStore: createMemoryKvStore(),
    });
    const adapter2 = new P2pCrdtAdapter<{ title: string }>({
      appId: "five-moves-ahead",
      roomCode: "K7M-9PQ",
      kvStore: createMemoryKvStore(),
    });

    await adapter1.upsert("plan-1", { title: "Older Draft" }, "2026-12-26T09:00:00.000Z");
    await adapter1.upsert("plan-2", { title: "Peer 1 Exclusive" }, "2026-12-26T09:30:00.000Z");

    await adapter2.upsert("plan-1", { title: "Newer Revised Draft" }, "2026-12-26T10:00:00.000Z");
    await adapter2.upsert("plan-3", { title: "Peer 2 Exclusive" }, "2026-12-26T09:45:00.000Z");

    const bundle1 = await adapter1.exportBundle();
    const bundle2 = await adapter2.exportBundle();

    await adapter1.importBundle(bundle2, "merge");
    await adapter2.importBundle(bundle1, "merge");

    const list1 = await adapter1.list();
    const list2 = await adapter2.list();
    expect(list1).toEqual(list2);
    expect(list1.find((r) => r.id === "plan-1")?.data.title).toBe("Newer Revised Draft");
    expect(list1).toHaveLength(3);
  });

  it("persists paired devices and revokes room secret on unpair", async () => {
    const kv = createMemoryKvStore();
    const revokeSpy = vi.fn(async () => {});
    const transport: P2pTransport = {
      async syncWithPeer() {
        return { remoteBundleJson: "", peerDeviceId: "dev-2", peerDeviceName: "Peer 2" };
      },
      revokeRoom: revokeSpy,
    };

    const service = new P2pSyncService({ kvStore: kv, transport });
    const roomCode = generateRoomCode();
    const secret = generateRoomSecret();

    await service.pairWithRoomCode(roomCode, secret, {
      deviceId: "dev-2",
      deviceName: "Teammate Tablet",
      lanAddr: "192.168.1.20:45000",
    });

    // Persistence check across a new PairedDevicesStore instance
    const reloadedStore = new PairedDevicesStore(kv);
    expect(reloadedStore.listDevices()).toHaveLength(1);
    expect(reloadedStore.listDevices()[0].deviceName).toBe("Teammate Tablet");

    // Unpair revokes key and removes device
    const removed = await service.unpairDevice("dev-2");
    expect(removed).toBe(true);
    expect(service.listPairedDevices()).toHaveLength(0);
    expect(reloadedStore.listDevices()).toHaveLength(0);
    expect(reloadedStore.isRoomRevoked(roomCode)).toBe(true);
    expect(revokeSpy).toHaveBeenCalledWith(normalizeRoomCode(roomCode));

    // Re-pairing or syncing with the revoked room must fail
    await expect(service.pairWithRoomCode(roomCode, secret)).rejects.toThrow(/revoked/i);
    await expect(service.syncWithPairedDevice("dev-2")).rejects.toThrow(/not paired/i);
  });
});
