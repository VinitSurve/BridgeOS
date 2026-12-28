#!/usr/bin/env bash
set -euo pipefail

# BridgeOS BRCA v1 authenticated USB call-audio test runner.
# NEVER enables wireless debugging, NEVER injects audio without explicit consent,
# NEVER persists cellular call audio.

MODE="${1:---self-test}"
PORT="${2:-28199}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
MAC_BIN="$SCRIPT_DIR/build_mac/mac_brca_client"
DEX_LOCAL="$SCRIPT_DIR/build_brca/classes.dex"
DEX_REMOTE="/data/local/tmp/bridge_call_audio_helper.dex"

case "$MODE" in
  --self-test)
    echo "==> Independent Mac mic capture + speaker playback self-test (no phone, no audio saved)..."
    "$MAC_BIN" --self-test
    ;;
  --synthetic-test)
    echo "==> Framed BRCA v1 authenticated USB transport test (synthetic 440Hz echo, NO cellular call)..."
    adb get-state >/dev/null
    adb push "$DEX_LOCAL" "$DEX_REMOTE" >/dev/null
    adb forward "tcp:$PORT" "tcp:$PORT" >/dev/null
    TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
    HELPER_LOG="$(mktemp /tmp/brca_helper.XXXXXX)"
    trap 'adb forward --remove "tcp:$PORT" >/dev/null 2>&1 || true; rm -f "$HELPER_LOG"' EXIT
    (printf "%s\n" "$TOKEN"; sleep 15) | adb shell "CLASSPATH=$DEX_REMOTE app_process / BridgeCallAudioHelper --port $PORT --mode synthetic-test" >"$HELPER_LOG" 2>&1 &
    HELPER_PID=$!
    for _ in $(seq 1 40); do
      if grep -q "\[BRCA\] READY" "$HELPER_LOG" 2>/dev/null; then break; fi
      sleep 0.25
    done
    printf "%s\n" "$TOKEN" | "$MAC_BIN" --synthetic-test --port "$PORT"
    wait "$HELPER_PID" || true
    grep -E "\[BRCA" "$HELPER_LOG" || true
    ;;
  --live-duplex)
    echo "WARNING: --live-duplex routes Mac microphone audio into an active SIM call."
    echo "Do NOT use on emergency numbers or without caller consent."
    printf "Type YES to confirm explicit consent: "
    read -r ANS
    if [ "$ANS" != "YES" ]; then
      echo "Aborted. Zero audio transmitted."
      exit 0
    fi
    "$MAC_BIN" --live-duplex --confirm-uplink --port "$PORT"
    ;;
  *)
    echo "Usage: $0 [--self-test | --synthetic-test [port] | --live-duplex [port]]"
    exit 1
    ;;
esac
