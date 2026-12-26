# BridgeOS Threat Model

| Threat | Attack Vector | Mitigation Implemented | Residual Risk / Notes |
| --- | --- | --- | --- |
| **Unauthorized device pairing** | Rogue device scans QR or sends fake `pair.accept` | Short-lived 5-min QR expiry, challenge nonce, ECDSA fingerprint verification, explicit user approval on Android | User must physically control Android to scan QR / confirm fingerprint |
| **Stolen device credentials** | Extraction of private keys from disk | Android keys stored non-exportably in `AndroidKeyStore`; Mac private key stored in macOS Keychain | Rooted/unlocked physical access can still use app until revoked from peer |
| **Replay attacks** | Re-sending captured signed JSON frames | `ReplayGuard` enforces ±60s timestamp skew and bounded LRU nonce cache across TS, Rust, Kotlin, and Cloudflare DO | None within clock-skew window |
| **Session hijacking / Key swap** | Attacker registers existing `deviceId` with different public key in signaling room | `BridgeSignalingDO` rejects `register` if unexpired peer exists with a different `publicKeySpkiB64` (`public_key_mismatch`) | Mitigated |
| **Malicious control messages** | Forged `mirror.input_event` or `files.delete_req` | Strict Zod/Kotlin schema validation, coordinate clamping `[0,1]`, signature verification, `remoteSessionAuthorized` flag | Requires compromised paired device |
| **Path traversal / malicious file transfer** | `../../etc/passwd` or tampered file bytes | `sanitizeRemotePath` + canonical root prefix validation + mandatory SHA-256 verification on completion | Symlinks inside user-writable folders checked via `canonicalFile` |
| **Cloud signaling abuse / DoS** | Flooding Worker WebSocket or stashing arbitrary data | Per-sender rate limit (`120/min`), 256 KB frame cap, strict `allowedKinds` whitelist (`rtc.*`, `auth.*`, `pair.*`) | Public room IDs should stay derived from random device UUIDs |
| **Compromised dependencies** | Supply-chain vulnerabilities | GitHub Actions dependency audit (`pnpm audit`, `cargo`, Gradle) + Gitleaks secret scanning | Keep lockfiles updated |
