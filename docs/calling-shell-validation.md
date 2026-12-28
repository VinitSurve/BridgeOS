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
| **Real SIM `MODE_IN_CALL` API Initialization** | **PASSED** | `task-3558` (`2026-12-28 15:07:06`): `uplinkInit=OK state=1 session=59377 routed=18:22011119TI` (`TYPE_TELEPHONY` TX) and `downlink=REDIRECTED state=1 session=59385 routed=18:22011119TI` (`TYPE_TELEPHONY` RX). |
| **Real SIM Downlink Verification** | **PASSED** | Live incoming cellular SIM call (`task-3558`, >85 s): `reads=4227`, `readErrs=0`, `samples=1352640`, `nonZero=3840`, steady `16 kHz / 20 ms`, speech peaks up to **`17925` (`-13.2 dBFS`)**, pauses `-88.4 to -99.3 dBFS`, `routed=18:22011119TI`. **Zero audio stored, zero uplink injected.** |
| **Real SIM Uplink Verification** | **PASSED** | Live 10 s `BRCA v1.1` test (`968ee3a`, `mCallState=2`, consenting external caller): `txSent=499`, **`txDrop=0`**, `txErrs=0`; **external caller independently confirmed hearing the MacBook microphone.** |
| **Full-Duplex Live Verification** | **PASSED** | Both parties confirmed simultaneous bidirectional real-SIM cellular call audio (`Redmi 10 Prime Android 13 / MIUI 14` ↔ `MacBook Air M5 macOS 27.2.1`): `txSent=499 txDrop=0 txErrs=0`, `rxFrames=515 rxNonZero=284 rxDrop=2 rxSeqGaps=0 rxMaxPeak=30553`. |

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

### Real-SIM Passive Downlink Milestone (`task-3558`, `2026-12-28`)
```
[2026-12-28 15:07:06.170] [POC] uid=2000 sdk=33 model=22011119TI mode=MODE_IN_CALL(2)
[2026-12-28 15:07:06.221] [CALL] activeCheck audioMode=MODE_IN_CALL(2)
[2026-12-28 15:07:06.328] [CALL] uplinkInit=OK state=1 session=59377 routed=18:22011119TI
[CALL] downlink=REDIRECTED state=1 session=59385 routed=18:22011119TI
[2026-12-28 15:07:06.541] [CALL] passive watch-call mode: uplink AudioTrack initialized & released without writing audio.
[2026-12-28 15:07:07.554] [CALL:DL] mode=MODE_IN_CALL(2) reads=47   readErrs=0 samples=15040   nonZero=47   peak=9570  rms=-17.8 dBFS routed=18:22011119TI
[2026-12-28 15:07:16.594] [CALL:DL] mode=MODE_IN_CALL(2) reads=499  readErrs=0 samples=159680  nonZero=449  peak=17073 rms=-13.1 dBFS routed=18:22011119TI
[2026-12-28 15:08:19.095] [CALL:DL] mode=MODE_IN_CALL(2) reads=3624 readErrs=0 samples=1159680 nonZero=3258 peak=17925 rms=-16.1 dBFS routed=18:22011119TI
[2026-12-28 15:08:31.156] [CALL:DL] mode=MODE_IN_CALL(2) reads=4227 readErrs=0 samples=1352640 nonZero=3840 peak=4     rms=-93.4 dBFS routed=18:22011119TI
```
- Probe cleanly stopped after the milestone capture; two older background probe processes (`13631`, `14450`) were cleaned up afterward (`NONE_RUNNING`).

