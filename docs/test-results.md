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
| Desktop UI, Auth-State, Aspect-Fit, H.264 & Telemetry Tests | `pnpm --filter @bridgeos/desktop test` | **PASS** (7/7 tests, incl. `N/A` null-telemetry formatting) |
| Rust Canonical JSON, Identity & `scrcpy` PTY/MIUI/Session Tests | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` | **PASS** (5/5 unit tests PASS; 1 hardware `#[ignore]` test) |
| Real-Device `scrcpy` Lifecycle Hardware Test | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml real_device_scrcpy_lifecycle_and_telemetry -- --ignored --nocapture` | **PASS** (1/1 passed in `6.41s`; verified `start` -> `video_stream_active=true` -> live `fps`/`resolution`/`cpu`/`ram` -> `stop` -> `restart` -> `0` stale PIDs) |
| Android JVM Unit Tests | `cd apps/android && ./gradlew testDebugUnitTest` | **PASS** (11/11 tests: 6 `CrossPlatformPairingTest` + 5 `ProtocolAndCryptoTest`) |
| Android Lint & Release Build | `cd apps/android && ./gradlew lintDebug assembleDebug assembleRelease` | **PASS** (0 errors) |
| Secret Scan | `gitleaks detect --source .` | **PASS** (0 leaks across 924.86 KB) |

## 2. QR Pairing Root-Cause Findings & Protocol Interop Verification

- **Root Cause 1 (Android AOSP `org.json.JSONObject.quote()`)**: Escaped `/` as `\/` during canonical JSON construction, breaking ECDSA P-256 verification whenever `publicKeySpkiB64`, `ephemeralPubKeyB64`, `challengeNonce`, or `signalingUrl` contained `/`. Fixed via `CryptoUtils.jsonQuote()` and regression-tested with `/Users/vinit/Vinit/BridgeOS/packages/crypto/tests/cross_platform_vectors.json`.
- **Root Cause 2 (Premature Connected State)**: Mac marked raw `:28183` WebSocket open as `Connected` without waiting for `auth.response`, while Android dropped untrusted `auth.challenge` silently instead of replying `DEVICE_NOT_REGISTERED`. Fixed via explicit `authState` gating and signed `auth.challenge` / `auth.response` / `auth.reject` handshake.
- **Root Cause 3 (Pairing ACK & Sender Clobber)**: `:28184` listener overwrote `:28183` active sender and closed on disconnect, while Android closed `:28184` on `onOpen` without waiting for `pair.confirm`. Separated `pairing_tx` (`send_pairing_reply`) from `tx` and implemented `QrOfferValidator` + `sendPairingExchange` 5.5s `pair.confirm` await.
- **Root Cause 4 (RFC1918 LAN IP Ordering)**: `generate_pairing_qr` now sorts `192.168.*` / `10.*` / `172.16-31.*` first so `192.168.0.100:28184` is advertised cleanly to Android.

## 3. macOS Desktop Runtime & Crash Verification

- **Build & Sign**: `pnpm --filter @bridgeos/desktop tauri build --bundles app,dmg` produced `BridgeOS.app` (`13.25 MiB`) and `BridgeOS_1.0.0_aarch64.dmg` (`3.92 MiB`), ad-hoc signed and verified with `codesign --verify --deep --strict`.
- **Startup Verification (`./scripts/macos-smoke.sh`)**:
  - Direct Terminal launch (`PID 27370`): Alive, bound `TCP *:28184 (LISTEN)` and `UDP *:28185`.
  - LaunchServices `open -n` (`PID 28623`): Alive, bound `TCP *:28184 (LISTEN)` and `UDP *:28185`.
  - Finder AppleEvent `osascript` (`PID 30213`): Alive, bound `TCP *:28184 (LISTEN)` and `UDP *:28185`, **0 new crash reports** in `~/Library/Logs/DiagnosticReports/`.

## 5. Verified `scrcpy` Session, Live Telemetry & MIUI Permission Fix (Redmi 10 Prime + MacBook Air)

- **Live GUI Screenshot Verification (`BridgeOS.app` `PID 68744` + `scrcpy` `PID 75897`)**:
  - Topbar & Sidebar cleanly separated states: `USB ADB Ready` (green), `Mirror Live · 31 FPS` (green), and `BridgeOS Session: Offline` (amber — no contradictory "Connected / Not Connected").
  - Telemetry matrix verified live during active mirroring: `ADB USB: Connected`, `Device: Paired (1)`, `BridgeOS Auth: Disconnected`, `scrcpy Process: PID 75897`, `Video Stream: Active`, `Remote Input: Active`.
  - Live metrics streamed in real time via `/usr/bin/script -q /dev/null` PTY flush: `Resolution: 720x1600`, `Live FPS: 31 FPS` (`21–51 FPS` logged per second), `Frames Skipped: 4`, `Frames Streamed: 1247`, `Mac CPU: 6.4 %`, `Mac RAM: 101.1 MB`, `Decoder: VideoToolbox Hardware + Metal`, `Input Active: uhid`.
  - Missing metrics when stopped render `N/A` (never `null FPS`).
  - MIUI `WRITE_SECURE_SETTINGS` (`stay_on_while_plugged_in`) permission denial probed upfront without modifying device settings; `--stay-awake` safely omitted and non-fatal `Notice` shown with zero stack-trace pollution.
- **Stop / Restart / Stale PID Cleanup (`real_device_scrcpy_lifecycle_and_telemetry`)**:
  - Resolved auto-selection when both wired USB (`124c3bf00603`) and wireless TLS (`adb-124c3bf00603-AsYZ2e._adb-tls-connect._tcp`) ADB interfaces are active simultaneously.
  - Verified full `start -> streaming -> stop -> restart -> stop` cycle on physical Redmi 10 Prime (`1/1 passed` in `6.41s`), leaving `0` orphaned `scrcpy` processes (`ps aux`).

## 4. Real Hardware Benchmarks: Custom Pipeline vs `scrcpy 5.2` (Redmi 10 Prime + MacBook Air)

| Metric / Stage | Custom (`MediaProjection` + WebCodecs + Accessibility) | `scrcpy 5.2` USB (`Metal + VideoToolbox + UHID`) |
| --- | --- | --- |
| **Live Animated Benchmark (`720x1600`, Chrome 60fps test)** | `14:02` run (`MainActivity`): `CCodecBufferChannel n 7 / 3.3s` (~2 FPS static), `AccessibilityService` cancelled **62/62** rapid scroll gestures (`65ms` wheel vs `180ms` swipe) | `14:06–14:07` active animation: **`28–31 FPS`** (`30fps` cap, `1.9%` Mac CPU, `68.3 MB` RSS); **`37–41 FPS`** (`60fps` cap, `9.2%` Mac CPU, `90.6 MB` RSS, `VideoToolbox` `720x1600`, `145–153 MB/s` server push) |
| **Input Mechanism on MIUI 14 (`persist.security.adbinput=0`)** | Accessibility `dispatchGesture` (`INJECT_EVENTS` blocked for shell, blind drag until `up`, `62` scroll cancellations prior to `210ms` cooldown fix) | `/dev/uhid` (`crw-rw---- uhid:uhid`) kernel virtual mouse & keyboard works immediately without requiring MIUI `persist.security.adbinput=1` |
| **Architecture Decision** | Retained for cross-network WebRTC + fixed `isTcpNoDelay=true`, `KEY_MAX_B_FRAMES=0`, `210ms` scroll coalescing & `gestureInFlight` guard | **Promoted to Primary USB/LAN Engine** in `scrcpy_mgr.rs` & `MirrorPage.tsx` with auto `UHID`/`SDK` detection, short-edge scaling, live FPS/CPU/RAM telemetry, docked positioning, and BridgeOS nav buttons |
| **Updated APK Install Status** | Built `app-debug.apk` & `app-release.apk` (`11/11` JVM tests, `0` lint errors); ADB install hit MIUI `INSTALL_FAILED_USER_RESTRICTED` — awaiting user approval tap on phone | `scrcpy 5.2` USB backend requires zero APK reinstall and is ready to launch immediately from updated `BridgeOS.app` (`PID 27672`) |
