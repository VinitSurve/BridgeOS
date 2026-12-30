# BridgeOS Test Results

Recorded on **2026-12-27** using:
- **Mac**: Apple Silicon `arm64`, 16 GB RAM, macOS `27.2.1` (`26B131`), Rust `1.99.0`, Node `v24.21.0`, pnpm `12.9.1`, OpenJDK `17.0.21`, `scrcpy 5.2`.
- **Android**: Redmi 10 Prime (`22011119TI`, `selene`), Android `13` (SDK `33`), MIUI `V14.0.8.0.TKUINXM`, `arm64-v8a`, serial `124c3bf00603` & wireless ADB.
- **Cloudflare Production Worker**: `https://bridgeos-signaling.survevinit56.workers.dev` (Version `19044921-f5b2-4823-8834-79bc743c0733`, free-tier DO SQLite + WebSocket Hibernation, `RATE_LIMIT_MAX_PER_MIN=300`, `/health` confirmed `freeTierCompatible: true`, `turnConfigured: false`).

## 1. Automated, Cross-Platform & Secret Scan Suites (Post-Fix)

| Suite | Command | Result |
| --- | --- | --- |
| Shared Crypto | `pnpm --filter @bridgeos/crypto test` | **PASS** (4/4 tests) |
| Shared Protocol + Cross-Platform Vector Interop | `pnpm --filter @bridgeos/protocol test` | **PASS** (8/8 tests across `protocol.test.ts` & `cross_platform.test.ts`) |
| Cloudflare Worker Unit & DO Lifecycle Tests | `pnpm --filter @bridgeos/worker test` | **PASS** (5/5 tests including superseded socket cleanup & dead-socket relay tolerance) |
| Desktop UI, Auth-State, Aspect-Fit, H.264, Telemetry, Trackpad & SCTP Fragmentation | `pnpm --filter @bridgeos/desktop test` | **PASS** (17/17 tests including `__dc_frag__` split/reassembly below 56 KiB SCTP limit) |
| Rust Canonical JSON, Identity & `scrcpy_mgr` Unit Tests | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml scrcpy_mgr::tests && cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml cross_platform_tests` | **PASS** (7/7 unit tests PASS: `"BR"` header, 13-byte `MultiTouch` 2-finger HID report, portrait/landscape `map_touch_coords`, `mCurrentRotation` parsing, USB HID key/char & Unicode fallback mapping, session state gating, RFC 8785 vector; 1 `#[ignore]` hardware test; note `crypto_store::tests::generates_and_verifies_ecdsa_p256_identity` awaits interactive Keychain prompt on unsigned debug test binaries) |
| Real-Device Embedded `scrcpy-server`, 2-Finger MultiTouch & `ROTATION_90` Hardware Test | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml real_device_embedded_scrcpy_stream_and_uhid_control -- --ignored --nocapture` | **PASS** (1/1 passed in `4.18s`; verified `"BR"` H.264 frames, `resolution=Some("720x1600")`, `multitouch=true`, single-touch + parallel 2-finger `MultiTouch` pinch start/update/end, real-device `wm user-rotation lock 1` -> `rot_after_lock1=1`, and clean stop) |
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

## 6. Trackpad-Native Multi-Touch, Visual Touch Indicator & Gesture Verification (`BridgeOS.app` `PID 64497` + Redmi 10 Prime)

- **Input Architecture & Honest Capability Matrix**:
  - **Local USB / Wi-Fi (`scrcpy-server 5.2` UHID)**: `BridgeOSTouch` exposes a kernel 2-finger Multi-Touch Type B digitizer (`ABS_MT_SLOT` 0/1, `ABS_MT_TRACKING_ID`, `INPUT_PROP_DIRECT`, `Classes: TOUCH | TOUCH_MT`) directly to Android without root or `INJECT_EVENTS` / `persist.security.adbinput=1`. Supports tap, 420ms long press, drag, 2-finger trackpad scroll/swipe, top-edge pull-down, right-click Back, and 2-finger pinch-to-zoom (`Ctrl+Wheel` + macOS WKWebView `GestureEvent`).
  - **Mouse / UHID Wheel Mode**: Explicit UI toggle switching wheel events to `BridgeOSWheel` vertical HID wheel ticks while preserving pointer clicks & drags.
  - **Remote WebRTC Mode**: Uses Android `AccessibilityService` (`dispatchGesture`) for single-finger tap/drag/coalesced scroll (`~210ms`); 2-finger UHID pinch is unavailable over Accessibility (`NOT SUPPORTED` on WebRTC and explicitly gated to `scrcpyActive`).
- **Real-Device Gesture & Rendering Checks (`BridgeOS.app` + Redmi 10 Prime `124c3bf00603`)**:
  - **Visual Touch Indicator Alignment**: Verified mid-hold (`1100 ms`) screenshot showing translucent glowing amber ring centered accurately on mapped Android coordinates `(0.5015, 0.5008)` (`ABS_MT_POSITION_X=0x4031`, `ABS_MT_POSITION_Y=0x401b`) above hardware `<canvas>` (`zIndex: 40`, `isolation: isolate`), cleanly disappearing on `UP` (`0xffffffff`, 0 stuck contacts).
  - **App Tap Launch**: Tapping Chrome icon at `(873, 737)` inside `displayBox` launched `com.android.chrome/com.google.android.apps.chrome.Main` (`dumpsys window` `mCurrentFocus` confirmed).
  - **Two-Finger Vertical Trackpad Scroll & Momentum Suppression**: Continuous `CGEvent` pixel scroll (`-260px` with `8` momentum decay events) in Android Settings moved virtual touch smoothly from `0x3d87` to `0x1f7c` (`getevent -l`), scrolled list cleanly to `Connection & sharing ... Apps`, and filtered trailing macOS momentum ticks without launching a second ghost gesture.
  - **Two-Finger Horizontal Swipe**: Horizontal `wheel` (`-240px` then `+240px` with momentum tail) switched Launcher pages smoothly (`Page 1` -> `Page 2` at `Render 31 FPS` -> back to `Page 1` at `Render 49 FPS`), zero double-flips.
  - **Top-Edge Notification & Control Centre Pull-Down**: Top-edge trackpad pull-down (`y < 0.14`) triggered `computeScrollAnchor` at `y=0.015` (`ABS_MT_POSITION_Y 0x01ec -> 0x56a0`), opening MIUI `NotificationShade` / Control Centre (`mExpandedPanel=NotificationShade` verified; `Right-click` dismissed cleanly via `AC Back`).
  - **Two-Finger Pinch-to-Zoom (`BridgeOSTouch` Dual Slot)**: `Ctrl+Wheel` pinch captured simultaneous Linux `ABS_MT_SLOT 0` (`TRACKING_ID 2`, `0x3a78 -> 0x2f1d`) and `ABS_MT_SLOT 1` (`TRACKING_ID 3`, `0x4587 -> 0x50e2`) spreading cleanly and releasing both slots (`0xffffffff`, `BTN_TOUCH UP`).
  - **Mac Keyboard Input**: Verified Settings Search bar click + typing `"display"` recorded exact `KEY_D`, `KEY_I`, `KEY_S`, `KEY_P`, `KEY_L`, `KEY_A`, `KEY_Y` `DOWN/UP` pairs on `/dev/input/event8` (`BridgeOSKbd`) and rendered `"display"` + IME suggestions cleanly.
  - **Landscape (`ROTATION_90`) & `960x720` Resized Window**: With `wm user-rotation lock 1` (`cur=2400x1080`, `mCurrentRotation=ROTATION_90`), Chrome rendered upright inside resized `960x720` window at **`1600x720 @ 60 FPS` (`Src 55 FPS · Render 60 FPS · 3.2 Mbps`)**, and coordinate mapping transformed top-right status area accurately (`dumpsys window` verified `ROTATION_90` query parity).
  - **Performance & Footprint**: `bridgeos-desktop` (`PID 64497`) measured **`0.8%` Mac CPU / `98.8 MB` RSS**, Android `scrcpy.Server` (`PID 31733`) measured **`4.6%` CPU / `64.3 MB` RSS**, and Mac `CGEvent` click holds (`60–70 ms`) registered **`51.5–52.5 ms`** `DOWN -> UP` spans on `/dev/input/event9` with zero dropped releases.

## 4. Real Hardware Benchmarks: Custom Pipeline vs `scrcpy 5.2` (Redmi 10 Prime + MacBook Air)

| Metric / Stage | Custom (`MediaProjection` + WebCodecs + Accessibility) | `scrcpy 5.2` USB (`Metal + VideoToolbox + UHID`) |
| --- | --- | --- |
| **Live Animated Benchmark (`720x1600`, Chrome 60fps test)** | `14:02` run (`MainActivity`): `CCodecBufferChannel n 7 / 3.3s` (~2 FPS static), `AccessibilityService` cancelled **62/62** rapid scroll gestures (`65ms` wheel vs `180ms` swipe) | `14:06–14:07` active animation: **`28–31 FPS`** (`30fps` cap, `1.9%` Mac CPU, `68.3 MB` RSS); **`37–41 FPS`** (`60fps` cap, `9.2%` Mac CPU, `90.6 MB` RSS, `VideoToolbox` `720x1600`, `145–153 MB/s` server push) |
| **Input Mechanism on MIUI 14 (`persist.security.adbinput=0`)** | Accessibility `dispatchGesture` (`INJECT_EVENTS` blocked for shell, blind drag until `up`, `62` scroll cancellations prior to `210ms` cooldown fix) | `/dev/uhid` (`crw-rw---- uhid:uhid`) kernel virtual mouse & keyboard works immediately without requiring MIUI `persist.security.adbinput=1` |
| **Architecture Decision** | Retained for cross-network WebRTC + fixed `isTcpNoDelay=true`, `KEY_MAX_B_FRAMES=0`, `210ms` scroll coalescing & `gestureInFlight` guard | **Promoted to Primary USB/LAN Engine** in `scrcpy_mgr.rs` & `MirrorPage.tsx` with auto `UHID`/`SDK` detection, short-edge scaling, live FPS/CPU/RAM telemetry, docked positioning, and BridgeOS nav buttons |
| **Updated APK Install Status** | Built `app-debug.apk` & `app-release.apk` (`11/11` JVM tests, `0` lint errors); ADB install hit MIUI `INSTALL_FAILED_USER_RESTRICTED` — awaiting user approval tap on phone | `scrcpy 5.2` USB backend requires zero APK reinstall and is ready to launch immediately from updated `BridgeOS.app` (`PID 27672`) |

## 7. Cross-Network WebRTC (Mac Wi-Fi ↔ Redmi Airtel 4G LTE) & Calling Verification

- **Real Cross-Network Topology Verified**:
  - **Mac**: `TP-LINK_A770` Home Wi-Fi (`en0` `192.168.0.100`, IPv4 behind router NAT).
  - **Redmi 10 Prime**: Airtel 4G LTE (`ccmni1` CGNAT `100.70.64.36` + IPv6 `2401:4900:...`, `wlan0 DOWN`).
  - **Cloudflare Signaling**: `https://bridgeos-signaling.survevinit56.workers.dev` (`Version 19044921-f5b2-4823-8834-79bc743c0733`, `RATE_LIMIT_MAX_PER_MIN=300`, `freeTierCompatible: true`).
