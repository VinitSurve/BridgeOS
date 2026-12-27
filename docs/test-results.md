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
| Desktop UI, Auth-State, Aspect-Fit, H.264 & Telemetry Tests | `pnpm --filter @bridgeos/desktop test` | **PASS** (7/7 tests) |
| Rust Canonical JSON, Identity & `scrcpy_mgr` Unit Tests | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml scrcpy_mgr::tests cross_platform_tests` | **PASS** (5/5 unit tests PASS: `"BR"` header, portrait/landscape `map_touch_coords`, USB HID key/char map, session state gating, RFC 8785 vector; 1 `#[ignore]` hardware test; note `crypto_store::tests::generates_and_verifies_ecdsa_p256_identity` awaits interactive Keychain prompt on unsigned debug test binaries) |
| Real-Device Embedded `scrcpy-server` & UHID Hardware Test | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml real_device_embedded_scrcpy_stream_and_uhid_control -- --ignored --nocapture` | **PASS** (1/1 passed in `3.37s`; verified `"BR"` H.264 packets over loopback, `video_stream_active=true`, `input_active=true`, UHID touch down/up, and clean stop) |
| Android JVM Unit Tests | `cd apps/android && ./gradlew testDebugUnitTest` | **PASS** (11/11 tests: 6 `CrossPlatformPairingTest` + 5 `ProtocolAndCryptoTest`) |
| Android Lint & Release Build | `cd apps/android && ./gradlew lintDebug assembleDebug assembleRelease` | **PASS** (0 errors) |
| Secret Scan | `gitleaks detect --source .` | **PASS** (0 leaks across 924.86 KB) |

## 2. QR Pairing Root-Cause Findings & Protocol Interop Verification

- **Root Cause 1 (Android AOSP `org.json.JSONObject.quote()`)**: Escaped `/` as `\/` during canonical JSON construction, breaking ECDSA P-256 verification whenever `publicKeySpkiB64`, `ephemeralPubKeyB64`, `challengeNonce`, or `signalingUrl` contained `/`. Fixed via `CryptoUtils.jsonQuote()` and regression-tested with `/Users/vinit/Vinit/BridgeOS/packages/crypto/tests/cross_platform_vectors.json`.
- **Root Cause 2 (Premature Connected State)**: Mac marked raw `:28183` WebSocket open as `Connected` without waiting for `auth.response`, while Android dropped untrusted `auth.challenge` silently instead of replying `DEVICE_NOT_REGISTERED`. Fixed via explicit `authState` gating and signed `auth.challenge` / `auth.response` / `auth.reject` handshake.
- **Root Cause 3 (Pairing ACK & Sender Clobber)**: `:28184` listener overwrote `:28183` active sender and closed on disconnect, while Android closed `:28184` on `onOpen` without waiting for `pair.confirm`. Separated `pairing_tx` (`send_pairing_reply`) from `tx` and implemented `QrOfferValidator` + `sendPairingExchange` 5.5s `pair.confirm` await.
- **Root Cause 4 (RFC1918 LAN IP Ordering)**: `generate_pairing_qr` now sorts `192.168.*` / `10.*` / `172.16-31.*` first so `192.168.0.100:28184` is advertised cleanly to Android.

## 3. macOS Desktop Runtime & Crash Verification

- **Build & Sign**: `pnpm --filter @bridgeos/desktop tauri build --bundles app,dmg` produced `BridgeOS.app` (`13.57 MiB`) and `BridgeOS_1.0.0_aarch64.dmg` (`4.00 MiB`), ad-hoc signed and verified with `codesign --verify --deep --strict`.
- **Startup Verification (`./scripts/macos-smoke.sh`)**:
  - Direct Terminal launch (`PID 27808`): Alive, bound `TCP *:28184 (LISTEN)` and `UDP *:28185`.
  - LaunchServices `open -n` (`PID 29086`): Alive, bound `TCP *:28184 (LISTEN)` and `UDP *:28185`.
  - Finder AppleEvent `osascript` (`PID 30639`): Alive, bound `TCP *:28184 (LISTEN)` and `UDP *:28185`, **0 crash reports** in `~/Library/Logs/DiagnosticReports/`.

## 5. Embedded `scrcpy-server` Video, 60 FPS Canvas Presentation & UHID Control Verification (Redmi 10 Prime + MacBook Air)

- **Root Causes Diagnosed & Fixed**:
  1. **Missing Embedded Preview**: `scrcpy` CLI previously spawned a separate SDL window outside `BridgeOS.app`. Switched to Rust-managed `scrcpy-server 5.2` over `adb reverse` (`TcpStream` kept unsplit so `adbd` never receives a TCP half-close `FIN`), streaming raw H.264 Annex-B (`"BR"`) + optional 48kHz stereo PCM (`"BA"`) directly into BridgeOS's `H264CanvasDecoder` `<canvas>`.
  2. **2 FPS Bottleneck**: React's inline `onAttachCanvas` callback identity changed on every `setDecodedMetrics` render, triggering `useEffect` cleanup -> `onAttachCanvas(null)` (`Presented` stayed at 1–2 FPS while `Decoded` ran at 34+ FPS) and repeatedly sending `CTRL_TYPE_RESET_VIDEO`. Additionally, `h264Decoder.ts` `idle_tick` reset 500ms windows right after `VideoDecoder.output`. Stabilizing `handleAttachCanvas` with `useCallback` + ref guard and gating `idle_tick` raised rendered FPS to match decoded FPS (**60–64 FPS**).
- **Live GUI & Hardware Verification (`BridgeOS.app` `PID 30639`)**:
  - **Embedded Portrait 60 FPS (`720x1600`)**: Visual screenshots verified live Chrome `requestAnimationFrame` frames inside BridgeOS `<canvas>` at **`Src 60 FPS · Render 60 FPS · 2.2 Mbps`** (`61–64 FPS` peaks observed), `BridgeOS Auth · usb`, `UHID Touch & Keyboard ✓`.
  - **Landscape Rotation (`1600x720`)**: Verified via `wm user-rotation lock 1` that `SCRCPY_META_SESSION_OPEN` (`1600x720`) dynamically swaps embedded `<canvas>` dimensions cleanly (`Src 47 FPS · Render 31 FPS · 7.2 Mbps`, crisp unstretched aspect ratio) and restores `720x1600` (`64 FPS`) cleanly.
  - **Direct UHID Interaction & Window Resize**: Verified `/dev/input/event9` (`BridgeOSTouch` `DeviceType: TOUCH_SCREEN`, `mode - DIRECT`, `OrientationAware: true`), UHID `AC Back` / `AC Home` navigation, keyboard stage capture, tab-switch snapshot retention (zero black frame), and `960x720` window resize via `ResizeObserver`.
  - **Resource Consumption & Stop/Restart Cleanup**: Measured `PID 30639` at **`2.2–2.5%` Mac CPU** and **`96–101 MB` RSS** (`~100.3 MB`) during active streaming; `Stop Mirror` via AXPress left **`0` orphaned `scrcpy.Server` processes**, and `Restart` cleanly resumed embedded live video (`Src 47 FPS · Render 43 FPS · 1.4 Mbps`) with `0` macOS crash reports.
  - *Honest Scope Note*: Multi-minute continuous streaming stability was verified across live builds/restarts, whereas an uninterrupted single 10-minute wall-clock soak test was not kept running after verified screenshots (`NOT RUN` for full 10-min timer).

## 4. Real Hardware Benchmarks: Custom Pipeline vs `scrcpy 5.2` (Redmi 10 Prime + MacBook Air)

| Metric / Stage | Custom (`MediaProjection` + WebCodecs + Accessibility) | `scrcpy 5.2` USB (`Metal + VideoToolbox + UHID`) |
| --- | --- | --- |
| **Live Animated Benchmark (`720x1600`, Chrome 60fps test)** | `14:02` run (`MainActivity`): `CCodecBufferChannel n 7 / 3.3s` (~2 FPS static), `AccessibilityService` cancelled **62/62** rapid scroll gestures (`65ms` wheel vs `180ms` swipe) | `14:06–14:07` active animation: **`28–31 FPS`** (`30fps` cap, `1.9%` Mac CPU, `68.3 MB` RSS); **`37–41 FPS`** (`60fps` cap, `9.2%` Mac CPU, `90.6 MB` RSS, `VideoToolbox` `720x1600`, `145–153 MB/s` server push) |
| **Input Mechanism on MIUI 14 (`persist.security.adbinput=0`)** | Accessibility `dispatchGesture` (`INJECT_EVENTS` blocked for shell, blind drag until `up`, `62` scroll cancellations prior to `210ms` cooldown fix) | `/dev/uhid` (`crw-rw---- uhid:uhid`) kernel virtual mouse & keyboard works immediately without requiring MIUI `persist.security.adbinput=1` |
| **Architecture Decision** | Retained for cross-network WebRTC + fixed `isTcpNoDelay=true`, `KEY_MAX_B_FRAMES=0`, `210ms` scroll coalescing & `gestureInFlight` guard | **Promoted to Primary USB/LAN Engine** in `scrcpy_mgr.rs` & `MirrorPage.tsx` with auto `UHID`/`SDK` detection, short-edge scaling, live FPS/CPU/RAM telemetry, docked positioning, and BridgeOS nav buttons |
| **Updated APK Install Status** | Built `app-debug.apk` & `app-release.apk` (`11/11` JVM tests, `0` lint errors); ADB install hit MIUI `INSTALL_FAILED_USER_RESTRICTED` — awaiting user approval tap on phone | `scrcpy 5.2` USB backend requires zero APK reinstall and is ready to launch immediately from updated `BridgeOS.app` (`PID 27672`) |