### Uplink Audio Inspection & Transport Readiness
- **Android Uplink API (`getCallUplinkInjectionAudioTrack`)**: Already initialized cleanly (`state=1`, `session=59377`, `routed=18:22011119TI` `TYPE_TELEPHONY` TX).
- **Audio Format:** `16,000 Hz`, mono (`1 ch`), `16-bit signed little-endian PCM` (`32 KB/s` each way, `640 bytes / 20 ms` chunk).
- **Buffering & Latency:** `CallAudioLiveTest` reads `640 B` chunks with odd-byte carryover framing (`total - total % 2`) and writes using `AudioTrack.WRITE_NON_BLOCKING` so Mac clock drift cannot stall or accumulate unbounded latency. Estimated local USB pipe latency is ~`40–80 ms` (Mac `1024`-frame tap + `adb` stdin + `AudioTrack` internal buffer).
- **Mac-Side Bridge Prepared (NOT run automatically):** `tools/call-audio-probe/mac_pcm_bridge.swift` compiled to `tools/call-audio-probe/build_mac/mac_pcm_bridge` (`64 KB`, `AVAudioEngine` + `AVAudioConverter` -> `16 kHz mono s16le` stdout, stdin -> Mac speakers/headphones, zero disk recording).
- **Remaining Uplink Work Classification:** **Both** — (1) **transport integration** (piping live Mac mic PCM ↔ Android `uid=2000` helper over authenticated local/remote link instead of a raw CLI pipe), and (2) **unverified HAL audio routing** (even though `getCallUplinkInjectionAudioTrack()` initialized with `routed=18:22011119TI`, actual audibility to the far-end caller on Redmi's MediaTek Helio G88 HAL is **not yet proven** until the user authorizes a live `--uplink-live` test).

### Authenticated Framed USB Transport Milestone (`BRCA v1`, `2026-12-28`)
- **Files:** `tools/call-audio-probe/BridgeCallAudioHelper.java`, `tools/call-audio-probe/mac_brca_client.swift`, `tools/call-audio-probe/run-brca-test.sh`.
- **Protocol:** Fixed 20-byte big-endian header (`magic="BRCA"`, `ver=1`, `type`, `len<=640`, `seq u32`, `tsMs u64`), ephemeral 256-bit token passed once on stdin (never in process args), mutual HMAC-SHA256 challenge-response, bounded 4-frame (`80 ms`) drop-oldest queues, `AudioTrack.WRITE_NON_BLOCKING`, zero disk persistence, zero arbitrary shell execution.
- **Independent Mac Mic/Speaker Self-Test (`--self-test`):** `PASSED` — `inFmt=48000.0Hz/1ch mic16kFrames=31834 maxPeak=115 speakerPath=OK`.
- **USB Synthetic Framed Transport Test (`--synthetic-test 28199`, no cellular call):** `PASSED` — `AUTH_OK`, `sent=100 echoed=100 seqOrDataMismatch=0 pingRttMs=8 maxFrameRttMs=20`.
- **Consent Gate (`--live-duplex` without `--confirm-uplink`):** `REFUSED` cleanly with exit code `4` (zero audio transmitted).
- **BRCA v1.1 Real-Time `AVAudioEngine` Phases A–E (2026-12-28):**
  - **Root cause fixed during Phase A:** `AVAudioEngine.installTap` coalesced `~100 ms` (`5 × 20 ms`) bursts on macOS, causing `txDrop=28` / `seqGaps=28` with a 4-frame queue; raised bounded drop-oldest queue to `8` frames (`160 ms`) and set `bufferSize: 960`.
  - **Phase A (`--phase-a`, Mac mic → BRCA → Android helper, NO cellular uplink written):** **`PASSED`** — `AUTH_OK pingRttMs=5`, `txSent=144`, **`txDrop=0`**, `txErrs=0` (cellular uplink untouched).
  - **Phase B (`--phase-b`, Android synthetic 440 Hz DL → BRCA → Mac speakers, NO cellular call):** **`PASSED`** — `AUTH_OK pingRttMs=0`, `rxFrames=99`, `rxNonZero=99`, **`rxDrop=0`**, **`rxSeqGaps=0`**, `rxMaxPeak=4000` (helper `dlSent=100`).
  - **Phase C (`--phase-c`, real SIM passive DL → BRCA → Mac speakers):** **`PASSED` (USER PHYSICALLY CONFIRMED AUDIBILITY, `2026-12-28`)**
    - Device: `Redmi 10 Prime 2022` (`124c3bf00603`, `22011119TI`, Android 13 / SDK 33, MIUI 14) → `MacBook Air M5` (`macOS 27.2.1`).
    - Android helper: `[BRCA] READY port=28199 uid=2000 mode=passive`, `[BRCA] AUTH_OK mode=passive`, `[BRCA:CALL] DL_OK session=59505` (stopped via `pkill` at user request while call was still active, so helper exited before printing its final `[BRCA:CALL] DONE dlSent/dlDrop/readErr` summary line; `ANDROID_NONE_RUNNING` verified afterward).
    - Mac receiver (`mac_brca_client`):
      - `[PHASE-C] AUTH_OK pingRttMs=349 micTx=false speakerRx=true`
      - `[PHASE-C] DONE txSent=0 txDrop=0 txErrs=0 rxFrames=4433 rxNonZero=2615 rxDrop=67 rxSeqGaps=0 rxMaxPeak=29747`
    - Duration: ~`88.7 s` (`4,433 × 20 ms`), `rxDrop=67` (`1.51%` bounded 8-frame queue drop-oldest backpressure), **`rxSeqGaps=0`**, peak **`29,747`** (`~-0.8 dBFS`). Zero Mac mic audio sent (`txSent=0`), zero uplink writes, zero PCM stored.
    - Cleanup: Verified `ANDROID_NONE_RUNNING` and `MAC_NONE_RUNNING`.
    - Playback underrun counter is **not yet instrumented** on `AVAudioPlayerNode` (`NOT REPORTED`).
  - **Phase D (`--live-duplex --confirm-uplink`, consenting real SIM UL):** **`PASSED` (EXTERNAL CALLER CONFIRMED HEARING MAC MIC, `2026-12-28`)**
    - Pre-flight: `124c3bf00603` connected, `mCallState=2` (active SIM call), interactive `YES` + `--confirm-uplink`.
    - Mac client (`mac_brca_client --live-duplex --confirm-uplink --duration 10`):
      - `[LIVE-DUPLEX] AUTH_OK pingRttMs=362 micTx=true speakerRx=true`
      - `[LIVE-DUPLEX] DONE txSent=499 txDrop=0 txErrs=0 rxFrames=515 rxNonZero=284 rxDrop=2 rxSeqGaps=0 rxMaxPeak=30553`
    - Stopped cleanly right after 10 s; verified `ANDROID_NONE_RUNNING` and `MAC_NONE_RUNNING`.
    - **NOT yet claimed as caller-audible uplink success** until the external caller explicitly confirms hearing the spoken phrase from the MacBook microphone.
    - *(Note: `sleep 300` subshell inside `run-brca-test.sh` kept the host background task open until cancelled, and temp helper log was removed on EXIT trap before final `[BRCA:CALL] DONE` lines were printed to stdout.)*
  - **Phase E (Lifecycle Hardening & Automated Verification, `2026-12-28`):**
    - Removed `sleep 300` stdin subshell from `run-brca-test.sh`; runner waits for actual helper completion and always prints `[BRCA` summary lines before deleting temp logs (`EXIT/INT/TERM` trap).
    - Added complete helper telemetry (`DL_OK`/`UL_OK` routed devices, `audioMode` transitions, `dlReads`, `dlSent`, `dlErrs`, `dlDrop`, `ulWrites`, `ulErrs`, `ulDrop`, `ulQueuePeak`, `seqGaps`, `underruns`, `reason`).
    - **Automated / Non-Cellular Tests Executed (`task-3695`, 21 s total, zero hangs):**
      - `--auth-fail-test`: **`PASSED`** (`mac_rc=3`, helper logged `SecurityException: HMAC authentication failed`).
      - `--synthetic-test`: **`PASSED`** (`sent=100 echoed=100 seqOrDataMismatch=0 pingRttMs=2 maxFrameRttMs=6`).
      - `--phase-a`: **`PASSED`** (`txSent=149 txDrop=0 txErrs=0`, helper `ulFrames=149 nonZero=143 maxPeak=313 seqGaps=0 maxTransitMs=0`).
      - `--phase-b`: **`PASSED`** (`rxFrames=99 rxNonZero=99 rxDrop=0 rxSeqGaps=0 rxMaxPeak=4000`, helper `dlSent=100`).
      - `--phase-c` (idle `MODE_NORMAL`): **`PASSED`** (`reason=no_active_call`, `resources released cleanly.`).
      - Stale process audit: `ANDROID_NONE_RUNNING`, `MAC_NONE_RUNNING`.
      - Consent gate (`--live-duplex` without `--confirm-uplink`): **`PASSED`** (`rc=4`).
      - `@bridgeos/desktop` (`typecheck` + `vitest run`): **`18 / 18 passed`**.
    - **Manual Real-SIM Lifecycle Tests:**
      1. **PASSED (`task-3716`, 2m28s real SIM call ending naturally):** `dlReads=7240 dlSent=7240 rxFrames=7240 rxNonZero=5676 dlDrop=0 rxDrop=0 rxSeqGaps=0 rxMaxPeak=31503`, `mode transition: MODE_IN_CALL(2) -> MODE_NORMAL(0)`, `DL readError=-3`, `reason=dl_read_error_-3`, `resources released cleanly.` (exited automatically with `exit code 0`, zero hangs).
      2. USB cable unplugged during active call (`dl_transport_io_error` / clean release) — `NOT RUN`.
      3. Mac audio output/input device unplugged or switched mid-call — `NOT RUN`.
      4. Unexpected Android helper termination mid-call — `NOT RUN`.
      5. Multi-call back-to-back session stability & locked-screen repeat — `NOT RUN`.
    - **Known Limitations & Compatibility:**
      - `UID 2000` (`com.android.shell`) + `CALL_AUDIO_INTERCEPTION` requires one-time ADB/Wireless Debugging launch per reboot and relies on Android 13+ hidden/System `AudioManager` APIs whose HAL behavior varies by OEM.
      - Verified on **Redmi 10 Prime (`22011119TI`, Android 13 / MIUI 14)** + **MacBook Air M5 (`macOS 27.2.1`)**.
      - `AVAudioPlayerNode` underrun count is not yet instrumented on macOS.
      - Remote cross-network (`mobile data ↔ Wi-Fi`) cellular call audio requires wiring `BRCA` frames into BridgeOS's authenticated WebRTC audio transport.
  - **Cable-Free Same-Wi-Fi Verification (`192.168.0.100:34741`, `2026-12-28`, `task-3758`, 16 s total):**
    - `--auth-fail-test`: **`PASSED`** (`mac_rc=3`, `SecurityException: HMAC authentication failed`).
    - `--synthetic-test`: **`PASSED`** (`sent=100 echoed=100 seqOrDataMismatch=0 pingRttMs=22 maxFrameRttMs=337`).
    - `--phase-a` (Mac mic → Wi-Fi → Android helper, no cellular UL): **`PASSED`** (`pingRttMs=17`, `txSent=149 txDrop=0 txErrs=0`, `ulFrames=149 nonZero=142 maxPeak=362 seqGaps=0 maxTransitMs=0`).
    - `--phase-b` (Android synthetic 440 Hz DL → Wi-Fi → Mac speakers): **`PASSED`** (`rxFrames=99 rxNonZero=99 rxDrop=6 rxSeqGaps=0 rxMaxPeak=4000`, `dlSent=100`).
    - `--phase-c` (idle `MODE_NORMAL` check): **`PASSED`** (`reason=no_active_call`, `resources released cleanly.`).
    - *(Note: real-SIM call audio over Wi-Fi without USB cable has **not yet** been tested on a live call; awaiting active consenting call.)*

### Passive Live Call Probe Timeout Log (`task-3515`)
```
[POC] uid=2000 sdk=33 waiting for MODE_IN_CALL (up to 60s)...
[POC] audioMode=0
[POC] ERROR: timed out waiting for MODE_IN_CALL
```
No call occurred and no audio was transmitted. `CallAudioLiveTest.java` has been updated so `--watch-call` is **strictly passive** (never writes uplink audio without explicit `--uplink-live` consent).

---

## 3. Repeatable Real-SIM Test Procedure (When Trusted Endpoint Is Available)

> **Important:** Use a borrowed phone, landline, or another trusted endpoint. **Never** call emergency services for testing. Never assume a second phone is currently available.

Helper script: `tools/call-audio-probe/run-real-sim-test.sh` (does not enable Wireless Debugging, change security settings, or store audio).

### Stage A — Non-Cellular `uid=2000` Loopback (no call required)
```bash
./tools/call-audio-probe/run-real-sim-test.sh --mic-loopback
```

### Stage B — Real SIM Downlink Test ONLY (caller → Mac, strictly passive)
1. Start the passive listener (never injects uplink audio, never records PCM):
   ```bash
   ./tools/call-audio-probe/run-real-sim-test.sh --watch-call 180
   ```
2. Lock the Redmi 10 Prime (screen off).
3. Place or receive a real SIM call from a borrowed phone, landline, or trusted endpoint and answer.
4. Have the remote caller speak briefly for 5–10 seconds, then hang up.
5. Check the reported status (distinguishes API failure vs silence vs live signal):
   - `DOWNLINK_API_UNAVAILABLE` → capture API failed to initialize or start.
   - `DOWNLINK_SILENCE_ONLY` → API opened and read chunks, but `nonZero=0` (exact silence only).
   - `DOWNLINK_SIGNAL_DETECTED` → API opened and measured live non-zero RMS/peak energy.

### Stage C — Real SIM Uplink Test ONLY (Mac → caller, explicit consent required)
1. Only run **after** Stage B passes and the external caller consents to a brief test.
2. Run:
   ```bash
   ./tools/call-audio-probe/run-real-sim-test.sh --uplink-live 180
   ```
   *(Requires both interactive `YES` confirmation and `--confirm-uplink` inside `CallAudioLiveTest`; bare `--uplink-live` refuses with exit code `4` and transmits zero audio.)*
3. Pipe live `16 kHz mono 16-bit LE PCM` from the Mac microphone (or a brief controlled test phrase/signal only after consent) into stdin, and confirm with the external caller that they hear it clearly without silence, echo-lock, or call drop.

### Stage D — Full-Duplex Acceptance Gate
Mark full-duplex calling **PASSED** only when **simultaneously**:
- The Mac receives live caller audio (`DOWNLINK_SIGNAL_DETECTED` + intelligible playback), **AND**
- The external caller explicitly confirms hearing the Mac microphone during the same locked-phone SIM call.

---

## 4. Security & Elevated-Mode Notice

- `UID 2000` (`com.android.shell`) and hidden/System `AudioManager` APIs (`isPstnCallAudioInterceptable`, `getCallDownlinkExtractionAudioRecord`, `getCallUplinkInjectionAudioTrack`) are an **experimental elevated mode**, **not** normal public Android application APIs.
- Ordinary Play-distributed apps cannot hold `CALL_AUDIO_INTERCEPTION`.
- BridgeOS must **never** expose arbitrary shell-command execution, **never** silently enable Wireless Debugging or alter device security settings, and **never** retain call audio.
- Local IPC between the normal BridgeOS app and any future elevated helper must remain narrowly scoped to authenticated PCM transport and terminate immediately on disconnect or revocation.

---

## 5. Target BridgeOS Elevated Helper Architecture (If Live Call Passes)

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