- **Observed Cross-Network Results**:
  - **Auto-Discovery & Mutual Auth (`webrtc_direct`)**: Confirmed `Online on Cloudflare` presence detection, direct STUN P2P (`ICE: connected · DC: open · Candidate: srflx (udp) · TURN: Free STUN only`), and mutual ECDSA authentication (`BridgeOS Auth · webrtc_direct`, live `Battery 96–100% ⚡`, `Storage 94% used`, `CELLULAR`, `179–1052 ms RTT`).
  - **Auto-Sync on Connect**: Fixed `handleInboundRawMessage` stale `sendMessage` closure (`sendMessageRef.current`), verifying automatic population over `webrtc_direct` of **`Contacts (250)`**, **`Recent Calls (80)`**, SMS **`Conversations`**, **`Files`** (`/` and `/Download`), and **`Gallery`** (`All (60–94)` thumbnails + `Load Full Preview`).
  - **WebRTC File Download + SHA-256 Integrity**: Downloaded `/Download/GooglePay_QR.png` (`132.7 KB`, `32 KiB` chunks) over Airtel LTE `webrtc_direct` to `/Users/vinit/Downloads/BridgeOS/GooglePay_QR.png` — **`completed 100%`**, exact SHA-256 match `ad5274f54e1a6151f965ed9704175abd7975b93cf07793179be3a8631ddf515a`.
  - **Larger `3.25 MB` Gallery `content://` Download (`IMG_20261227_193150.jpg`)**: Fixed `content://` sanitization bug (`handleDownloadFile`) and sequential disk-write/checksum chaining (`fileInboundChainRef`); reached `2,228,224` bytes (`65%`) at ~`35–45 KB/s` before hitting the `12s` SCTP drain guard. Raised `DC_HIGH_WATER_BYTES` to `512 KiB` and `waitForSctpDrain` to `30s`, rebuilt, and left full `3.25 MB` post-increase completion **NOT RE-VERIFIED** due to modal macOS microphone permission dialog during the final run.
  - **Live Network Switching (`CELLULAR -> WIFI -> CELLULAR`)**: Fixed `BridgeServerService.connectRemoteSignaling` (`preserveActivePeer = true`) and `scheduleSignalingReconnect`; verified seamless handoff from `CELLULAR` → `WIFI` (`392 ms RTT`) → `CELLULAR` (`2401 ms RTT` / `179 ms RTT`) with `ICE: connected · DC: open` preserved.
  - **Symmetric NAT / Carrier CGNAT Boundary**: When Airtel CGNAT rotated port mappings or blocked direct STUN hole-punching (`21:54`, `22:04`), BridgeOS detected `ICE: failed` and reported honestly: *"Direct WebRTC P2P failed (Symmetric NAT or UDP-blocked Wi-Fi). Configure a self-hosted coturn or custom TURN relay in Settings."* Self-hosted `coturn` relay (`webrtc_turn`) UI/backend wiring is tested in unit tests (`NOT TESTED` against a remote TURN server).
  - **Socket Collision Root Cause Resolved**: Fixed ping-pong disconnect (`4000 "superseded"` -> `rate_limited`) between `RemotePresenceMonitor` and `RemoteWebRtcController` via `remoteConnecting` guard and `ev.code !== 4000` check.
