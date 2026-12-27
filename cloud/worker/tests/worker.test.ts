import { describe, expect, it } from "vitest";
import { canonicalJson, generateIdentityKeyPair, randomNonceB64, signData } from "@bridgeos/crypto";
import worker, { BridgeSignalingDO, buildIceServers, type Env } from "../src/index.js";

function createFakeDoState() {
  const peers = new Map<
    string,
    {
      device_id: string;
      public_key_spki_b64: string;
      revoked: number;
      registered_at: number;
      expires_at: number;
    }
  >();
  let alarmAt: number | null = null;
  const sockets: Array<{
    sent: string[];
    closed?: { code?: number; reason?: string } | undefined;
    attachment: unknown;
    send: (msg: string) => void;
    close: (code?: number, reason?: string) => void;
    serializeAttachment: (v: unknown) => void;
    deserializeAttachment: () => unknown;
  }> = [];

  const createSocket = () => {
    const sock = {
      sent: [] as string[],
      attachment: null as unknown,
      closed: undefined as { code?: number; reason?: string } | undefined,
      send(msg: string) {
        this.sent.push(msg);
      },
      close(code?: number, reason?: string) {
        this.closed = { ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) };
      },
      serializeAttachment(v: unknown) {
        this.attachment = v;
      },
      deserializeAttachment() {
        return this.attachment;
      },
    };
    sockets.push(sock);
    return sock;
  };

  const state = {
    blockConcurrencyWhile: (fn: () => Promise<void>) => fn(),
    getWebSockets: () => sockets,
    storage: {
      getAlarm: async () => alarmAt,
      setAlarm: async (t: number) => {
        alarmAt = t;
      },
      sql: {
        exec: (query: string, ...args: unknown[]) => {
          if (query.includes("CREATE TABLE")) {
            return { toArray: () => [] };
          }
          if (query.includes("INSERT INTO peers")) {
            const [deviceId, pubKey, regAt, expAt] = args as [string, string, number, number];
            const existing = peers.get(deviceId);
            peers.set(deviceId, {
              device_id: deviceId,
              public_key_spki_b64: pubKey,
              revoked: existing?.revoked ?? 0,
              registered_at: regAt,
              expires_at: expAt,
            });
            return { toArray: () => [] };
          }
          if (query.includes("SELECT device_id, public_key_spki_b64")) {
            const [deviceId] = args as [string];
            const row = peers.get(deviceId);
            return { toArray: () => (row ? [row] : []) };
          }
          if (query.includes("UPDATE peers SET revoked = 1")) {
            const [deviceId] = args as [string];
            const row = peers.get(deviceId);
            if (row) row.revoked = 1;
            return { toArray: () => [] };
          }
          return { toArray: () => [] };
        },
      },
    },
  };

  return { state: state as unknown as DurableObjectState, createSocket };
}

async function makeSignedMsg(params: {
  type: "register" | "relay" | "revoke_peer" | "ping";
  senderId: string;
  targetId?: string;
  publicKeySpkiB64?: string;
  payload: Record<string, unknown>;
  privateKey: CryptoKey;
  nonce?: string;
  timestamp?: number;
}) {
  const nonce = params.nonce ?? randomNonceB64();
  const timestamp = params.timestamp ?? Date.now();
  const body = canonicalJson({
    v: 1,
    type: params.type,
    senderId: params.senderId,
    targetId: params.targetId,
    timestamp,
    nonce,
    payload: params.payload,
  });
  const signatureB64 = await signData(params.privateKey, body);
  return JSON.stringify({
    v: 1,
    type: params.type,
    senderId: params.senderId,
    targetId: params.targetId,
    publicKeySpkiB64: params.publicKeySpkiB64,
    timestamp,
    nonce,
    payload: params.payload,
    signatureB64,
  });
}

