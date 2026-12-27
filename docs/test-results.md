# BridgeOS Test Results

Recorded on **2026-12-27** using:
- **Mac**: Apple Silicon `arm64`, 16 GB RAM, macOS `27.2.1` (`26B131`), Rust `1.99.0`, Node `v24.21.0`, pnpm `12.9.1`, OpenJDK `17.0.21`, `scrcpy 5.2`.
- **Android**: Redmi 10 Prime (`22011119TI`, `selene`), Android `13` (SDK `33`), MIUI `V14.0.8.0.TKUINXM`, `arm64-v8a`, serial `124c3bf00603` & wireless ADB.
- **Cloudflare Production Worker**: `https://bridgeos-signaling.survevinit56.workers.dev` (Version `6fc3aa0a-d0e2-4df3-be76-f691f6b6822e`).

## 1. Automated, Cross-Platform & Secret Scan Suites (Post-Fix)

| Suite | Command | Result |
| --- | --- | --- |
| Shared Crypto | `pnpm --filter @bridgeos/crypto test` | **PASS** (4/4 tests) |
| Shared Protocol + Cross-Platform Vector Interop | `pnpm --filter @bridgeos/protocol test` | **PASS** (7/7 tests across `protocol.test.ts` & `cross_platform.test.ts`) |
| Cloudflare Worker Unit Tests | `pnpm --filter @bridgeos/worker test` | **PASS** (4/4 tests) |
| Desktop UI, Auth-State, Aspect-Fit & H.264 Decoder Tests | `pnpm --filter @bridgeos/desktop test` | **PASS** (6/6 tests) |
| Rust Canonical JSON & Identity Unit Tests | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` | **PASS** (2/2 tests, incl. `rust_canonical_json_matches_cross_platform_vector`) |
| Android JVM Unit Tests | `cd apps/android && ./gradlew testDebugUnitTest` | **PASS** (11/11 tests: 6 `CrossPlatformPairingTest` + 5 `ProtocolAndCryptoTest`) |
| Android Lint & Release Build | `cd apps/android && ./gradlew lintDebug assembleDebug assembleRelease` | **PASS** (0 errors) |
| Secret Scan | `gitleaks detect --source .` | **PASS** (0 leaks across 884.54 KB) |

## 2. QR Pairing Root-Cause Findings & Protocol Interop Verification

- **Root Cause 1 (Android AOSP `org.json.JSONObject.quote()`)**: Escaped `/` as `\/` during canonical JSON construction, breaking ECDSA P-256 verification whenever `publicKeySpkiB64`, `ephemeralPubKeyB64`, `challengeNonce`, or `signalingUrl` contained `/`. Fixed via `CryptoUtils.jsonQuote()` and regression-tested with `/Users/vinit/Vinit/BridgeOS/packages/crypto/tests/cross_platform_vectors.json`.
- **Root Cause 2 (Premature Connected State)**: Mac marked raw `:28183` WebSocket open as `Connected` without waiting for `auth.response`, while Android dropped untrusted `auth.challenge` silently instead of replying `DEVICE_NOT_REGISTERED`. Fixed via explicit `authState` gating and signed `auth.challenge` / `auth.response` / `auth.reject` handshake.
- **Root Cause 3 (Pairing ACK & Sender Clobber)**: `:28184` listener overwrote `:28183` active sender and closed on disconnect, while Android closed `:28184` on `onOpen` without waiting for `pair.confirm`. Separated `pairing_tx` (`send_pairing_reply`) from `tx` and implemented `QrOfferValidator` + `sendPairingExchange` 5.5s `pair.confirm` await.
- **Root Cause 4 (RFC1918 LAN IP Ordering)**: `generate_pairing_qr` now sorts `192.168.*` / `10.*` / `172.16-31.*` first so `192.168.0.100:28184` is advertised cleanly to Android.

## 3. macOS Desktop Runtime & Crash Verification

- **Build & Sign**: `pnpm --filter @bridgeos/desktop tauri build --bundles app,dmg` produced `BridgeOS.app` (`13.20 MiB`) and `BridgeOS_1.0.0_aarch64.dmg` (`3.87 MiB`), ad-hoc signed.
- **Startup Verification (`./scripts/macos-smoke.sh`)**:
  - Direct Terminal launch (`PID 34471`): Alive, bound `TCP *:28184 (LISTEN)` and `UDP *:28185`.
  - LaunchServices `open -n` (`PID 35703`): Alive, bound `TCP *:28184 (LISTEN)` and `UDP *:28185`.
  - Finder AppleEvent `osascript` (`PID 37258`): Alive, bound `TCP *:28184 (LISTEN)`, `TCP 127.0.0.1:53031 (LISTEN)` (loopback video WebSocket), and `UDP *:28185`, **0 new crash reports** in `~/Library/Logs/DiagnosticReports/`.

## 4. Real Hardware Verification & Bottleneck Audit (Redmi 10 Prime `124c3bf00603` + MacBook Air)

| Check | Result |
| --- | --- |
| End-to-End QR Pairing & USB Authentication | **PASS** — Portrait QR scanner (`ScanOptions.QR_CODE`) scanned Mac QR, completed `pair.accept`/`pair.confirm`, saved `paired_devices.json` (`Xiaomi 22011119TI`, `A1:8D:7F:8F:F8:82:E7:0A:67:CA:47:F4:A7:A0:5F:2E`), connected USB tunnel `127.0.0.1:28183`, completed mutual ECDSA `auth.challenge`/`auth.response`, and displayed live telemetry (`60% ⚡`, `94% used`, `192.168.0.101`). |
| Pipeline Bottleneck Audit (`13:53` Hardware Logcat) | **DIAGNOSED & FIXED** — Real device `logcat` captured `c2.mtk.avc.encoder 480x1072@30fps` (`output num 930`), spurious keyframe-request loop (`coding.request-sync-frame`), and `:28183` `code=1006` backpressure stall. Fixed via short-edge resolution scaling (`720x1600`), self-contained `SPS+PPS+IDR` keyframes, `KEY_REPEAT_PREVIOUS_FRAME_AFTER`, bounded queues on Android & Rust, dedicated `127.0.0.1` loopback binary WebSocket, FIFO input execution, and `ResizeObserver` viewport fitting. |
| Accessibility Service & App Reinstall | **PASS** — `dev.bridgeos.app/.mirror.BridgeAccessibilityService` verified active in `enabled_accessibility_services`; updated `app-debug.apk` installed cleanly with `Success`. |
| Live Optimized Mirroring & Interactive Stress Test | **PENDING USER APPROVAL TAP** — Both updated apps running side-by-side (`PID 37258` & `MainActivity`); ready for user click **Start Live Mirror** + **Start now** (`MediaProjection`) to record live 10-minute stability, FPS, latency, CPU & RAM measurements. |
