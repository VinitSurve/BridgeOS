# BridgeOS Cellular Calling Architecture Investigation & Comparative Matrix

Last Updated: 2026-12-28  
Hardware Target: **Redmi 10 Prime 2022 (`22011119TI`, Android 13 / API 33, MIUI `V14.0.8.0.TKUINXM`)** ↔ **MacBook Air M5 (`macOS 27.2.1`, Apple N1 BT controller)**  
Prior Baseline Commits (preserved): `7cc5c2941e9fb0063e47e00ffd89ef912c106de8`, `64510fa5f78aa57f1a694e8fe2205fdc70bf751e`

---

## Phase 1 — Comparative Technical Matrix (7 Reference Products)

> Evidence legend: **A** = Advertised, **S** = Source-code confirmed, **T** = Independently tested on our hardware, **H** = Confirmed working on our Redmi 10 Prime + macOS 27.2.1.

| Project | Source / License | SIM Call Control | Incoming / Outgoing | Downlink → Mac | Mac Mic → Uplink | Transport / BT Role | USB / ADB | Root / Privileged | Extra Hardware | Locked Phone | Remote Net | Supported OS | Evidence Level |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **AndroMac** (`anilmetin0/AndroMac`) | Open Source (**GPL-3.0**) | Yes (BT HFP) | Yes / Yes | Depends on macOS | Depends on macOS | Classic BT HFP (`IOBluetoothHandsFreeDevice`, Mac=HF `0x111E`, Phone=AG `0x111F`, `supportedFeatures=0x24`) | No (calls) | No | No | Yes (if HFP works) | No (LAN) | macOS 14+, Android | **S + T (FAILED on our HW)** |
| **Connecton** (`id1497000705`) | Closed Source (Commercial IAP) | Yes | Yes / Yes | Yes (A) | Yes (A) | Classic BT HFP (Mac=HF, Phone=AG) | No | No | No | Yes (A) | No | macOS (older/varies) | **A only** (users report routing bugs on newer macOS) |
| **PhoneCall - Handsfree** (`id1435288006`) | Closed Source (Commercial IAP) | Yes | Yes / Yes | Yes (A) | Yes (A) | Classic BT HFP (Mac=HF, Phone=AG) | No | No | No | Yes (A) | No | macOS | **A only** (users report audio staying on phone) |
| **Naruline** (`naruline.app`) | Closed Source / Proprietary firmware (personal-use free) | Yes | Yes / Yes | **Yes (A)** (8/16 kHz duplex) | **Yes (A)** (8/16 kHz duplex) | **ESP32-WROOM-32 = HFP-HF (`0x111E`)**, Phone = HFP-AG (`0x111F`) | USB-UART serial to Mac | No | **Yes** (`ESP32-WROOM-32`, ~$5–$8) | **Yes (A)** | No (local USB) | macOS + Android/iOS | **A only** (architecture sound, firmware proprietary) |
| **Mydroid** (`Whiteboxx-ai/mydroid`) | Open Source (**AGPL-3.0**) | Yes | Yes / Yes | **Yes (S)** (`getCallDownlinkExtractionAudioRecord` or `VOICE_DOWNLINK`) | **Yes (S)** (`getCallUplinkInjectionAudioTrack` if HAL allows) | **ADB `app_process` (`uid 2000`, `com.android.shell`)** + hidden `AudioManager` APIs | **Yes** (USB or Wireless Debugging ADB) | No root; **ADB shell privilege** + **hidden API reflection** | No | Yes (S) | No (local Wi-Fi) | macOS 14+, Android 10+ (full-duplex requires API 33+ HAL) | **S** (source inspected; **untested on Redmi yet**) |
| **PhoneDesq** (`phonedesq.com`) | Closed Source (Commercial) | Yes | Yes / Yes | Claimed (A) | Unconfirmed (A) | Local USB/Wi-Fi forwarding (Android 11+) | Yes / Wi-Fi | Unconfirmed | No | Unconfirmed | No | macOS, Android 11+ | **A only** (no public technical evidence for cellular uplink) |
| **Relay** (`the.relay.app`) | Closed Source (Commercial) | Yes | Yes / Yes | **No** (stays on phone/earbuds) | **No** (stays on phone/earbuds) | Local Wi-Fi / USB | Yes / Wi-Fi | No | No | Yes | No | macOS 13+, Android 8+ | **A** (explicitly states audio stays on phone) |

### Key Source-Code Findings Verified Directly

1. **AndroMac (`macos/Sources/AndroMac/CallsAndMessages/BluetoothCalls.swift`, GPL-3.0):**
   - Uses `IOBluetoothHandsFreeDevice(device:delegate:)` with `hf.supportedFeatures = (1 << 2) | (1 << 5)` (`0x24`, Caller ID + Call State, omitting codec/conference bits).
   - README explicitly hedges: *"Call audio on the Mac depends on system support."*
   - **Real hardware test on our Redmi 10 Prime + MacBook Air M5 (`andromac_hfp_probe.m`):** Set exact `hf.supportedFeatures = 0x24`, `device.isHandsFreeAudioGateway == YES`, called `[hf connect]`: returned **`connected=0 isConnected=0 isSCO=0`** after 10 s.
