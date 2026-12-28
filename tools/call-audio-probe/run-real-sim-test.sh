#!/usr/bin/env bash
set -euo pipefail

# BridgeOS repeatable real-SIM cellular call validation helper.
# NEVER enables wireless debugging or modifies device security settings.
# NEVER injects audio during --watch-call.
# NEVER saves or retains call audio.

MODE="${1:---watch-call}"
WAIT_SEC="${2:-180}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DEX_LOCAL="$SCRIPT_DIR/build_live/classes.dex"
DEX_REMOTE="/data/local/tmp/call_audio_live.dex"

if ! adb get-state >/dev/null 2>&1; then
  echo "ERROR: No authorized ADB device connected. Connect USB ADB (or existing Wireless Debugging) manually."
  exit 1
fi

if [ ! -f "$DEX_LOCAL" ]; then
  echo "ERROR: $DEX_LOCAL not found. Compile CallAudioLiveTest.java first."
  exit 1
fi

echo "==> Device:"
adb shell "id && getprop ro.product.model && getprop ro.build.version.release && getprop ro.build.version.sdk"
echo "==> Pushing CallAudioLiveTest DEX..."
adb push "$DEX_LOCAL" "$DEX_REMOTE" >/dev/null

case "$MODE" in
  --mic-loopback)
    echo "==> Running non-cellular uid=2000 loopback diagnostic (4s, silent output track, no audio stored)..."
    adb shell "CLASSPATH=$DEX_REMOTE app_process / CallAudioLiveTest --mic-loopback"
    ;;
  --watch-call)
    echo "==> PASSIVE REAL-SIM DOWNLINK TEST (zero uplink audio injected, no audio stored)."
    echo "    Use a borrowed phone, landline, or another trusted endpoint (NEVER emergency services)."
    echo "    Waiting up to ${WAIT_SEC}s for MODE_IN_CALL..."
    adb shell "CLASSPATH=$DEX_REMOTE app_process / CallAudioLiveTest --watch-call --wait $WAIT_SEC"
    ;;
  --uplink-live)
    echo "WARNING: --uplink-live injects stdin 16 kHz mono 16-bit PCM into the active SIM call."
    echo "Do NOT use on emergency numbers or without the caller's awareness."
    printf "Type YES to confirm explicit consent for live uplink injection: "
    read -r CONFIRM
    if [ "$CONFIRM" != "YES" ]; then
      echo "Aborted. Zero audio transmitted."
      exit 0
    fi
    exec adb shell "CLASSPATH=$DEX_REMOTE app_process / CallAudioLiveTest --uplink-live --confirm-uplink --wait $WAIT_SEC"
    ;;
  *)
    echo "Usage: $0 [--mic-loopback | --watch-call [wait_sec] | --uplink-live [wait_sec]]"
    exit 1
    ;;
esac
