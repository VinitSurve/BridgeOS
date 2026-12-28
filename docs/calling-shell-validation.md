# BridgeOS Android Shell (`UID 2000`) Call-Audio Validation Report

Last Updated: 2026-12-28  
Device: **Redmi 10 Prime 2022 (`22011119TI`, serial `124c3bf00603`, Android 13 / SDK 33, MIUI `V14.0.8.0.TKUINXM`)**  
Reference Investigated: **NectarLink** (`thtbee/nectarlink`, GPL-3.0 — architectural study only, zero code copied)

---

## 1. Status Matrix (Strictly Separated)

| Verification Stage | Status | Evidence |
| --- | --- | --- |
| **Shell Identity (`uid 2000`)** | **PASSED** | `adb shell id` → `uid=2000(shell) gid=2000(shell) ... context=u:r:shell:s0` |
| **Shell Permissions (`com.android.shell`)** | **PASSED** | `CALL_AUDIO_INTERCEPTION: granted=true`, `CAPTURE_AUDIO_OUTPUT: granted=true`, `MODIFY_AUDIO_ROUTING: granted=true`, `MODIFY_PHONE_STATE: granted=true`, `RECORD_AUDIO: granted=true` |
| **Telephony RX/TX Hardware Devices** | **PASSED** | `inputs=hasTelephony=true` (`18:22011119TI`), `outputs=hasTelephony=true` (`18:22011119TI`) |
| **Audio API Availability (`MODE_NORMAL` dry check)** | **PASSED (dry)** | `isPstnCallAudioInterceptable=true`; `getCallDownlinkExtractionAudioRecord` & `getCallUplinkInjectionAudioTrack` passed permission checks (threw only `IllegalStateException: not available in mode MODE_NORMAL`); `VOICE_DOWNLINK=OK(state=1)`, `VOICE_CALL=OK(state=1)` |
| **Non-Cellular `uid=2000` PCM Loopback (`--mic-loopback`)** | **PASSED** | 4 s diagnostic (silent output track, no audio stored): `reads=198`, `nonZero=196`, `maxPeak=1995`, `rms=-47.4 to -48.8 dBFS`, `writes=198`, `writeErrs=0`, `underruns=0`, `recSession=59265` (`15:22011119TI`), `trkSession=59273` (`2:22011119TI`) |
| **Real SIM `MODE_IN_CALL` API Initialization** | **NOT RUN** | Awaits an active external SIM call (no second phone currently available) |
| **Real SIM Downlink Verification** | **NOT RUN** | Awaits external caller |
| **Real SIM Uplink Verification** | **NOT RUN** | Awaits external caller + explicit user initiation/consent (zero tone injection performed) |
| **Full-Duplex Live Verification** | **NOT RUN** | Cannot be marked complete until an external caller confirms hearing Mac mic and Mac receives caller voice |

---

## 2. Exact Verified `adb` Outputs

### `adb shell id`
```
uid=2000(shell) gid=2000(shell) groups=2000(shell),1004(input),1007(log),1011(adb),1015(sdcard_rw),1028(sdcard_r),1078(ext_data_rw),1079(ext_obb_rw),3001(net_bt_admin),3002(net_bt),3003(inet),3006(net_bw_stats),3009(readproc),3011(uhid),3012(readtracefs) context=u:r:shell:s0
```

### `adb shell dumpsys package com.android.shell` (filtered)
```
android.permission.CALL_AUDIO_INTERCEPTION: granted=true
android.permission.CAPTURE_AUDIO_OUTPUT: granted=true
android.permission.MODIFY_AUDIO_ROUTING: granted=true
android.permission.MODIFY_PHONE_STATE: granted=true
android.permission.RECORD_AUDIO: granted=true, flags=[ SYSTEM_FIXED|GRANTED_BY_DEFAULT|RESTRICTION_SYSTEM_EXEMPT|RESTRICTION_UPGRADE_EXEMPT]
```

