# BridgeOS Security Architecture

## Identity & Key Management

- **Asymmetric Identity**: Each Mac and Android device generates a unique ECDSA P-256 (`secp256r1`) keypair at first launch.
  - **macOS**: Stored in macOS Keychain under service `dev.bridgeos.desktop`.
  - **Android**: Generated and kept non-exportable inside `AndroidKeyStore` (`bridgeos_identity_p256`).
  - **Trust Store**: Paired peer public keys (X.509 SPKI DER) and SHA-256 fingerprints are persisted in `EncryptedSharedPreferences` (Android) and app trust storage (macOS).
- **Signature Format**: Signatures are encoded as 64-byte IEEE P1363 `(r || s)` Base64 over deterministic canonical JSON (`canonicalJson`).

## Pairing & Authentication

1. Mac generates a time-limited (5 minute) QR pairing offer containing its `deviceId`, `publicKeySpkiB64`, ephemeral ECDH P-256 public key, `challengeNonce`, LAN endpoints, and ECDSA signature.
2. Android scans the QR code (or pastes the offer), displays/verifies the fingerprint, stores Mac's public key, and replies with a signed `pair.accept` envelope.
3. Every subsequent control message across USB, LAN, or WebRTC DataChannel must pass:
   - Protocol version check (`v == 1`)
   - Maximum message size cap (256 KB control, 64 KB clipboard, 256 KB file chunks)
   - Device trust & non-revoked check
   - `ReplayGuard` check (±60s clock skew window + bounded nonce deduplication)
   - ECDSA P-256 signature verification

## Access Controls & Hardening

- **No exposed ADB over internet**: ADB is only invoked locally over USB (`127.0.0.1` loopback tunnel).
- **No arbitrary shell execution**: Neither client exposes a shell endpoint.
- **Path traversal protection**: `sanitizeRemotePath` + canonical path prefix checks (`canonicalFile.path.startsWith(root.path)`) block `..`, null bytes, backslashes, and symlink escapes.
- **Transfer integrity**: Completed file transfers are verified end-to-end with SHA-256.
- **Remote control safety**: `BridgeAccessibilityService` refuses all gestures unless `remoteSessionAuthorized` is true for an active authenticated session, and Mac displays a persistent amber banner with an **Emergency Disconnect** button.
- **Device Revocation**: Revoking a peer deletes trust locally, signals `revoke_peer` to the Cloudflare Durable Object, and immediately severs active sockets.
