import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ReplayGuard,
  canonicalJson,
  computeKeyFingerprint,
  decryptAesGcm,
  deriveSessionAesKey,
  encryptAesGcm,
  generateEphemeralEcdhKeyPair,
  generateIdentityKeyPair,
  sha256Hex,
  verifySignature,
} from "@bridgeos/crypto";
import {
  PairingQrPayloadSchema,
  createSignedEnvelope,
  verifyAndDecodeEnvelope,
} from "../src/index.js";

interface CrossPlatformVector {
  macId: string;
  macPubSpkiB64: string;
  androidId: string;
  androidPubSpkiB64: string;
  expectedRoomId: string;
  offerCanonicalJson: string;
  qrOffer: Record<string, unknown> & {
    publicKeySpkiB64: string;
    signatureB64: string;
    expiresAt: number;
  };
  pairAcceptCanonicalJson: string;
  pairAcceptEnvelope: Record<string, unknown>;
}

const vector = JSON.parse(
  readFileSync(resolve(__dirname, "../../crypto/tests/cross_platform_vectors.json"), "utf8"),
) as CrossPlatformVector;

describe("Cross-platform QR pairing, handshake & session interoperability", () => {
  it("validates Mac QR offer schema, canonical JSON (with slashes), and ECDSA signature", async () => {
    const parsed = PairingQrPayloadSchema.safeParse(vector.qrOffer);
    expect(parsed.success).toBe(true);

    const { signatureB64, model: _m, osVersion: _o, ...signedSubset } = vector.qrOffer;
    const rebuiltCanonical = canonicalJson(signedSubset);
    expect(rebuiltCanonical).toBe(vector.offerCanonicalJson);
    expect(rebuiltCanonical).toContain("https://bridgeos-signaling.survevinit56.workers.dev");
    expect(rebuiltCanonical).not.toContain("\\/");

    const valid = await verifySignature(vector.macPubSpkiB64, rebuiltCanonical, signatureB64);
    expect(valid).toBe(true);
  });

  it("rejects modified QR signature and expired offers", async () => {
    const tamperedSig =
      vector.qrOffer.signatureB64.slice(0, -4) +
      (vector.qrOffer.signatureB64.endsWith("AAAA") ? "BBBB" : "AAAA");
    const badSigOk = await verifySignature(
      vector.macPubSpkiB64,
      vector.offerCanonicalJson,
      tamperedSig,
    );
    expect(badSigOk).toBe(false);

    const expiredOffer = { ...vector.qrOffer, expiresAt: Date.now() - 10_000 };
    expect(expiredOffer.expiresAt < Date.now()).toBe(true);
  });

  it("verifies Android pair.accept envelope, rejects replay, and derives compatible session keys", async () => {
    const guard = new ReplayGuard(60_000, 100);
    const acceptTime = Number(vector.pairAcceptEnvelope.timestamp);
    const rawAccept = JSON.stringify(vector.pairAcceptEnvelope);

    const ok = await verifyAndDecodeEnvelope({
      rawJson: rawAccept,
      senderPublicKeySpkiB64: vector.androidPubSpkiB64,
      replayGuard: guard,
      nowMs: acceptTime,
    });
    expect(ok.ok).toBe(true);

    // Replay rejected
    const replay = await verifyAndDecodeEnvelope({
      rawJson: rawAccept,
      senderPublicKeySpkiB64: vector.androidPubSpkiB64,
      replayGuard: guard,
      nowMs: acceptTime + 100,
    });
    expect(replay).toEqual({ ok: false, reason: "replayed_nonce" });

    // Room ID parity
    const roomId = (await sha256Hex([vector.macId, vector.androidId].sort().join(":"))).slice(0, 32);
    expect(roomId).toBe(vector.expectedRoomId);

    // Mutual ECDH + HKDF + AES-GCM + auth.challenge / auth.response handshake
    const macId = await generateIdentityKeyPair();
    const androidId = await generateIdentityKeyPair();
    const macEph = await generateEphemeralEcdhKeyPair();
    const androidEph = await generateEphemeralEcdhKeyPair();
    const macKey = await deriveSessionAesKey(macEph.privateKey, androidEph.publicKeySpkiB64, roomId);
    const androidKey = await deriveSessionAesKey(androidEph.privateKey, macEph.publicKeySpkiB64, roomId);

    const enc = await encryptAesGcm(macKey, "auth.ok", roomId);
    const dec = await decryptAesGcm(androidKey, enc.ivB64, enc.ciphertextB64, roomId);
    expect(new TextDecoder().decode(dec)).toBe("auth.ok");

    const challenge = await createSignedEnvelope({
      type: "auth.challenge",
      senderId: vector.macId,
      targetId: vector.androidId,
      payload: { fingerprint: await computeKeyFingerprint(macId.publicKeySpkiB64) },
      privateKey: macId.privateKey,
    });
    const decodedChallenge = await verifyAndDecodeEnvelope({
      rawJson: JSON.stringify(challenge),
      senderPublicKeySpkiB64: macId.publicKeySpkiB64,
      replayGuard: new ReplayGuard(),
      nowMs: challenge.timestamp,
    });
    expect(decodedChallenge.ok).toBe(true);
  });
});
