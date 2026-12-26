const subtle = globalThis.crypto.subtle;

export function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

export function fromBase64(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomBytes(length: number): Uint8Array {
  const buf = new Uint8Array(length);
  globalThis.crypto.getRandomValues(buf);
  return buf;
}

export function randomNonceB64(byteLength = 24): string {
  return toBase64(randomBytes(byteLength));
}

export async function sha256Bytes(data: Uint8Array | string): Promise<Uint8Array> {
  const input = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  const digest = await subtle.digest("SHA-256", copy);
  return new Uint8Array(digest);
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  return toHex(await sha256Bytes(data));
}

export async function computeKeyFingerprint(publicKeySpkiB64: string): Promise<string> {
  const spki = fromBase64(publicKeySpkiB64);
  const digest = await sha256Bytes(spki);
  return Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, "0").toUpperCase()).join(
    ":",
  );
}

export interface IdentityKeyPair {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicKeySpkiB64: string;
  fingerprint: string;
}

export async function generateIdentityKeyPair(): Promise<IdentityKeyPair> {
  const pair = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const spki = new Uint8Array(await subtle.exportKey("spki", pair.publicKey));
  const publicKeySpkiB64 = toBase64(spki);
  const fingerprint = await computeKeyFingerprint(publicKeySpkiB64);
  return {
    privateKey: pair.privateKey,
    publicKey: pair.publicKey,
    publicKeySpkiB64,
    fingerprint,
  };
}

export async function importPublicIdentityKey(publicKeySpkiB64: string): Promise<CryptoKey> {
  const spki = fromBase64(publicKeySpkiB64);
  const copy = new Uint8Array(spki.byteLength);
  copy.set(spki);
  return subtle.importKey("spki", copy, { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
}

export async function exportPrivateKeyPkcs8B64(privateKey: CryptoKey): Promise<string> {
  const pkcs8 = new Uint8Array(await subtle.exportKey("pkcs8", privateKey));
  return toBase64(pkcs8);
}

export async function importPrivateIdentityKey(pkcs8B64: string): Promise<CryptoKey> {
  const pkcs8 = fromBase64(pkcs8B64);
  const copy = new Uint8Array(pkcs8.byteLength);
  copy.set(pkcs8);
  return subtle.importKey("pkcs8", copy, { name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
}

export async function signData(privateKey: CryptoKey, data: Uint8Array | string): Promise<string> {
  const input = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  const sig = await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, copy);
  return toBase64(new Uint8Array(sig));
}

export async function verifySignature(
  publicKeyOrSpkiB64: CryptoKey | string,
  data: Uint8Array | string,
  signatureB64: string,
): Promise<boolean> {
  try {
    const publicKey =
      typeof publicKeyOrSpkiB64 === "string"
        ? await importPublicIdentityKey(publicKeyOrSpkiB64)
        : publicKeyOrSpkiB64;
    const input = typeof data === "string" ? new TextEncoder().encode(data) : data;
    const inputCopy = new Uint8Array(input.byteLength);
    inputCopy.set(input);
    const sig = fromBase64(signatureB64);
    const sigCopy = new Uint8Array(sig.byteLength);
    sigCopy.set(sig);
    return await subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, sigCopy, inputCopy);
  } catch {
    return false;
  }
}

export interface EphemeralEcdhKeyPair {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicKeySpkiB64: string;
}

export async function generateEphemeralEcdhKeyPair(): Promise<EphemeralEcdhKeyPair> {
  const pair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ]);
  const spki = new Uint8Array(await subtle.exportKey("spki", pair.publicKey));
  return {
    privateKey: pair.privateKey,
    publicKey: pair.publicKey,
    publicKeySpkiB64: toBase64(spki),
  };
}