- **Calling & Notifications Hardware Checks**:
  - **Telecom Companion Fallback**: Confirmed `com.google.android.dialer` holds `ROLE_DIALER` on Redmi 10 Prime while BridgeOS receives all `250` contacts, `80` recent call logs with caller ID, and executes `VOIP_START executed via telecom_fallback` (`calls.action_res`).
  - **BridgeOS P2P VoIP Audio (WebRTC)**: Verified Android `WebRtcAudioRecordExternal` (`VOICE_COMMUNICATION @ 48 kHz`, `enableBuiltInAEC(true)`, `enableBuiltInNS(true)`, `verifyAudioConfig: PASS`) and macOS TCC `NSMicrophoneUsageDescription` permission prompt (`Info.plist` merged into `BridgeOS.app/Contents/Info.plist`). End-to-end two-way VoIP audio after user clicks **Allow** and live incoming carrier SIM ring/answer/end remain **NOT RUN** unattended.
  - **MIUI NotificationListener Restriction**: Confirmed `dev.bridgeos.app/...BridgeNotificationListener` is enabled in system settings, but `AutoStartManagerService: MIUILOG- Reject service` prevented live binding on Redmi MIUI 14 until MIUI Autostart is enabled by the user (`NOT RUN` post-Autostart).

## 8. Apple-Style macOS & Android UI/UX Transformation Verification

