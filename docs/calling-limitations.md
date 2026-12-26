# Cellular Calling & Audio Routing Feasibility Report

## Objective Investigated

Route live cellular SIM call audio bidirectionally (Mac microphone → Android uplink; Android downlink → Mac speakers) on an **unrooted Redmi 10 Prime (Android 13, MIUI 14)** paired with a **MacBook Air (Apple Silicon, macOS)**.

## Technical & OS Findings

1. **Telecom Signaling Works Fully**:
   - Using `TelecomManager`, `InCallService` (`BridgeInCallService`), and `ROLE_DIALER`, BridgeOS can initiate calls, receive incoming call state updates (`ringing_incoming`, `dialing`, `active`, `holding`, `disconnected`), answer, reject, end, mute, and switch Android audio routes (`earpiece`, `speaker`, `bluetooth`, `wired_headset`).
2. **Android Cellular Audio Capture Restriction (`EX_SECURITY`)**:
   - Starting in Android 9/10 and enforced on Android 13, third-party unprivileged apps—even when granted `RECORD_AUDIO` and `ROLE_DIALER`—cannot open `MediaRecorder.AudioSource.VOICE_CALL`, `VOICE_UPLINK`, or `VOICE_DOWNLINK`. The platform requires privileged system signature permission `CAPTURE_AUDIO_OUTPUT`.
   - BridgeOS includes `ContactsSmsProvider.probeCellularCallAudioSupport()` which actively tests `AudioRecord(VOICE_CALL)` at runtime and reports the exact OS rejection to both Android and Mac UIs.
3. **macOS Bluetooth HFP Hands-Free Limitation**:
   - Standard Bluetooth cellular audio routing from phone → computer requires the computer to advertise the **Bluetooth Hands-Free Profile Hands-Free unit (HFP-HF)** role while the phone acts as Audio Gateway (HFP-AG).
   - macOS does not provide a native public HFP-HF daemon (unlike Linux BlueZ + oFono). Standard macOS Bluetooth connections only act as HFP-AG toward Bluetooth headsets, not as an HFP-HF sink for an Android phone.

## Supported Experience Delivered

- Full remote SIM call control & status synchronization from Mac (contacts, dialer, recent call logs, incoming call notifications, answer/reject/end/mute/route toggle).
- Explicit, honest UI disclosure on the Mac **Phone** view (`cellularAudioSupportedOnMac: false`) plus exact hardware probe result.
- Recommended user workflow for audio: pair Bluetooth earbuds to the phone and trigger **BT** route from Mac, or toggle **Speaker** route.
