import { z } from "zod";
import {
  ReplayGuard,
  canonicalJson,
  randomNonceB64,
  signData,
  verifySignature,
} from "@bridgeos/crypto";

export const PROTOCOL_VERSION = 1 as const;
export const MAX_CONTROL_MESSAGE_BYTES = 256 * 1024;
export const MAX_DATA_MESSAGE_BYTES = 10 * 1024 * 1024;
export const MAX_CLIPBOARD_BYTES = 64 * 1024;
export const MAX_FILE_CHUNK_BYTES = 256 * 1024;
export const MAX_WEBRTC_FILE_CHUNK_BYTES = 32 * 1024;
export const MAX_WEBRTC_DC_FRAGMENT_BYTES = 56 * 1024;

const DATA_HEAVY_MESSAGE_TYPES = new Set<string>([
  "files.transfer_chunk",
  "files.list_res",
  "files.thumbnail_res",
  "files.preview_res",
  "files.stream_res",
  "media.gallery_res",
  "media.preview_res",
  "contacts.list_res",
  "sms.threads_res",
  "sms.messages_res",
  "calls.logs_res",
  "notifications.snapshot",
]);

export const MessageTypeSchema = z.enum([
  // Auth & Pairing
  "pair.qr_offer",
  "pair.accept",
  "pair.confirm",
  "auth.challenge",
  "auth.response",
  "auth.ok",
  "auth.reject",
  "session.revoke",
  "session.ping",
  "session.pong",
  "session.turn_config",
  // Telemetry
  "device.telemetry",
  // Files & Media
  "files.list_req",
  "files.list_res",
  "files.mkdir_req",
  "files.rename_req",
  "files.delete_req",
  "files.op_res",
  "files.thumbnail_req",
  "files.thumbnail_res",
  "files.preview_req",
  "files.preview_res",
  "files.stream_req",
  "files.stream_res",
  "files.stream_token_req",
  "files.stream_token_res",
  "files.transfer_init",
  "files.transfer_ack",
  "files.transfer_chunk",
  "files.transfer_complete",
  "files.transfer_control",
  "media.gallery_req",
  "media.gallery_res",
  "media.preview_req",
  "media.preview_res",
  // Notifications
  "notifications.snapshot",
  "notifications.event",
  "notifications.dismiss_req",
  // Clipboard
  "clipboard.sync",
  // Contacts, SMS & Calls
  "contacts.list_req",
  "contacts.list_res",
  "sms.threads_req",
  "sms.threads_res",
  "sms.messages_req",
  "sms.messages_res",
  "sms.send_req",
  "sms.send_res",
  "calls.logs_req",
  "calls.logs_res",
  "calls.status_req",
  "calls.status",
  "calls.action_req",
  "calls.action_res",
  "calls.audio_bridge_req",
  "calls.audio_bridge_res",
  "calls.audio_bridge_status",
  "calls.audio_frame",
  // Remote Mirroring & Input
  "mirror.start_req",
  "mirror.stop_req",
  "mirror.keyframe_req",
  "mirror.status",
  "mirror.input_event",
  // WebRTC Signaling
  "rtc.offer",
  "rtc.answer",
  "rtc.ice_candidate",
  "rtc.ice_restart",
  "rtc.renegotiate",
]);

export type MessageType = z.infer<typeof MessageTypeSchema>;

export const ProtocolEnvelopeSchema = z.object({
  v: z.literal(PROTOCOL_VERSION),
  id: z.string().min(8).max(128),
  type: MessageTypeSchema,
  senderId: z.string().min(4).max(128),
  targetId: z.string().min(4).max(128).optional(),
  timestamp: z.number().int().nonnegative(),
  nonce: z.string().min(12).max(128),
  payload: z.record(z.unknown()),
  signatureB64: z.string().min(16).max(512).optional(),
});

export type ProtocolEnvelope = z.infer<typeof ProtocolEnvelopeSchema>;

export const PairingQrPayloadSchema = z.object({
  v: z.literal(PROTOCOL_VERSION),
  deviceId: z.string().min(4).max(128),
  deviceName: z.string().min(1).max(100),
  platform: z.enum(["macos", "android"]),
  model: z.string().min(1).max(100),
  osVersion: z.string().min(1).max(64),
  publicKeySpkiB64: z.string().min(32).max(512),
  ephemeralPubKeyB64: z.string().min(32).max(512),
  challengeNonce: z.string().min(12).max(128),
  expiresAt: z.number().int().positive(),
  lanEndpoints: z
    .array(
      z.object({
        host: z.string().min(1).max(128),
        port: z.number().int().min(1).max(65535),
      }),
    )
    .max(8),
  signalingUrl: z.string().url().max(256).optional(),
  signatureB64: z.string().min(16).max(512),
});

export const FilePathPayloadSchema = z.object({
  path: z.string().min(1).max(1024),
});