export async function deriveSessionAesKey(
  localEcdhPrivateKey: CryptoKey,
  remoteEcdhPublicKeySpkiB64: string,
  saltStr: string,
  infoStr = "bridgeos-v1-session",
): Promise<CryptoKey> {
  const remoteSpki = fromBase64(remoteEcdhPublicKeySpkiB64);
  const remoteCopy = new Uint8Array(remoteSpki.byteLength);
  remoteCopy.set(remoteSpki);
  const remotePub = await subtle.importKey(
    "spki",
    remoteCopy,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const sharedBits = await subtle.deriveBits(
    { name: "ECDH", public: remotePub },
    localEcdhPrivateKey,
    256,
  );
  const ikm = await subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);
  const saltBytes = new TextEncoder().encode(saltStr);
  const infoBytes = new TextEncoder().encode(infoStr);
  return subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: saltBytes, info: infoBytes },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function encryptAesGcm(
  key: CryptoKey,
  plaintext: Uint8Array | string,
  aad?: string,
): Promise<{ ivB64: string; ciphertextB64: string }> {
  const iv = randomBytes(12);
  const ivCopy = new Uint8Array(iv);
  const pt = typeof plaintext === "string" ? new TextEncoder().encode(plaintext) : plaintext;
  const ptCopy = new Uint8Array(pt);
  const params: AesGcmParams = aad
    ? { name: "AES-GCM", iv: ivCopy, additionalData: new TextEncoder().encode(aad) }
    : { name: "AES-GCM", iv: ivCopy };
  const encrypted = await subtle.encrypt(params, key, ptCopy);
  return {
    ivB64: toBase64(iv),
    ciphertextB64: toBase64(new Uint8Array(encrypted)),
  };
}

export async function decryptAesGcm(
  key: CryptoKey,
  ivB64: string,
  ciphertextB64: string,
  aad?: string,
): Promise<Uint8Array> {
  const iv = fromBase64(ivB64);
  const ivCopy = new Uint8Array(iv);
  const ct = fromBase64(ciphertextB64);
  const ctCopy = new Uint8Array(ct);
  const params: AesGcmParams = aad
    ? { name: "AES-GCM", iv: ivCopy, additionalData: new TextEncoder().encode(aad) }
    : { name: "AES-GCM", iv: ivCopy };
  const decrypted = await subtle.decrypt(params, key, ctCopy);
  return new Uint8Array(decrypted);
}

/**
 * Canonical JSON serialization for deterministic signing across TypeScript, Rust, and Kotlin.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalJson(item)).join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return "{" + keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",") + "}";
}

/**
 * Bounded replay-protection window combining timestamp skew checks and nonce deduplication.
 */
export class ReplayGuard {
  private readonly seenNonces = new Map<string, number>();
  private readonly maxSkewMs: number;
  private readonly maxEntries: number;

  constructor(maxSkewMs = 60_000, maxEntries = 10_000) {
    this.maxSkewMs = maxSkewMs;
    this.maxEntries = maxEntries;
  }

  checkAndRecord(nonce: string, timestampMs: number, nowMs = Date.now()): {
    ok: boolean;
    reason?: "expired_or_future_timestamp" | "replayed_nonce" | "invalid_nonce";
  } {
    if (!nonce || nonce.length < 12 || nonce.length > 128) {
      return { ok: false, reason: "invalid_nonce" };
    }
    if (Math.abs(nowMs - timestampMs) > this.maxSkewMs) {
      return { ok: false, reason: "expired_or_future_timestamp" };
    }
    this.pruneExpired(nowMs);
    if (this.seenNonces.has(nonce)) {
      return { ok: false, reason: "replayed_nonce" };
    }
    if (this.seenNonces.size >= this.maxEntries) {
      const oldestKey = this.seenNonces.keys().next().value;
      if (oldestKey !== undefined) {
        this.seenNonces.delete(oldestKey);
      }
    }
    this.seenNonces.set(nonce, timestampMs);
    return { ok: true };
  }

  private pruneExpired(nowMs: number): void {
    for (const [k, ts] of this.seenNonces.entries()) {
      if (nowMs - ts > this.maxSkewMs) {
        this.seenNonces.delete(k);
      } else {
        break;
      }
    }
  }
}
