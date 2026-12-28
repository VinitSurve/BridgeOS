# BridgeOS Calling & Cellular Audio Feasibility Report

Last Updated: 2026-12-28 (Verified on MacBook Air M5 `macOS 27.2.1` + Redmi 10 Prime `Android 13 / MIUI V14.0.8.0.TKUINXM`)

## Executive Answers (Real Hardware Investigation)

1. **Can macOS `27.2.1` act as a third-party Bluetooth HFP Hands-Free Unit (`0x111E`)?**
   - **No (Blocked by `bluetoothd` role enforcement despite public SDK headers).**
   - *Correction to prior note:* `MacOSX.sdk` **does** still ship public `<IOBluetooth/objc/IOBluetoothHandsFree.h>`, `<IOBluetooth/objc/IOBluetoothHandsFreeDevice.h>`, and `<IOBluetooth/objc/IOBluetoothHandsFreeAudioGateway.h>` (`API_AVAILABLE(macos(10.7))`), and the Mac's `Apple N1` controller (`80:47:15:C6:71:67`) reports `Supported services: 0x1390039 < HFP AVRCP A2DP HID LEA AACP GATT SerialPort SCO >`.
   - However, when tested at runtime on `macOS 27.2.1`, Apple's `bluetoothd` daemon already claims the HFP SDP slot as an **Audio Gateway (`0x111F`, handle `4F49111F`, RFCOMM channel `8`)** and **blocks** registering a third-party **Hands-Free Unit (`0x111E`)** SDP record (`[IOBluetoothSDPServiceRecord publishedServiceRecordWithDictionary:]` with `0x111E` returns `There is already a service handling <private> with handle 4F49111F` instead of creating `0x111E`).
2. **Does Redmi 10 Prime accept the Mac as an HFP endpoint?**
   - **No.** After Bluetooth pairing between `Redmi 10 Prime 2022` (`ac-1e-9e-87-9e-ef`) and `Vinit's MacBook Air (2)`:
     - On Android (`Paired Bluetooth device → USE FOR`), MIUI/Android 13 shows **only `Contact sharing`** (`PBAP`) and **no `Phone calls` (HFP)** toggle.
     - Redmi advertises `Handsfree Gateway` (`0x111F`) on RFCOMM channel `1` and `Headset Gateway` (`0x1112`) on RFCOMM channel `2`.
     - When `IOBluetoothHandsFreeDevice` (`[hf connect]`, after `NSRunLoop` coordinator warmup) or direct `IOBluetoothDevice.openRFCOMMChannelAsync` opens RFCOMM channel `1`, `Stack.SECMGR` completes link-key encryption (`Security level 2: state ENCRYPTED, Enforcement complete with OI_OK`), and **Redmi immediately rejects RFCOMM channel `1`** (`bluetoothd`: `rfcommConnected for link: 0x2, frameSize: 0x0, result: 0x391` / `RFCOMM Channel connect failure 913`), leaving `handsFree:connected:` unfired (`isConnected=0`, `isSCO=0`).
     - Control test over the exact same paired link: opening RFCOMM channel `19` (`OBEX Phonebook Access Server`) on the same Redmi 10 Prime succeeded in 313 ms (`openComplete ch=19 status=0x0 isOpen=1`).
3. **Does two-way real cellular SIM call audio work?**
   - **No.** Because neither HFP Service Level Connection (RFCOMM SLC on ch `1`) nor SCO/eSCO establishment (`connectSCO`) can complete under macOS `27.2.1` + Android `13` via public APIs, two-way SIM call audio is **not possible** via native Bluetooth HFP.
4. **Can the phone remain locked during Bluetooth HFP calls?**
   - Not achievable via third-party BridgeOS HFP integration because HFP SLC/SCO itself fails to connect on `macOS 27.2.1` / Redmi 10 Prime.
