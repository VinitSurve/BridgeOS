# BridgeOS Test Results

Recorded on **2026-12-26** using:
- **Mac**: Apple Silicon `arm64`, 16 GB RAM, macOS `27.2.1` (`26B131`), Rust `1.99.0`, Node `v24.21.0`, pnpm `12.9.1`, OpenJDK `17.0.21`, `scrcpy 5.2`.
- **Android**: Redmi 10 Prime (`22011119TI`, `selene`), Android `13` (SDK `33`), MIUI `V14.0.8.0.TKUINXM`, `arm64-v8a`, serial `124c3bf00603`.

## 1. Automated Unit, Integration & Security Suites

| Suite | Command | Result |
| --- | --- | --- |
| Shared Crypto (`@bridgeos/crypto`) | `pnpm -r --filter './packages/*' test` | **PASS** (4/4 tests: ECDSA P-256, ECDH+HKDF+AES-GCM, ReplayGuard, SHA-256) |
| Shared Protocol (`@bridgeos/protocol`) | `pnpm -r --filter './packages/*' test` | **PASS** (4/4 tests: signed envelope, tamper/revoked/oversize rejection, path traversal block, input schema) |
| Cloudflare Worker (`@bridgeos/worker`) | `pnpm --filter @bridgeos/worker test` | **PASS** (4/4 tests: STUN/TURN config, `/health`, `/ice-config`, `BridgeSignalingDO` auth/replay/hijack/revocation) |
| Live Worker SQLite DO WebSocket E2E | `node scripts/smoke-test.mjs` | **PASS** (`LIVE_WORKER_WS_E2E_PASSED`: live `wrangler dev` WS register, relay, and replay rejection) |
| Desktop UI (`@bridgeos/desktop`) | `pnpm --filter @bridgeos/desktop build && pnpm --filter @bridgeos/desktop test` | **PASS** (Vite production bundle + 2/2 Vitest tests) |
| Desktop Rust (`bridgeos-desktop`) | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` | **PASS** (1/1 unit test: Keychain/fallback ECDSA P-256 signing & device revocation) |
| Android Unit Tests & Lint | `cd apps/android && ./gradlew testDebugUnitTest lintDebug` | **PASS** (4/4 JVM tests: canonical JSON, DER↔P1363 ECDSA conversion, ReplayGuard, PathSanitizer; 0 lint errors) |
| Secret Scanning | `gitleaks detect --source .` | **PASS** (0 leaks found) |

## 2. Real Hardware Verification (Redmi 10 Prime + MacBook Air)

| Check | Command / Method | Result |
| --- | --- | --- |
| ADB Device Inspection | `adb -s 124c3bf00603 shell getprop ...` | **PASS** — Verified Android 13 (SDK 33), MIUI `V14.0.8.0.TKUINXM`, `1080x2400`, Wi-Fi `192.168.0.100`. |
| USB `scrcpy 5.2` Video Hardware Mirroring | `scrcpy --serial 124c3bf00603 --no-window --no-audio --max-size=720 --max-fps=30 --record=... --time-limit=3` | **PASS** — Pushed `scrcpy-server` at 107.2 MB/s; recorded 69 KB H.264 stream from `[Xiaomi] Redmi 22011119TI (Android 13)`. |
| USB `scrcpy 5.2` Video + Audio Capture | `scrcpy --serial 124c3bf00603 --no-window --max-size=720 --max-fps=30 --record=... --time-limit=2` | **PASS** — Video + audio stream captured cleanly on Android 13. |
| Android APK Install & Instrumentation (`connectedDebugAndroidTest`) | `adb -s 124c3bf00603 install -r app-debug.apk` / `./gradlew connectedDebugAndroidTest` | **BLOCKED (Physical Device Setting)** — Failed with `INSTALL_FAILED_USER_RESTRICTED: Install canceled by user`. MIUI 14 requires enabling **Developer Options → Install via USB** and confirming the prompt on the physical phone screen. |
| Live Cross-Network WebRTC + File Resume + Cellular Call Audio Probe on Device | Pending APK install & `wrangler deploy` | **NOT RUN** — Awaiting MIUI "Install via USB" approval and Cloudflare `wrangler login`. Cellular call audio restriction (`EX_SECURITY` + no macOS HFP-HF) documented in `docs/calling-limitations.md`. |

## 3. Release Artifacts & SHA-256 Checksums

- `BridgeOS_1.0.0_aarch64.dmg` (3.8 MiB): `4d61158dade53b6242e1851a478ab5320334b795005509ac559afb05da0d235e`
- `app-debug.apk` (57 MB): `8a98e9f1e7920545241c745e9e808d765a087cadda4dd9d5c3b7641e012dec35`
- `app-release-unsigned.apk` (51 MB): `eb3788138c2102f766a28a2981d1b0d1cf004541383790ae4f752222bedce58`
