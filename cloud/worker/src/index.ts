import { DurableObject } from "cloudflare:workers";
import {
  ReplayGuard,
  canonicalJson,
  verifySignature,
} from "@bridgeos/crypto";
import { MAX_CONTROL_MESSAGE_BYTES, PROTOCOL_VERSION } from "@bridgeos/protocol";
import type { IceServerConfig } from "@bridgeos/shared-types";

export interface Env {
  SIGNALING_DO: DurableObjectNamespace<BridgeSignalingDO>;
  BRIDGEOS_ENV?: string;
  STUN_URLS?: string;
  TURN_URLS?: string;
  TURN_USERNAME?: string;
  TURN_CREDENTIAL?: string;
  MAX_SESSION_TTL_SECONDS?: string;
  RATE_LIMIT_MAX_PER_MIN?: string;
}

type RegisteredPeerRow = {
  device_id: string;
  public_key_spki_b64: string;
  revoked: number;
  registered_at: number;
  expires_at: number;
};

interface WsAttachment {
  deviceId: string;
  publicKeySpkiB64: string;
  connectedAt: number;
}

interface SignalingEnvelope {
  v: number;
  type: "register" | "relay" | "revoke_peer" | "ping";
  senderId: string;
  targetId?: string;
  timestamp: number;
  nonce: string;
  publicKeySpkiB64?: string;
  payload: Record<string, unknown>;
  signatureB64: string;
}

const RATE_WINDOW_MS = 60_000;

export function buildIceServers(env: Env): {
  iceServers: IceServerConfig[];
  turnConfigured: boolean;
} {
  const stunList = (
    env.STUN_URLS ??
    "stun:stun.cloudflare.com:3478,stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302"
  )
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const iceServers: IceServerConfig[] = [];
  if (stunList.length > 0) {
    iceServers.push({ urls: stunList });
  }

  let turnConfigured = false;
  if (env.TURN_URLS && env.TURN_USERNAME && env.TURN_CREDENTIAL) {
    const turnUrls = env.TURN_URLS.split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (turnUrls.length > 0) {
      iceServers.push({
        urls: turnUrls,
        username: env.TURN_USERNAME,
        credential: env.TURN_CREDENTIAL,
      });
      turnConfigured = true;
    }
  }

  return { iceServers, turnConfigured };
}