describe("@bridgeos/worker", () => {
  it("builds free STUN-only ICE config by default and supports optional custom TURN", () => {
    const defaultIce = buildIceServers({} as Env);
    expect(defaultIce.turnConfigured).toBe(false);
    expect(defaultIce.iceServers[0]?.urls).toContain("stun:stun.cloudflare.com:3478");

    const customTurnIce = buildIceServers({
      STUN_URLS: "stun:stun.cloudflare.com:3478",
      TURN_URLS: "turn:turn.example.org:3478",
      TURN_USERNAME: "bridge",
      TURN_CREDENTIAL: "secret-token",
    } as Env);
    expect(customTurnIce.turnConfigured).toBe(true);
    expect(customTurnIce.iceServers).toHaveLength(2);
  });

  it("responds to /health and /ice-config without billing or content storage", async () => {
    const fakeEnv = {} as Env;
    const healthRes = await worker.fetch(new Request("https://signal.example.dev/health"), fakeEnv);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as Record<string, unknown>;
    expect(health.contentStorage).toBe(false);
    expect(health.freeTierCompatible).toBe(true);

    const iceRes = await worker.fetch(new Request("https://signal.example.dev/ice-config"), fakeEnv);
    expect(iceRes.status).toBe(200);
    const ice = (await iceRes.json()) as { turnConfigured: boolean; iceServers: unknown[] };
    expect(ice.turnConfigured).toBe(false);
    expect(ice.iceServers.length).toBeGreaterThan(0);
  });

  it("rejects invalid room IDs cleanly", async () => {
    const res = await worker.fetch(
      new Request("https://signal.example.dev/rooms/bad!/ws"),
      {} as Env,
    );
    expect(res.status).toBe(400);
  });

  it("enforces signature auth, replay protection, relay filtering, and peer revocation in BridgeSignalingDO", async () => {
    const { state, createSocket } = createFakeDoState();
    const signaling = new BridgeSignalingDO(state, {} as Env);
    const mac = await generateIdentityKeyPair();
    const android = await generateIdentityKeyPair();
    const attacker = await generateIdentityKeyPair();

    const macWs = createSocket();
    const androidWs = createSocket();

    // Register Mac & Android
    const macReg = await makeSignedMsg({
      type: "register",
      senderId: "mac-1",
      publicKeySpkiB64: mac.publicKeySpkiB64,
      payload: { role: "desktop" },
      privateKey: mac.privateKey,
    });
    await signaling.webSocketMessage(macWs as unknown as WebSocket, macReg);
    expect(JSON.parse(macWs.sent.at(-1)!).type).toBe("registered");

    // Replay of exact same register message must fail
    await signaling.webSocketMessage(macWs as unknown as WebSocket, macReg);
    expect(JSON.parse(macWs.sent.at(-1)!).code).toBe("replayed_nonce");

    // Key hijacking attempt by attacker for mac-1 must fail
    const hijackMsg = await makeSignedMsg({
      type: "register",
      senderId: "mac-1",
      publicKeySpkiB64: attacker.publicKeySpkiB64,
      payload: { role: "attacker" },
      privateKey: attacker.privateKey,
    });
    await signaling.webSocketMessage(macWs as unknown as WebSocket, hijackMsg);
    expect(JSON.parse(macWs.sent.at(-1)!).code).toBe("public_key_mismatch");

    const androidReg = await makeSignedMsg({
      type: "register",
      senderId: "android-1",
      publicKeySpkiB64: android.publicKeySpkiB64,
      payload: { role: "phone" },
      privateKey: android.privateKey,
    });
    await signaling.webSocketMessage(androidWs as unknown as WebSocket, androidReg);
    const androidRegAck = JSON.parse(androidWs.sent.at(-1)!);
    expect(androidRegAck.type).toBe("registered");
    expect(androidRegAck.otherPeers).toContain("mac-1");
    expect(JSON.parse(macWs.sent.at(-1)!).type).toBe("peer_online");

    // Valid WebRTC offer relay
    const offerRelay = await makeSignedMsg({
      type: "relay",
      senderId: "mac-1",
      targetId: "android-1",
      payload: { kind: "rtc.offer", sdp: "v=0..." },
      privateKey: mac.privateKey,
    });
    await signaling.webSocketMessage(macWs as unknown as WebSocket, offerRelay);
    expect(JSON.parse(macWs.sent.at(-1)!).delivered).toBe(1);
    expect(JSON.parse(androidWs.sent.at(-1)!).payload.kind).toBe("rtc.offer");

    // Disallowed non-signaling payload (e.g. trying to stash file content) must be rejected
    const badRelay = await makeSignedMsg({
      type: "relay",
      senderId: "mac-1",
      targetId: "android-1",
      payload: { kind: "files.transfer_chunk", data: "base64..." },
      privateKey: mac.privateKey,
    });
    await signaling.webSocketMessage(macWs as unknown as WebSocket, badRelay);
    expect(JSON.parse(macWs.sent.at(-1)!).code).toBe("disallowed_relay_kind");

    // Revoke android-1
    const revokeMsg = await makeSignedMsg({
      type: "revoke_peer",
      senderId: "mac-1",
      payload: { targetDeviceId: "android-1" },
      privateKey: mac.privateKey,
    });
    await signaling.webSocketMessage(macWs as unknown as WebSocket, revokeMsg);
    expect(JSON.parse(macWs.sent.at(-1)!).type).toBe("revoke_ack");
    expect(androidWs.closed?.code).toBe(4003);

    // Revoked peer cannot reconnect/send
    const pingAfterRevoke = await makeSignedMsg({
      type: "ping",
      senderId: "android-1",
      payload: {},
      privateKey: android.privateKey,
    });
    await signaling.webSocketMessage(androidWs as unknown as WebSocket, pingAfterRevoke);
    expect(JSON.parse(androidWs.sent.at(-1)!).code).toBe("device_revoked");
  });

  it("closes superseded sockets on network handoff, notifies peer_offline, and tolerates dead sockets on relay", async () => {
    const { state, createSocket } = createFakeDoState();
    const signaling = new BridgeSignalingDO(state, {} as Env);
    const mac = await generateIdentityKeyPair();
    const android = await generateIdentityKeyPair();

    const macWs = createSocket();
    const androidOldWs = createSocket();
    const androidNewWs = createSocket();

    await signaling.webSocketMessage(
      macWs as unknown as WebSocket,
      await makeSignedMsg({
        type: "register",
        senderId: "mac-1",
        publicKeySpkiB64: mac.publicKeySpkiB64,
        payload: { role: "desktop" },
        privateKey: mac.privateKey,
      }),
    );

    await signaling.webSocketMessage(
      androidOldWs as unknown as WebSocket,
      await makeSignedMsg({
        type: "register",
        senderId: "android-1",
        publicKeySpkiB64: android.publicKeySpkiB64,
        payload: { role: "phone" },
        privateKey: android.privateKey,
      }),
    );

    // Network switch: Android registers from mobile data with a new socket while old Wi-Fi socket was half-open
    androidOldWs.send = () => {
      throw new Error("stale Wi-Fi socket broken");
    };
    await signaling.webSocketMessage(
      androidNewWs as unknown as WebSocket,
      await makeSignedMsg({
        type: "register",
        senderId: "android-1",
        publicKeySpkiB64: android.publicKeySpkiB64,
        payload: { role: "phone" },
        privateKey: android.privateKey,
      }),
    );
    expect(androidOldWs.closed?.code).toBe(4000);

    // Relay from Mac must still deliver to androidNewWs cleanly even if androidOldWs throws
    await signaling.webSocketMessage(
      macWs as unknown as WebSocket,
      await makeSignedMsg({
        type: "relay",
        senderId: "mac-1",
        targetId: "android-1",
        payload: { kind: "rtc.renegotiate" },
        privateKey: mac.privateKey,
      }),
    );
    expect(JSON.parse(macWs.sent.at(-1)!).delivered).toBe(1);
    expect(JSON.parse(androidNewWs.sent.at(-1)!).payload.kind).toBe("rtc.renegotiate");

    // Closing the active socket notifies Mac via peer_offline
    androidOldWs.serializeAttachment(null);
    await signaling.webSocketClose(androidNewWs as unknown as WebSocket);
    const macMsgs = macWs.sent.map((s) => JSON.parse(s) as { type?: string; deviceId?: string });
    expect(macMsgs.some((m) => m.type === "peer_offline" && m.deviceId === "android-1")).toBe(true);
  });
});
