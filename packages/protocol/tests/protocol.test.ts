import { describe, expect, it } from "vitest";
import { ReplayGuard, generateIdentityKeyPair } from "@bridgeos/crypto";
import {
  MAX_CONTROL_MESSAGE_BYTES,
  RemoteInputEventSchema,
  createSignedEnvelope,
  sanitizeRemotePath,
  verifyAndDecodeEnvelope,
} from "../src/index.js";

describe("@bridgeos/protocol", () => {
  it("creates, signs, verifies, and blocks replays on protocol envelopes", async () => {
    const mac = await generateIdentityKeyPair();
    const guard = new ReplayGuard();
    const now = Date.now();

    const env = await createSignedEnvelope({
      type: "files.list_req",
      senderId: "mac-1",
      targetId: "android-1",
      payload: { path: "/DCIM/Camera" },
      privateKey: mac.privateKey,
      timestamp: now,
    });

    const raw = JSON.stringify(env);
    const okRes = await verifyAndDecodeEnvelope({
      rawJson: raw,
      senderPublicKeySpkiB64: mac.publicKeySpkiB64,
      replayGuard: guard,
      nowMs: now,
    });
    expect(okRes.ok).toBe(true);

    // Replay attempt must fail
    const replayRes = await verifyAndDecodeEnvelope({
      rawJson: raw,
      senderPublicKeySpkiB64: mac.publicKeySpkiB64,
      replayGuard: guard,
      nowMs: now + 50,
    });
    expect(replayRes).toEqual({ ok: false, reason: "replayed_nonce" });
  });

  it("rejects tampered payloads, revoked devices, and oversized messages", async () => {
    const mac = await generateIdentityKeyPair();
    const guard = new ReplayGuard();
    const now = Date.now();
    const env = await createSignedEnvelope({
      type: "files.delete_req",
      senderId: "mac-1",
      payload: { path: "/DCIM/photo.jpg" },
      privateKey: mac.privateKey,
      timestamp: now,
    });

    const tampered = { ...env, payload: { path: "/DCIM/important.jpg" } };
    const tamperedRes = await verifyAndDecodeEnvelope({
      rawJson: JSON.stringify(tampered),
      senderPublicKeySpkiB64: mac.publicKeySpkiB64,
      replayGuard: guard,
      nowMs: now,
    });
    expect(tamperedRes).toEqual({ ok: false, reason: "invalid_signature" });

    const revokedRes = await verifyAndDecodeEnvelope({
      rawJson: JSON.stringify(env),
      senderPublicKeySpkiB64: mac.publicKeySpkiB64,
      replayGuard: new ReplayGuard(),
      revokedDeviceIds: new Set(["mac-1"]),
      nowMs: now,
    });
    expect(revokedRes).toEqual({ ok: false, reason: "device_revoked" });

    const oversized = "x".repeat(MAX_CONTROL_MESSAGE_BYTES + 10);
    const sizeRes = await verifyAndDecodeEnvelope({
      rawJson: oversized,
      senderPublicKeySpkiB64: mac.publicKeySpkiB64,
      replayGuard: new ReplayGuard(),
      nowMs: now,
    });
    expect(sizeRes).toEqual({ ok: false, reason: "message_exceeds_max_size" });

    // Bulk transfer/media payloads (> 256 KB, <= 10 MB) are accepted for data types,
    // while control types remain capped at 256 KB.
    const bigChunkEnv = await createSignedEnvelope({
      type: "files.transfer_chunk",
      senderId: "mac-1",
      payload: { dataB64: "A".repeat(360 * 1024) },
      privateKey: mac.privateKey,
      timestamp: now,
    });
    const bigChunkRes = await verifyAndDecodeEnvelope({
      rawJson: JSON.stringify(bigChunkEnv),
      senderPublicKeySpkiB64: mac.publicKeySpkiB64,
      replayGuard: new ReplayGuard(),
      nowMs: now,
    });
    expect(bigChunkRes.ok).toBe(true);

    const bigControlEnv = await createSignedEnvelope({
      type: "session.ping",
      senderId: "mac-1",
      payload: { pad: "A".repeat(300 * 1024) },
      privateKey: mac.privateKey,
      timestamp: now,
    });
    const bigControlRes = await verifyAndDecodeEnvelope({
      rawJson: JSON.stringify(bigControlEnv),
      senderPublicKeySpkiB64: mac.publicKeySpkiB64,
      replayGuard: new ReplayGuard(),
      nowMs: now,
    });
    expect(bigControlRes).toEqual({ ok: false, reason: "message_exceeds_max_size" });
  });

  it("blocks path traversal and malicious path payloads", () => {
    expect(sanitizeRemotePath("/DCIM/Camera")).toEqual({ ok: true, normalized: "/DCIM/Camera" });
    expect(sanitizeRemotePath("/")).toEqual({ ok: true, normalized: "/" });
    expect(sanitizeRemotePath("/DCIM/../../etc/passwd").ok).toBe(false);
    expect(sanitizeRemotePath("../secret").ok).toBe(false);
    expect(sanitizeRemotePath("/foo\\bar").ok).toBe(false);
    expect(sanitizeRemotePath("/foo\0bar").ok).toBe(false);
  });

  it("validates remote input events strictly", () => {
    expect(
      RemoteInputEventSchema.safeParse({
        kind: "pointer",
        action: "down",
        normX: 0.5,
        normY: 0.25,
      }).success,
    ).toBe(true);

    expect(
      RemoteInputEventSchema.safeParse({
        kind: "pointer",
        action: "down",
        normX: 1.5,
        normY: 0.25,
      }).success,
    ).toBe(false);
  });

  it("supports cross-network call resync, renegotiation, and TURN config protocol messages", async () => {
    const mac = await generateIdentityKeyPair();
    const guard = new ReplayGuard();
    const now = Date.now();
    for (const type of ["calls.status_req", "rtc.renegotiate", "session.turn_config"] as const) {
      const env = await createSignedEnvelope({
        type,
        senderId: "mac-1",
        targetId: "android-1",
        payload: { reason: "network_switch" },
        privateKey: mac.privateKey,
        timestamp: now,
      });
      const res = await verifyAndDecodeEnvelope({
        rawJson: JSON.stringify(env),
        senderPublicKeySpkiB64: mac.publicKeySpkiB64,
        replayGuard: guard,
        nowMs: now,
      });
      expect(res.ok).toBe(true);
    }
  });
});