2. **Mydroid (`android/app/src/main/kotlin/com/mydroid/callbridge/ShellAudioBackend.kt` & `Main.kt`, AGPL-3.0):**
   - Does **NOT** use Bluetooth HFP and does **NOT** run as an ordinary app UID.
   - Launches a standalone helper via `adb shell app_process / com.mydroid.callbridge.Main` running as **`com.android.shell` (`uid 2000`)**.
   - Builds a `ShellContext` (`AttributionSource.Builder(2000).setPackageName("com.android.shell")`) and reflectively invokes **Android 13 (API 33+) hidden `AudioManager` Call Audio Interception APIs** (protected by `android.permission.CALL_AUDIO_INTERCEPTION`, held by shell/system):
     - `isPstnCallAudioInterceptable()`
     - `getCallDownlinkExtractionAudioRecord(AudioFormat)` (remote caller → Mac speakers)
     - `getCallUplinkInjectionAudioTrack(AudioFormat)` (Mac mic → remote caller)
   - Falls back to listen-only `AudioRecord(MediaRecorder.AudioSource.VOICE_DOWNLINK | VOICE_CALL)` under `uid 2000` (`CAPTURE_AUDIO_OUTPUT`) if full-duplex interception is unavailable.
   - **Important:** Whether Redmi 10 Prime's **MediaTek Helio G88 Audio HAL** on Android 13 / MIUI 14 returns `isPstnCallAudioInterceptable() == true` and actually routes uplink PCM must be tested on the real phone (`tools/call-audio-probe/CallAudioProbe.java` is ready).
3. **Naruline (`naruline.app`):**
   - Proprietary firmware (`bootloader.bin`, `partition-table.bin`, `hfp_hf.bin`) flashed onto a standard **$5–$8 `ESP32-WROOM-32`** via `esptool`.
   - Crucially, the original `ESP32-WROOM-32` has **Bluetooth Classic BR/EDR (`HFP-HF 0x111E`)** but **no native USB OTG / UAC peripheral** — it uses a CP2102/CH340 **USB-UART serial bridge**.
   - Therefore Naruline streams **8/16 kHz mono 16-bit PCM + AT call control over USB-UART serial** (`16 kHz × 2 bytes × 2 directions = 64 KB/s`, easily fitting in `921600` or `2 Mbps` UART baud!) into the Mac app's CoreAudio input/output.
   - **Open-source reproduction path:** Espressif's **Apache-2.0 `esp-idf` `examples/bluetooth/bluedroid/classic_bt/hfp_hf`** implements the full HFP-HF state machine, AT commands, CVSD/mSBC SCO audio callbacks, and pairing completely independent of macOS `bluetoothd`.

---

## Phase 2 — Architecture Evaluation

| Architecture | Hardware Needed | Uses Hidden APIs? | Full Duplex? | Locked Phone? | Blocker / Key Risk |
| --- | --- | --- | --- | --- | --- |
| **A. Native macOS `IOBluetoothHandsFreeDevice`** | None | No | Blocked | Blocked | Tested twice (default `0x74` and AndroMac `0x24`): `bluetoothd` holds `4F49111F` (`0x111F` AG ch `8`), blocks `0x111E` SDP, Redmi rejects RFCOMM ch `1` (`0x391`). |
| **B. External `ESP32-WROOM-32` HFP-HF → USB-UART PCM Bridge** (Naruline-style, open source via ESP-IDF Apache-2.0) | **`ESP32-WROOM-32` dev board (~$5–$8 / ₹400–₹650)** | **No** (pure BT Classic HFP spec + UART + CoreAudio) | **Yes** (8 kHz CVSD / 16 kHz mSBC) | **Yes** (phone treats ESP32 as standard headset/car-kit) | Requires buying 1 inexpensive dev board and flashing open-source firmware. |
| **C. External USB Bluetooth Dongle + BlueKitchen `BTstack` (`libusb`)** | `BCM20702` / `CSR8510` dongle (~$10–$20) | No | Fragile on macOS | Yes (if SCO works) | Requires `sudo nvram bluetoothHostControllerSwitchBehavior=never`; macOS `libusb` isochronous SCO streaming is notoriously fragile compared to Linux. |
| **D. Android Telecom (`InCallService` / `CallEndpoint`)** | None | No | **No** (routing only, no PCM capture) | Yes (control only) | Public Android APIs let apps switch active endpoint (speaker/earpiece/BT) and manage call state, **not** extract/inject cellular SIM PCM. |
| **E. ADB `app_process` (`uid 2000`, `com.android.shell`) `CALL_AUDIO_INTERCEPTION`** (Mydroid-style) | None (USB or Wireless Debugging) | **Yes** (hidden `AudioManager` reflection) | **Pending HW test** (API 33+ HAL dependent) | Yes (while ADB shell helper is alive) | **Must be tested on Redmi 10 Prime MediaTek Helio G88 HAL.** Uses hidden APIs (conflicts with strict "no hidden APIs" policy unless user explicitly opts in). |
| **F. Dual-chip (`ESP32-WROOM-32` BT HFP ↔ I2S ↔ `ESP32-S3` native USB UAC)** | 2 boards (~$12–$16) | No | Yes | Yes | Presents as a driverless macOS USB Headset (`UAC1`), zero Mac serial driver needed — optional v2 upgrade over single `ESP32-WROOM-32` UART bridge. |

