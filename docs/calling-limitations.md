# Cellular Calling & Audio Routing Feasibility Report

## Objective Investigated

Route live cellular SIM call audio bidirectionally (Mac microphone → Android uplink; Android downlink → Mac speakers) on an **unrooted Redmi 10 Prime (Android 13, MIUI 14)** paired with a **MacBook Air (Apple Silicon, macOS)**.

## Technical & OS Findings

1. **Telecom Signaling Works Fully**:
   - Using `TelecomManager`, `InCallService` (`BridgeInCallService`), and `ROLE_DIALER`, BridgeOS can initiate calls, receive incoming call state updates (`ringing_incoming`, `dialing`, `active`, `holding`, `disconnected`), answer, reject, end, mute, and switch Android audio routes (`earpiece`, `speaker`, `bluetooth`, `wired_headset`).
2. **Android Cellular Audio Capture Restriction (`EX_SECURITY`)**:
   - Starting in Android 9/10 and enforced on Android 13, third-party unprivileged apps—even when granted `RECORD_AUDIO` and `ROLE_DIALER`—cannot open `MediaRecorder.AudioSource.VOICE_CALL`, `VOICE_UPLINK`, or `VOICE_DOWNLINK`. The platform requires privileged system signature permission `CAPTURE_AUDIO_OUTPUT`.
   - BridgeOS includes `ContactsSmsProvider.probeCellularCallAudioSupport()` which actively tests `AudioRecord(VOICE_CALL)` at runtime and reports the exact OS rejection to both Android and Mac UIs.
3. **macOS Bluetooth HFP Hands-Free Limitation (Empirically Verified)**:
   - Standard Bluetooth cellular audio routing from phone → computer requires the computer to advertise the **Bluetooth Hands-Free Profile Hands-Free unit (HFP-HF, `0x111E`)** role while the phone acts as Audio Gateway (HFP-AG, `0x111F`).
   - Direct inspection of `/Library/Developer/CommandLineTools/SDKs/MacOSX27.2.sdk/System/Library/Frameworks/IOBluetooth.framework/Headers/` confirms Apple's public macOS SDK exposes only `Bluetooth.h`, `BluetoothAssignedNumbers.h`, `IOBluetooth.h`, `IOBluetoothTypes.h`, `IOBluetoothUserLib.h`, `IOBluetoothUtilities.h`, `OBEX.h`, and `OBEXBluetooth.h` — there is no public `IOBluetoothHandsFree*` API or CoreAudio HFP-HF virtual sink/source exposed to third-party macOS apps.
   - Direct inspection of the Redmi 10 Prime (`adb shell dumpsys bluetooth_manager`) confirms `Enabled Profile Services: A2dpService, HeadsetService` with `HEADSET_CLIENT=-1` (the phone acts strictly as HFP-AG, not HF).

## Supported Experience Delivered

- **Full `InCallService` mode (`ROLE_DIALER` held)** AND **Companion Telecom Fallback** (verified on Redmi 10 Prime when `com.google.android.dialer` holds `ROLE_DIALER`): monitors `TelephonyManager.ACTION_PHONE_STATE_CHANGED`, resolves caller ID via `ContactsContract.PhoneLookup`, initiates calls (`ACTION_CALL`), answers (`TelecomManager.acceptRingingCall()`), ends/rejects (`TelecomManager.endCall()`), toggles mic mute (`AudioManager.isMicrophoneMute`), and switches audio routes (`setCommunicationDevice` / speakerphone), synchronized across USB, LAN, and WebRTC DataChannels (`calls.status_req` resyncs active calls on reconnect).
- **Separate BridgeOS P2P WebRTC VoIP Audio**: Distinct card on **Phone** (`Start VoIP Audio` / `Stop VoIP Audio`) using WebRTC `AudioTrack` + Android `AudioRecord` (`VOICE_COMMUNICATION @ 48 kHz` with AEC/NS) and macOS `NSMicrophoneUsageDescription` in `apps/desktop/src-tauri/Info.plist`. Explicitly labeled as Mac ↔ Android app VoIP audio, never misrepresented as cellular SIM audio.
- Explicit, honest UI disclosure on the Mac **Phone** view (`cellularAudioSupportedOnMac: false`) plus exact `probeCellularCallAudioSupport()` hardware result (`AudioSource.VOICE_CALL` `STATE_UNINITIALIZED`).
- Recommended user workflow for cellular audio: pair Bluetooth earbuds to the phone and trigger **BT** route from Mac, or toggle **Speaker** route.