### `CallAudioProbe` (`uid=2000`, `sdk=33`, `model=22011119TI`)
```
audioMode=0 (IN_CALL=2)
inputs=hasTelephony=true [15:22011119TI,7:FB BGS002,18:22011119TI,15:22011119TI,25:22011119TI,16:22011119TI,28:22011119TI]
outputs=hasTelephony=true [1:22011119TI,2:22011119TI,7:FB BGS002,18:22011119TI]
isPstnCallAudioInterceptable=true
downlinkExtraction=RESULT(IllegalStateException:  not available in mode MODE_NORMAL)
uplinkInjection=RESULT(IllegalStateException:  not available in mode MODE_NORMAL)
VOICE_DOWNLINK=OK(state=1)
VOICE_CALL=OK(state=1)
```

### API-33 Compatibility Catch During Loopback
- `AudioTrack.Builder.setContext(Context)` threw `NoSuchMethodError` on Android 13 (SDK 33); removing `.setContext(ctx)` on `AudioTrack.Builder` resolved it cleanly (`AudioRecord.Builder.setContext(ctx)` works on SDK 33).

### Passive Live Call Probe Timeout Log (`task-3515`)
```
[POC] uid=2000 sdk=33 waiting for MODE_IN_CALL (up to 60s)...
[POC] audioMode=0
[POC] ERROR: timed out waiting for MODE_IN_CALL
```
No call occurred and no audio was transmitted. `CallAudioLiveTest.java` has been updated so `--watch-call` is **strictly passive** (never writes uplink audio without explicit `--uplink-live` consent).

---

## 3. Ready Diagnostic Commands (When Second Phone Is Available)

### Passive Downlink + API Init Test (zero uplink audio transmitted)
```bash
adb shell "CLASSPATH=/data/local/tmp/call_audio_live.dex app_process / CallAudioLiveTest --watch-call --wait 180"
```

### Non-Cellular Loopback Diagnostic
```bash
adb shell "CLASSPATH=/data/local/tmp/call_audio_live.dex app_process / CallAudioLiveTest --mic-loopback"
```

---

## 4. Target BridgeOS Elevated Helper Architecture (If Live Call Passes)

```
Normal BridgeOS Android app (unprivileged, Telecom state, UI, pairing)
       │
       │ Loopback TCP + mutual HMAC-SHA256 challenge-response (ephemeral token)
       │ (narrow PCM-only protocol: 16 kHz mono 16-bit LE, 640 B / 20 ms chunks)
       ▼
Elevated Shell Helper (app_process, UID 2000, com.android.shell)
       │  • Validates calling token, message lengths, lifecycle
       │  • Zero arbitrary shell execution, zero disk recording
       │  • Stops immediately on socket close / session revoke
       │  • Multi-tier fallback: REDIRECTED -> VOICE_DOWNLINK -> VOICE_CALL -> TYPE_TELEPHONY
       ▼
BridgeOS Authenticated Transport (USB / LAN / Encrypted WebRTC over mobile data)
       ▼
MacBook Air Speakers & Microphone (CoreAudio / WebRTC)
```

### Lifecycle & Remote Notes
- Initial helper launch requires **one-time ADB authorization** (USB ADB or Android 13 Wireless Debugging).
- Once the `app_process` helper is running on-device, **media transport flows over BridgeOS's normal authenticated USB/LAN/WebRTC link** — it does **not** require ADB to remain connected continuously across networks, though **device reboot** terminates the `app_process` helper until re-launched via ADB (or Wireless Debugging loopback).
- **ESP32-WROOM-32 HFP-HF** remains our documented zero-hidden-API fallback if Redmi's MediaTek Helio G88 HAL drops or mutes `CALL_AUDIO_INTERCEPTION` during a real carrier call. Do **not** purchase hardware until the passive `--watch-call` + explicit `--uplink-live` real SIM test completes.
