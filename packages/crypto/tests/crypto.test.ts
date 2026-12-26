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
  randomNonceB64,
  sha256Hex,
  signData,
  verifySignature,
} from "../src/index.js";

describe("@bridgeos/crypto", () => {
  it("generates ECDSA P-256 keys, fingerprints, signs and verifies", async () => {
    const alice = await generateIdentityKeyPair();
    expect(alice.fingerprint).toMatch(/^([0-9A-F]{2}:){15}[0-9A-F]{2}$/);
    expect(await computeKeyFingerprint(alice.publicKeySpkiB64)).toBe(alice.fingerprint);

    const payload = canonicalJson({ b: 2, a: "hello", nested: { z: 1, m: true } });
    expect(payload).toBe('{"a":"hello","b":2,"nested":{"m":true,"z":1}}');

    const sig = await signData(alice.privateKey, payload);
    expect(await verifySignature(alice.publicKeySpkiB64, payload, sig)).toBe(true);
    expect(await verifySignature(alice.publicKeySpkiB64, payload + "!", sig)).toBe(false);
  });

  it("derives identical ECDH P-256 + HKDF AES-256-GCM session keys on both peers", async () => {
    const macEcdh = await generateEphemeralEcdhKeyPair();
    const androidEcdh = await generateEphemeralEcdhKeyPair();

    const macKey = await deriveSessionAesKey(
      macEcdh.privateKey,
      androidEcdh.publicKeySpkiB64,
      "pair-salt-123",
    );
    const androidKey = await deriveSessionAesKey(
      androidEcdh.privateKey,
      macEcdh.publicKeySpkiB64,
      "pair-salt-123",
    );

    const { ivB64, ciphertextB64 } = await encryptAesGcm(
      macKey,
      "BridgeOS secret clipboard",
      "frame-1",
    );
    const decrypted = await decryptAesGcm(androidKey, ivB64, ciphertextB64, "frame-1");
    expect(new TextDecoder().decode(decrypted)).toBe("BridgeOS secret clipboard");

    await expect(
      decryptAesGcm(androidKey, ivB64, ciphertextB64, "wrong-aad"),
    ).rejects.toThrow();
  });

  it("enforces replay protection and timestamp skew", () => {
    const guard = new ReplayGuard(60_000, 100);
    const now = 1_700_000_000_000;
    const nonce = randomNonceB64();

    expect(guard.checkAndRecord(nonce, now, now)).toEqual({ ok: true });
    expect(guard.checkAndRecord(nonce, now, now + 100)).toEqual({
      ok: false,
      reason: "replayed_nonce",
    });
    expect(guard.checkAndRecord(randomNonceB64(), now - 120_000, now)).toEqual({
      ok: false,
      reason: "expired_or_future_timestamp",
    });
  });

  it("computes deterministic SHA-256 hex digest", async () => {
    const hash = await sha256Hex("BridgeOS");
    expect(hash).toHaveLength(64);
    expect(hash).toBe(await sha256Hex("BridgeOS"));
  });
});