5. **Is Bluetooth HFP compatible with remote cross-network operation?**
   - **No.** Bluetooth Classic HFP/SCO is strictly a local short-range radio transport (~10 m) between the paired phone (AG) and Mac (HF). BridgeOS therefore separates calling into three distinct layers:
     - **A. Local Bluetooth HFP audio endpoint:** Investigated and documented as OS-blocked on `macOS 27.2.1` without root/unsupported private hacks or external USB BT dongles.
     - **B. Remote encrypted audio (`webrtc_direct` / `webrtc_turn`):** Optional peer-to-peer WebRTC VoIP (`VOICE_COMMUNICATION @ 48 kHz` + hardware AEC/NS on Android, WebRTC audio on Mac) when both apps run on Wi-Fi / Mobile Data / Internet.
     - **C. Call control & state synchronization:** Works across USB, LAN, and remote cross-network connections (`calls.dial`, `calls.answer`, `calls.reject`, `calls.end`, `TelecomManager` / `InCallService`, `ContactsContract` + `CallLog.Calls`).
6. **What was physically tested vs. inferred:**
   - **Physically tested on MacBook Air M5 (`macOS 27.2.1`) + Redmi 10 Prime (`Android 13 / MIUI 14`):**
     - Verified `Apple N1` controller capabilities (`system_profiler SPBluetoothDataType`) and `MacOSX.sdk` public `IOBluetoothHandsFree*` headers.
     - Paired `Redmi 10 Prime 2022` (`ac-1e-9e-87-9e-ef`) with `Vinit's MacBook Air (2)` over Bluetooth; inspected Android `Paired Bluetooth device` UI screenshot (only `Contact sharing` shown).
     - Inspected all SDP services on Redmi (`performSDPQuery`: `0x111F` on ch `1`, `0x1112` on ch `2`, `0x112F` PBAP on ch `19`).
     - Ran `IOBluetoothHandsFreeDevice` connect + `connectSCO` tests (`hfp_connect_test`), SDP registration probes with `0x111E + 0x1203` (`hfp_sdp_hf_test`) and `0x111E` alone (`hfp_sdp_only_test`) vs `0x1101` SPP control, and RFCOMM ch `1` vs ch `19` control (`hfp_rfcomm_diag`), corroborated with `bluetoothd` unified logs (`/usr/bin/log show`).
     - Previously verified Android `AudioRecord(MediaRecorder.AudioSource.VOICE_CALL)` failure (`EX_SECURITY: Cannot capture audio output`) via `adb` on unrooted Redmi 10 Prime.
   - **Inferred / checked from public documentation (not runnable without unsupported hardware):**
     - Open-source `BTstack` (`BlueKitchen`) supports HFP/SCO in C, **only** by claiming a dedicated secondary external USB Bluetooth dongle exclusively via `libusb` (bypassing `bluetoothd`), which cannot use the built-in Apple N1 PCIe controller.
     - Legacy macOS utilities (e.g., Connecton `id1497000705`) relied on pre-Sonoma/Sequoia `IOBluetooth` / `bluetoothd` Classic HFP behavior that Apple restricted as macOS shifted Classic profiles under modern `bluetoothd` / `CoreBluetooth` daemons.

---

## Exact Technical Blockers Summary

| Component | Exact Observed Blocker | Legitimate Fallback in BridgeOS |
| --- | --- | --- |
| **macOS `27.2.1` `bluetoothd` SDP** | Already binds handle `4F49111F` (`0x111F` HFP-AG, RFCOMM ch `8`) and rejects/rewrites app requests to register `0x111E` (`HandsFree Unit`). | None in `bluetoothd` without external `libusb` BT dongle or unsupported private daemon modification. |
| **Redmi 10 Prime `HeadsetService`** | Displays only `Contact sharing` (`PBAP`) and refuses Mac's RFCOMM ch `1` (`0x111F`) connection (`result: 0x391 / 913`) while accepting RFCOMM ch `19` (`PBAP`). | **Phone & Calls UI + Telecom Companion:** Contacts (`250`), Recent Calls (`80`), Dial/Answer/Reject/End + active call state sync. |
| **macOS `CoreBluetooth`** | Strictly BLE/GATT (`CBCentralManager`/`CBPeripheralManager`); exposes zero Classic HFP, RFCOMM, or SCO/eSCO audio APIs. | **Optional Encrypted P2P VoIP Audio:** WebRTC bidirectional voice channel between Mac and Android over LAN/Remote. |
| **Android `AudioSource.VOICE_CALL`** | Unprivileged apps lack `CAPTURE_AUDIO_OUTPUT`; real-device test threw `EX_SECURITY`. | Never spoofed or bypassed via accessibility/recording workarounds; BridgeOS keeps cellular control honestly separated from P2P VoIP audio. |
