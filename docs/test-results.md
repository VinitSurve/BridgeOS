# BridgeOS Test Results

Recorded on **2026-12-26** using:
- **Mac**: Apple Silicon `arm64`, 16 GB RAM, macOS `27.2.1` (`26B131`), Rust `1.99.0`, Node `v24.21.0`, pnpm `12.9.1`, OpenJDK `17.0.21`, `scrcpy 5.2`.
- **Android**: Redmi 10 Prime (`22011119TI`, `selene`), Android `13` (SDK `33`), MIUI `V14.0.8.0.TKUINXM`, `arm64-v8a`, serial `124c3bf00603` & wireless ADB.
- **Cloudflare Production Worker**: `https://bridgeos-signaling.survevinit56.workers.dev` (Version `6fc3aa0a-d0e2-4df3-be76-f691f6b6822e`).

## 1. Automated & CI Suites

| Suite | Command | Result |
| --- | --- | --- |
| GitHub Actions CI (`main`) | Run `51975187778` | **PASS** (`typescript-and-worker`, `desktop-macos`, `android`, `secret-scan` all green) |
| Shared Crypto & Protocol | `pnpm -r --filter './packages/*' test` | **PASS** (8/8 tests) |
| Cloudflare Worker Unit & Live Production E2E | `pnpm --filter @bridgeos/worker test` + `node scripts/smoke-test.mjs --url https://bridgeos-signaling.survevinit56.workers.dev` | **PASS** (4/4 unit + live WSS E2E `LIVE_WORKER_WS_E2E_PASSED`) |
| Desktop UI & Rust | `pnpm --filter @bridgeos/desktop test` + `cargo test` | **PASS** (3/3 Vitest + 1/1 Rust unit test) |
| Android Unit Tests & Lint | `cd apps/android && ./gradlew testDebugUnitTest lintDebug` | **PASS** (5/5 JVM tests, 0 lint errors) |

## 2. macOS Desktop Runtime & Crash Verification

- **Root Cause of `22:04` / `22:10` `SIGABRT` (`objc_exception_rethrow` in `NSAppleEventManager`)**: `transport.rs` called `tokio::spawn` inside Tauri `.setup()`, panicking outside a Tokio reactor during `applicationDidFinishLaunching` and unwinding across `NSAppleEventManager`. Additionally, ad-hoc Keychain queries delayed startup with `CSSMERR_CSP_USER_CANCELED`.
- **Verification (`./scripts/macos-smoke.sh`)**:
  - Direct Terminal launch (`PID 80416`): Alive, bound `TCP *:28184 (LISTEN)` and `UDP *:28185`.
  - LaunchServices `open -n` (`PID 81557`): Alive, bound `TCP *:28184 (LISTEN)` and `UDP *:28185`.
  - Finder AppleEvent `osascript` (`PID 83040`): Alive, bound `TCP *:28184 (LISTEN)` and `UDP *:28185`, **0 new crash reports** in `~/Library/Logs/DiagnosticReports/`.

## 3. Real Hardware Verification (Redmi 10 Prime)

| Check | Result |
| --- | --- |
| Android APK Install & Foreground Service | **PASS** — `dev.bridgeos.app` installed, `BridgeServerService` foreground (`id=1001`) active. |
| Android Instrumentation Suite (`connectedDebugAndroidTest`) | **PASS** — 4/4 tests passed (`androidKeystoreIdentitySignsAndVerifiesOnDevice`, `createsSignedProtocolEnvelopeWithKeystore`, `storageProviderListsRootDirectorySafely`, `probesCellularCallAudioSupportHonestlyOnRealHardware`). |
| Live Ports & LAN Discovery | **PASS** — UDP `:28185` beacon from `192.168.0.100`, USB `:28183` WS, and LAN `:28183` WS all verified. |
| `scrcpy 5.2` Coexistence on `:28183` | **PASS** — Video+audio captured at `93.9 MB/s` over wireless ADB with zero port conflicts. |
| Live Paired End-to-End UI + Mobile-Data WebRTC | **PENDING USER INTERACTION** — Awaiting QR scan + Android runtime permissions on the running apps. |