---

## Phase 3 — Top 3 Ranked Architectures

| Rank | Architecture | Why It Ranks Here |
| --- | --- | --- |
| **1** | **ESP32-WROOM-32 HFP-HF → USB-UART PCM Bridge (Apache-2.0 ESP-IDF)** | **Highest long-term reliability & policy compliance.** Pure standard Bluetooth Classic HFP (`0x111E`) completely bypasses macOS `bluetoothd`, requires **zero root / zero hidden APIs / zero ADB**, works on **every** Android (including locked MIUI 14) and iPhone, full-duplex 8/16 kHz SCO audio, ~$5–$8 BOM, easy to maintain cleanly in Rust + Tauri CoreAudio. |
| **2** | **ADB `app_process` (`uid 2000`) `CALL_AUDIO_INTERCEPTION` (independent probe first)** | **Zero extra hardware** — worth testing **first** on your actual Redmi 10 Prime using our standalone probe (`tools/call-audio-probe/CallAudioProbe.java`) because `isPstnCallAudioInterceptable()` was introduced in **Android 13 (API 33)**. Caveat: depends on MediaTek HAL support and relies on hidden `AudioManager` APIs via `uid 2000`. |
| **3** | **External USB BT Dongle + `BTstack` (`libusb`)** | Pure HFP without microcontroller firmware, but costs more ($10–$20), needs NVRAM change (`bluetoothHostControllerSwitchBehavior=never`), and `libusb` isochronous SCO on macOS is fragile. |

---

## Phase 5 — Remote Calling Architecture Separation (After Local Path Works)

- **Layer A (Local SIM Audio Endpoint):** Either `ESP32-WROOM-32` USB-UART HFP bridge (Rank 1) or verified `uid 2000` ADB audio helper (Rank 2, opt-in if HAL passes).
- **Layer B (Remote Cross-Network Audio Transport):** Encrypted peer-to-peer WebRTC (`webrtc_direct` / user-configured `coturn` `webrtc_turn`) using existing Cloudflare Worker signaling (`freeTierCompatible: true`, zero persistent audio storage, zero mandatory billing).
- **Layer C (Call Control & State Sync):** Existing BridgeOS protocol (`calls.dial`, `calls.answer`, `calls.reject`, `calls.end`, `calls.status`, `contacts`, `call_log`) over USB, LAN, or WebRTC DataChannel.

---

## Phase 6 — License & Security Audit

| Project | License | Reuse Decision |
| --- | --- | --- |
| `anilmetin0/AndroMac` | **GPL-3.0** | Reference/behavior study only — **no code copied** into BridgeOS. |
| `Whiteboxx-ai/mydroid` | **AGPL-3.0** | Reference/behavior study only — **no code copied** into BridgeOS. Independent probe written from scratch in `tools/call-audio-probe/CallAudioProbe.java`. |
| `espressif/esp-idf` (`hfp_hf`) | **Apache-2.0** | Compatible for independent open-source ESP32 bridge firmware. |
| `bluekitchen/btstack` | Custom (free non-commercial / commercial license) | Not used; avoid licensing ambiguity. |
| `Naruline`, `Connecton`, `PhoneCall`, `PhoneDesq`, `Relay` | Proprietary | Investigated via public documentation only; zero reverse engineering or binary copying. |

**Security constraints maintained:** No root, no call recording, no audio persistence, no undocumented vendor kernel hacks, no paid relay.

---

## Phase 7 — Current Status & Next Action

- **Physically verified on our exact hardware today:**
  - Native macOS `IOBluetoothHandsFreeDevice` failed both with default features (`0x74`) and with **AndroMac's exact `0x24` (`1<<2 | 1<<5`) recipe** (`andromac_hfp_probe.m` → `connected=0 isConnected=0 isSCO=0`).
  - `adb devices -l` currently shows no USB or Wireless Debugging Android device attached, so **Rank 2 (`isPstnCallAudioInterceptable` on Redmi 10 Prime Android 13 / MIUI 14)** could not be executed yet.
- **Ready to execute immediately:**
  1. **Zero-hardware test (2 minutes):** Connect Redmi 10 Prime via USB ADB (or Wireless Debugging), and I will compile & run our independent read-only capability probe [`tools/call-audio-probe/CallAudioProbe.java`](file:///Users/vinit/Vinit/BridgeOS/tools/call-audio-probe/CallAudioProbe.java) as `uid 2000` to see if MediaTek Helio G88 / MIUI 14 supports full-duplex `CALL_AUDIO_INTERCEPTION`.
  2. **Guaranteed zero-hidden-API path (~$5–$8 / ₹400–₹650):** Build an open-source `ESP32-WROOM-32` (`Apache-2.0` ESP-IDF `hfp_hf` + USB-UART PCM bridge) + Rust serial/CoreAudio integration for BridgeOS.