export const RemoteInputEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("pointer"),
    action: z.enum(["down", "move", "up"]),
    normX: z.number().min(0).max(1),
    normY: z.number().min(0).max(1),
    pointerId: z.number().int().min(0).max(10).default(0),
  }),
  z.object({
    kind: z.literal("scroll"),
    normX: z.number().min(0).max(1),
    normY: z.number().min(0).max(1),
    deltaX: z.number().min(-1000).max(1000),
    deltaY: z.number().min(-1000).max(1000),
  }),
  z.object({
    kind: z.literal("key"),
    action: z.enum(["down", "up", "press"]),
    keyCode: z.number().int().min(0).max(512),
    text: z.string().max(32).optional(),
    metaState: z.number().int().min(0).max(65535).default(0),
  }),
  z.object({
    kind: z.literal("nav"),
    button: z.enum(["back", "home", "recents", "notifications", "power"]),
  }),
]);

export type RemoteInputEvent = z.infer<typeof RemoteInputEventSchema>;

/**
 * Validates and normalizes relative virtual paths inside BridgeOS storage root,
 * blocking directory traversal (`..`), null bytes, UNC paths, and backslashes.
 */
export function sanitizeRemotePath(rawPath: string): {
  ok: true;
  normalized: string;
} | {
  ok: false;
  reason: string;
} {
  if (!rawPath || typeof rawPath !== "string") {
    return { ok: false, reason: "empty_path" };
  }
  if (rawPath.includes("\0") || rawPath.includes("\\")) {
    return { ok: false, reason: "invalid_characters" };
  }
  if (rawPath.length > 1024) {
    return { ok: false, reason: "path_too_long" };
  }
  const trimmed = rawPath.trim();
  if (trimmed === "/" || trimmed === "") {
    return { ok: true, normalized: "/" };
  }
  const segments = trimmed.split("/").filter((s) => s.length > 0);
  for (const seg of segments) {
    if (seg === "." || seg === "..") {
      return { ok: false, reason: "path_traversal_detected" };
    }
    if (/[\x00-\x1f]/.test(seg)) {
      return { ok: false, reason: "control_characters" };
    }
  }
  return { ok: true, normalized: "/" + segments.join("/") };
}

export function envelopeSigningBody(envelope: Omit<ProtocolEnvelope, "signatureB64">): string {
  return canonicalJson({
    v: envelope.v,
    id: envelope.id,
    type: envelope.type,
    senderId: envelope.senderId,
    targetId: envelope.targetId,
    timestamp: envelope.timestamp,
    nonce: envelope.nonce,
    payload: envelope.payload,
  });
}

export async function createSignedEnvelope(params: {
  type: MessageType;
  senderId: string;
  targetId?: string;
  payload: Record<string, unknown>;
  privateKey: CryptoKey;
  id?: string;
  timestamp?: number;
  nonce?: string;
}): Promise<ProtocolEnvelope> {
  const unsigned: Omit<ProtocolEnvelope, "signatureB64"> = {
    v: PROTOCOL_VERSION,
    id: params.id ?? randomNonceB64(12),
    type: params.type,
    senderId: params.senderId,
    ...(params.targetId !== undefined ? { targetId: params.targetId } : {}),
    timestamp: params.timestamp ?? Date.now(),
    nonce: params.nonce ?? randomNonceB64(18),
    payload: params.payload,
  };
  const signatureB64 = await signData(params.privateKey, envelopeSigningBody(unsigned));
  return {
    ...unsigned,
    signatureB64,
  };
}

export async function verifyAndDecodeEnvelope(params: {
  rawJson: string;
  senderPublicKeySpkiB64: string;
  replayGuard: ReplayGuard;
  revokedDeviceIds?: ReadonlySet<string>;
  nowMs?: number;
}): Promise<
  | { ok: true; envelope: ProtocolEnvelope }
  | { ok: false; reason: string }
> {
  const byteLength = new TextEncoder().encode(params.rawJson).byteLength;
  if (byteLength > MAX_DATA_MESSAGE_BYTES) {
    return { ok: false, reason: "message_exceeds_max_size" };
  }
  if (byteLength > MAX_CONTROL_MESSAGE_BYTES && !params.rawJson.trimStart().startsWith("{")) {
    return { ok: false, reason: "message_exceeds_max_size" };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(params.rawJson);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }

  const rawType =
    typeof parsedJson === "object" &&
    parsedJson !== null &&
    typeof (parsedJson as { type?: unknown }).type === "string"
      ? (parsedJson as { type: string }).type
      : "";
  if (byteLength > MAX_CONTROL_MESSAGE_BYTES && !DATA_HEAVY_MESSAGE_TYPES.has(rawType)) {
    return { ok: false, reason: "message_exceeds_max_size" };
  }

  const parsed = ProtocolEnvelopeSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return { ok: false, reason: "schema_validation_failed" };
  }
  const env = parsed.data;
  if (params.revokedDeviceIds?.has(env.senderId)) {
    return { ok: false, reason: "device_revoked" };
  }
  if (!env.signatureB64) {
    return { ok: false, reason: "missing_signature" };
  }

  const replayCheck = params.replayGuard.checkAndRecord(
    env.nonce,
    env.timestamp,
    params.nowMs ?? Date.now(),
  );
  if (!replayCheck.ok) {
    return { ok: false, reason: replayCheck.reason ?? "replay_rejected" };
  }

  const { signatureB64, ...unsigned } = env;
  const validSig = await verifySignature(
    params.senderPublicKeySpkiB64,
    envelopeSigningBody(unsigned),
    signatureB64,
  );
  if (!validSig) {
    return { ok: false, reason: "invalid_signature" };
  }

  return { ok: true, envelope: env };
}