- **Shared Design System & Readability**:
  - **macOS (`tokens.css`, `app.css`, `AppleUI.tsx`)**: Minimum ordinary body text raised to `13px`, primary body `15.5px`, page titles `27px`, section headings `19px`, stat values `26–28px`, button/input height `38px+` (`44px` primary), `prefers-reduced-motion` support, keyboard `:focus-visible` outlines, light/dark/system themes, and responsive `@media (max-width: 1060px)` / `(max-width: 880px)` grids (`minWidth: 840`).
  - **Android (`BridgeTheme.kt`, `BridgeComponents.kt`, `MainActivity.kt`)**: Scalable `sp` typography (`30.sp` header, `20.sp` section headings, `17.sp` row titles, `14.5–16.sp` body, `48.dp+` pill buttons), `enableEdgeToEdge()`, system bar insets, and haptic feedback.
- **Live Hardware Verification (`BridgeOS.app` `13.65 MiB` / `BridgeOS_1.0.0_aarch64.dmg` `4.03 MiB`, `PID 55887` + Redmi 10 Prime `124c3bf00603`)**:
  - Verified all 20 fresh screenshots across macOS Dark & Light appearances and all 3 Android tabs: `Home` (dark & light), QR Sheet modal, live embedded `Screen Mirror` (`720x1600`, capsule dock + `Trackpad Touch Active`), `Clipboard`, `Notifications`, `Phone`, `Calls`, `Messages` (Devanagari Hindi SMS bubbles), `Files` (sortable List + Icons), `Gallery` (Grid + Quick Look), all 4 `Settings` panels (`General`, `Network & Relay`, `Paired Devices`, `Security & Audit`), and Android `Connect`, `Integrations` (`Enabled`/`Required`/`MIUI Restricted`/`Optional` pills), & `Devices`.
  - Verified `scripts/macos-smoke.sh` passed across Terminal, LaunchServices (`open -n`), and Finder AppleEvent startup with 0 crashes; Android `./gradlew testDebugUnitTest lintDebug assembleDebug` passed cleanly with 0 lint errors.