export class BridgeSignalingDO extends DurableObject<Env> {
  private readonly replayGuard = new ReplayGuard(60_000, 4096);
  private readonly rateCounts = new Map<string, { windowStart: number; count: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS peers (
          device_id TEXT PRIMARY KEY,
          public_key_spki_b64 TEXT NOT NULL,
          revoked INTEGER NOT NULL DEFAULT 0,
          registered_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        );
      `);
    });
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      this.ctx.acceptWebSocket(server);
      await this.scheduleCleanupAlarm();
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/room-status" && request.method === "GET") {
      const now = Date.now();
      const rows = this.ctx.storage.sql
        .exec<{ cnt: number }>(
          "SELECT COUNT(*) as cnt FROM peers WHERE revoked = 0 AND expires_at > ?",
          now,
        )
        .toArray();
      return Response.json({
        protocolVersion: PROTOCOL_VERSION,
        activeConnectedSockets: this.ctx.getWebSockets().length,
        registeredPeers: rows[0]?.cnt ?? 0,
        ephemeralMetadataOnly: true,
      });
    }

    return new Response("Not Found", { status: 404 });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const raw = typeof message === "string" ? message : new TextDecoder().decode(message);
    if (new TextEncoder().encode(raw).byteLength > MAX_CONTROL_MESSAGE_BYTES) {
      ws.send(JSON.stringify({ type: "error", code: "message_too_large" }));
      return;
    }

    let msg: SignalingEnvelope;
    try {
      msg = JSON.parse(raw) as SignalingEnvelope;
    } catch {
      ws.send(JSON.stringify({ type: "error", code: "invalid_json" }));
      return;
    }

    if (
      !msg ||
      msg.v !== PROTOCOL_VERSION ||
      typeof msg.senderId !== "string" ||
      typeof msg.nonce !== "string" ||
      typeof msg.timestamp !== "number" ||
      typeof msg.signatureB64 !== "string" ||
      typeof msg.payload !== "object" ||
      msg.payload === null
    ) {
      ws.send(JSON.stringify({ type: "error", code: "invalid_envelope" }));
      return;
    }

    if (!this.allowRate(msg.senderId)) {
      ws.send(JSON.stringify({ type: "error", code: "rate_limited" }));
      return;
    }

    const replay = this.replayGuard.checkAndRecord(msg.nonce, msg.timestamp);
    if (!replay.ok) {
      ws.send(JSON.stringify({ type: "error", code: replay.reason ?? "replay_rejected" }));
      return;
    }

    const now = Date.now();
    const existingPeer = this.getPeer(msg.senderId);
    if (existingPeer && existingPeer.revoked === 1) {
      ws.send(JSON.stringify({ type: "error", code: "device_revoked" }));
      ws.close(4003, "Device revoked");
      return;
    }

    const pubKey =
      msg.type === "register"
        ? (msg.publicKeySpkiB64 ?? existingPeer?.public_key_spki_b64)
        : existingPeer?.public_key_spki_b64;

    if (!pubKey) {
      ws.send(JSON.stringify({ type: "error", code: "unregistered_device" }));
      return;
    }

    // Prevent key hijacking: if already registered and not expired, key must match
    if (existingPeer && existingPeer.expires_at > now && existingPeer.public_key_spki_b64 !== pubKey) {
      ws.send(JSON.stringify({ type: "error", code: "public_key_mismatch" }));
      return;
    }

    const signingBody = canonicalJson({
      v: msg.v,
      type: msg.type,
      senderId: msg.senderId,
      targetId: msg.targetId,
      timestamp: msg.timestamp,
      nonce: msg.nonce,
      payload: msg.payload,
    });

    const sigOk = await verifySignature(pubKey, signingBody, msg.signatureB64);
    if (!sigOk) {
      ws.send(JSON.stringify({ type: "error", code: "invalid_signature" }));
      return;
    }

    if (msg.type === "register") {
      const ttlSec = Math.min(
        Math.max(Number(this.env.MAX_SESSION_TTL_SECONDS ?? 86400), 60),
        86400,
      );
      const expiresAt = now + ttlSec * 1000;
      this.ctx.storage.sql.exec(
        `INSERT INTO peers (device_id, public_key_spki_b64, revoked, registered_at, expires_at)
         VALUES (?, ?, 0, ?, ?)
         ON CONFLICT(device_id) DO UPDATE SET
           public_key_spki_b64 = excluded.public_key_spki_b64,
           registered_at = excluded.registered_at,
           expires_at = excluded.expires_at`,
        msg.senderId,
        pubKey,
        now,
        expiresAt,
      );
      // Replace any superseded stale socket from the same device (e.g., Wi-Fi -> mobile data handoff)
      for (const oldSock of this.ctx.getWebSockets()) {
        if (oldSock === ws) continue;
        const oldAtt = oldSock.deserializeAttachment() as WsAttachment | null;
        if (oldAtt?.deviceId === msg.senderId) {
          try {
            oldSock.close(4000, "superseded");
          } catch {
            // ignore dead socket
          }
        }
      }
      const attachment: WsAttachment = {
        deviceId: msg.senderId,
        publicKeySpkiB64: pubKey,
        connectedAt: now,
      };
      ws.serializeAttachment(attachment);
      await this.scheduleCleanupAlarm();
      const seenPeers = new Set<string>();
      const otherPeers: string[] = [];
      for (const sock of this.ctx.getWebSockets()) {
        if (sock === ws) continue;
        const att = sock.deserializeAttachment() as WsAttachment | null;
        if (att?.deviceId && att.deviceId !== msg.senderId && !seenPeers.has(att.deviceId)) {
          seenPeers.add(att.deviceId);
          otherPeers.push(att.deviceId);
          try {
            sock.send(
              JSON.stringify({
                type: "peer_online",
                deviceId: msg.senderId,
                timestamp: now,
              }),
            );
          } catch {
            // ignore dead socket
          }
        }
      }
      ws.send(
        JSON.stringify({
          type: "registered",
          deviceId: msg.senderId,
          expiresAt,
          protocolVersion: PROTOCOL_VERSION,
          otherPeers,
        }),
      );
      return;
    }

    if (msg.type === "ping") {
      ws.send(JSON.stringify({ type: "pong", timestamp: now }));
      return;
    }

    if (msg.type === "revoke_peer") {
      const targetId = typeof msg.payload.targetDeviceId === "string" ? msg.payload.targetDeviceId : "";
      if (!targetId) {
        ws.send(JSON.stringify({ type: "error", code: "missing_target_device" }));
        return;
      }
      this.ctx.storage.sql.exec(
        "UPDATE peers SET revoked = 1 WHERE device_id = ?",
        targetId,
      );
      for (const sock of this.ctx.getWebSockets()) {
        const att = sock.deserializeAttachment() as WsAttachment | null;
        if (att?.deviceId === targetId) {
          sock.send(JSON.stringify({ type: "revoked", deviceId: targetId }));
          sock.close(4003, "Revoked by peer");
        }
      }
      ws.send(JSON.stringify({ type: "revoke_ack", targetDeviceId: targetId }));
      return;
    }

    if (msg.type === "relay") {
      if (!msg.targetId) {
        ws.send(JSON.stringify({ type: "error", code: "missing_target_id" }));
        return;
      }
      // Strictly allow only WebRTC signaling & auth handshake relay payloads; no content storage
      const allowedKinds = new Set([
        "rtc.ready",
        "rtc.offer",
        "rtc.answer",
        "rtc.ice_candidate",
        "rtc.ice_restart",
        "rtc.renegotiate",
        "auth.challenge",
        "auth.response",
        "auth.ok",
        "pair.accept",
        "pair.confirm",
      ]);
      const kind = typeof msg.payload.kind === "string" ? msg.payload.kind : "";
      if (!allowedKinds.has(kind)) {
        ws.send(JSON.stringify({ type: "error", code: "disallowed_relay_kind" }));
        return;
      }

      let delivered = 0;
      for (const sock of this.ctx.getWebSockets()) {
        const att = sock.deserializeAttachment() as WsAttachment | null;
        if (att?.deviceId === msg.targetId) {
          try {
            sock.send(
              JSON.stringify({
                type: "relayed",
                fromDeviceId: msg.senderId,
                timestamp: now,
                payload: msg.payload,
              }),
            );
            delivered++;
          } catch {
            // skip dead half-open socket without aborting delivery to active socket
          }
        }
      }
      ws.send(JSON.stringify({ type: "relay_ack", targetId: msg.targetId, delivered }));
    }
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as WsAttachment | null;
    try {
      ws.close();
    } catch {
      // ignore already-closed socket
    }
    if (att?.deviceId) {
      const stillHasLive = this.ctx.getWebSockets().some((sock) => {
        if (sock === ws) return false;
        const otherAtt = sock.deserializeAttachment() as WsAttachment | null;
        return otherAtt?.deviceId === att.deviceId;
      });
      if (!stillHasLive) {
        const now = Date.now();
        for (const sock of this.ctx.getWebSockets()) {
          if (sock === ws) continue;
          try {
            sock.send(
              JSON.stringify({
                type: "peer_offline",
                deviceId: att.deviceId,
                timestamp: now,
              }),
            );
          } catch {
            // ignore dead socket
          }
        }
      }
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // ignore
    }
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    this.ctx.storage.sql.exec("DELETE FROM peers WHERE expires_at <= ?", now);
    const remaining = this.ctx.storage.sql
      .exec<{ cnt: number }>("SELECT COUNT(*) as cnt FROM peers")
      .toArray();
    if ((remaining[0]?.cnt ?? 0) > 0 || this.ctx.getWebSockets().length > 0) {
      await this.scheduleCleanupAlarm();
    }
  }

  private getPeer(deviceId: string): RegisteredPeerRow | undefined {
    const rows = this.ctx.storage.sql
      .exec<RegisteredPeerRow>(
        "SELECT device_id, public_key_spki_b64, revoked, registered_at, expires_at FROM peers WHERE device_id = ?",
        deviceId,
      )
      .toArray();
    return rows[0];
  }

  private allowRate(senderId: string): boolean {
    const now = Date.now();
    const limit = Math.max(Number(this.env.RATE_LIMIT_MAX_PER_MIN ?? 300), 10);
    const entry = this.rateCounts.get(senderId);
    if (!entry || now - entry.windowStart >= RATE_WINDOW_MS) {
      this.rateCounts.set(senderId, { windowStart: now, count: 1 });
      return true;
    }
    if (entry.count >= limit) {
      return false;
    }
    entry.count++;
    return true;
  }

  private async scheduleCleanupAlarm(): Promise<void> {
    const existing = await this.ctx.storage.getAlarm();
    if (existing === null) {
      await this.ctx.storage.setAlarm(Date.now() + 60_000);
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      const { turnConfigured } = buildIceServers(env);
      return Response.json({
        service: "bridgeos-signaling",
        status: "ok",
        protocolVersion: PROTOCOL_VERSION,
        contentStorage: false,
        ephemeralSignalingOnly: true,
        turnConfigured,
        freeTierCompatible: true,
      });
    }

    if (url.pathname === "/ice-config") {
      const { iceServers, turnConfigured } = buildIceServers(env);
      return Response.json({
        protocolVersion: PROTOCOL_VERSION,
        iceServers,
        turnConfigured,
        note: turnConfigured
          ? "Using configured STUN + self-hosted/custom TURN relay."
          : "Using free public STUN only. Configure TURN_* env vars or custom TURN in app settings if symmetric NAT blocks direct WebRTC.",
      });
    }

    if (url.pathname.startsWith("/rooms/")) {
      const parts = url.pathname.split("/").filter(Boolean);
      const roomId = parts[1];
      const subPath = "/" + parts.slice(2).join("/");
      if (!roomId || !/^[a-zA-Z0-9_-]{8,64}$/.test(roomId)) {
        return Response.json({ error: "invalid_room_id" }, { status: 400 });
      }
      const id = env.SIGNALING_DO.idFromName(roomId);
      const stub = env.SIGNALING_DO.get(id);
      const forwardUrl = new URL(request.url);
      forwardUrl.pathname = subPath === "/" ? "/" : subPath;
      return stub.fetch(new Request(forwardUrl.toString(), request));
    }

    return Response.json({ error: "not_found" }, { status: 404 });
  },
};
