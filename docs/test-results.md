# BridgeOS Test Results

Recorded on **2026-12-26** using:
- **Mac**: Apple Silicon `arm64`, 16 GB RAM, macOS `27.2.1` (`26B131`), Rust `1.99.0`, Node `v24.21.0`, pnpm `12.9.1`, OpenJDK `17.0.21`, `scrcpy 5.2`.
- **Android**: Redmi 10 Prime (`22011119TI`, `selene`), Android `13` (SDK `33`), MIUI `V14.0.8.0.TKUINXM`, `arm64-v8a`, serial `124c3bf00603`.
- **Cloudflare Production Worker**: `https://bridgeos-signaling.survevinit56.workers.dev` (Version `6fc3aa0a-d0e2-4df3-be76-f691f6b6822e`).

## 1. Automated Unit, Integration & Security Suites

| Suite | Command | Result |
| --- | --- | --- |
| Shared Crypto & Protocol | `pnpm -r --filter './packages/*' test` | **PASS** (4 + 4 = 8 tests) |
| Cloudflare Worker Unit/DO Tests | `pnpm --filter @bridgeos/worker test` | **PASS** (4 tests, including `peer_online` / `otherPeers`) |
| Production Cloudflare Worker Live WS E2E | `node scripts/smoke-test.mjs --url https://bridgeos-signaling.survevinit56.workers.dev` | **PASS** (`LIVE_WORKER_WS_E2E_PASSED`: live production HTTPS `/health`, `/rooms/:id/room-status`, WSS register, `peer_online`, signed `rtc.offer` relay, `replayed_nonce` block) |
| Desktop UI (`@bridgeos/desktop`) | `pnpm --filter @bridgeos/desktop build && pnpm --filter @bridgeos/desktop test` | **PASS** (Vite production build + 3 Vitest tests including 32-char room ID parity) |
| Desktop Rust (`bridgeos-desktop`) | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` | **PASS** (1/1 unit test) |
| Android Unit Tests & Lint | `cd apps/android && ./gradlew testDebugUnitTest lintDebug` | **PASS** (5/5 JVM tests including room ID parity; 0 lint errors) |
| Secret Scanning | `gitleaks detect --source .` | **PASS** (0 leaks found) |

## 2. Hardware & Platform Probes

| Check | Command / Method | Result |
| --- | --- | --- |
| `scrcpy 5.2` USB Video + Audio on Redmi 10 Prime | `scrcpy --serial 124c3bf00603 --no-window ...` | **PASS** — Pushed `scrcpy-server` at 107.2 MB/s; captured H.264 video & audio streams from Android 13. |
| macOS `IOBluetooth` Public HFP-HF API Check | `ls /Library/Developer/CommandLineTools/SDKs/MacOSX27.2.sdk/System/Library/Frameworks/IOBluetooth.framework/Headers/` + `swiftc` probe | **VERIFIED LIMITATION** — Public SDK headers expose no `IOBluetoothHandsFree*` APIs; CoreAudio/`bluetoothd` reserves HFP-HF SCO transport. |
| Redmi 10 Prime Bluetooth Profile State | `adb -s 124c3bf00603 shell dumpsys bluetooth_manager` | **VERIFIED** — `Enabled Profile Services: A2dpService, HeadsetService`, `HEADSET_CLIENT=-1`. |
| MIUI USB Install Settings Inspection | `adb -s 124c3bf00603 shell "getprop ..."` | **VERIFIED** — `persist.security.adbinstall=1`, `miui.usb.dialog=1` (on-screen Xiaomi Security confirmation prompt), `persist.security.adbinput=0` (USB debugging Security settings disabled). |
| On-Device APK Install & Full Integration Suite | `./scripts/real-device-suite.sh` | **NOT RUN (Awaiting User MIUI Prompt Approval)** — Do not re-run without user authorization. |