## 9. Remote Cloud Card UI Fix & Bluetooth HFP Real-Device Investigation (2026-12-28)

- **Remote Cloud Card Layout Verification (`7cc5c2941e9fb0063e47e00ffd89ef912c106de8`)**:
  - Updated `HomePage.tsx`, `app.css`, `Info.plist` (`NSBluetoothAlwaysUsageDescription`), and `tests/desktop.test.ts`.
  - Rebuilt signed `BridgeOS.app` (`13.65 MiB`) & `BridgeOS_1.0.0_aarch64.dmg` (`4.03 MiB`), passed `./scripts/macos-smoke.sh` across Terminal (`PID 86111`), LaunchServices `open -n` (`PID 87021`), and Finder AppleEvent (`PID 88224`) with 0 crashes.
  - Visually verified live `BridgeOS.app` Home screen at both standard (`1220x820`) and narrow (`880x760`) widths: `USB Cable`, `Local Wi-Fi`, and `Remote Cloud` render inside `.connection-grid` with cleanly separated `.connection-device-box` (`Xiaomi 22011119TI` + `Waiting on Phone`) above dedicated full-width **Connect Remote** button — zero overlap or clipping.
  - Latest `pnpm --filter @bridgeos/desktop typecheck && pnpm --filter @bridgeos/desktop test && pnpm --filter @bridgeos/desktop build`: **18 / 18 tests passed** (`tests/desktop.test.ts`) and Vite bundle succeeded.
- **Bluetooth Classic HFP Investigation (`MacBook Air M5 macOS 27.2.1` + Bluetooth-paired `Redmi 10 Prime 2022`)**:
  - `system_profiler SPBluetoothDataType`: `Apple N1` (`80:47:15:C6:71:67`), `Supported services: 0x1390039 < HFP AVRCP A2DP HID LEA AACP GATT SerialPort SCO >`. Paired ACL link confirmed (`Redmi 10 Prime 2022`, `ac-1e-9e-87-9e-ef`).
  - Redmi SDP records (`performSDPQuery`): `Handsfree Gateway` (`0x111F`, RFCOMM ch `1`), `Headset Gateway` (`0x1112`, RFCOMM ch `2`), `OBEX Phonebook Access Server` (`0x112F`, RFCOMM ch `19`).
  - Redmi UI (`Paired Bluetooth device → Vinit's MacBook Air (2)`): shows **only `Contact sharing`** (no `Phone calls` HFP toggle).
  - `hfp_sdp_hf_test` / `hfp_sdp_only_test` (`IOBluetoothSDPServiceRecord.publishedServiceRecordWithDictionary` with `0x111E`): `bluetoothd` logged `There is already a service handling <private> with handle 4F49111F` and returned Apple's existing HFP-AG (`0x111F`, RFCOMM ch `8`) record instead of creating an `0x111E` HF record.
  - `hfp_connect_test` (`IOBluetoothHandsFreeDevice` after 1.5 s `NSRunLoop` coordinator warmup) & `hfp_rfcomm_diag`: encryption succeeded (`Stack.SECMGR: Security level 2: state ENCRYPTED, Enforcement complete with OI_OK`), then Redmi rejected RFCOMM ch `1` (`Server.RFCOMMChannel: rfcommConnected for link: 0x2, frameSize: 0x0, result: 0x391` / `913`, `handsFree:connected:` never succeeded: `connected=0 isConnected=0 isSCO=0`). Control test over the identical ACL link connecting to RFCOMM ch `19` (`PBAP`) succeeded in 313 ms (`openComplete ch=19 status=0x0 isOpen=1`).
  - Detailed findings documented in `docs/calling-limitations.md`.

## 10. Full-Account Contact Synchronization (558 / 558) (2026-12-30)

- **Root Cause**:
  1. `ContactsSmsProvider.queryContacts(limit = 250)` previously capped queries at 250 rows and queried only `CommonDataKinds.Phone`, dropping contacts without phone numbers and truncating at 250.
  2. After Android switched to 80-contact batch streaming (`7` batches = `80, 80, 80, 80, 80, 80, 78` = `558`), `/Applications/BridgeOS.app` was still running an older build that replaced `contacts` on each `contacts.list_res`, leaving only the final 78-contact batch.
  3. Additionally, `App.tsx` had a race condition where out-of-order async verification of `batchIndex === 1` before `batchIndex === 0` could reset the accumulator.
- **Automated Tests**:
  - `pnpm --filter @bridgeos/desktop typecheck` — **Passed**
  - `pnpm --filter @bridgeos/desktop test` — **19 / 19 passed** (includes `mergeContactBatch` test verifying 558 contacts across 7 out-of-order & duplicate batches, contacts without phone numbers, multiple phone numbers, emails, Google + Airtel sources, and `READ_CONTACTS` error handling)
  - `cargo test` (`apps/desktop/src-tauri`) — **8 passed, 0 failed, 1 ignored** (`real_device_embedded_scrcpy_stream_and_uhid_control`)
  - `./gradlew testDebugUnitTest` (`apps/android`) — **Passed**
- **Real-Device Verification (`/Applications/BridgeOS.app` PID `29514` ↔ Redmi 10 Prime `22011119TI`)**:
  - Built and installed `/Applications/BridgeOS.app` (`14.00 MiB`).
  - Android logcat (`BridgeOSService`): `[CONTACTS] totalContacts=558 rawContacts=1014 batches=7`.
  - Live Phone Page screenshot (`phase_l_phone_558.png`): displays `558 synced contacts`, `Contacts (558)`, and source filter `All (558)`, `Google (survevinit5006@gmail.com) (411)`, `USIM (147)` — exact 1:1 match with Android's 558 contacts (`411 + 147 = 558`).
