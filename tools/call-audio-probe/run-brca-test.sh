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
  --phase-a)
    echo "==> PHASE A: Live Mac mic -> BRCA -> Android helper (NO cellular uplink written)..."
    adb get-state >/dev/null
    adb push "$DEX_LOCAL" "$DEX_REMOTE" >/dev/null
    adb forward "tcp:$PORT" "tcp:$PORT" >/dev/null
    TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
    HELPER_LOG="$(mktemp /tmp/brca_phase_a.XXXXXX)"
    trap 'adb forward --remove "tcp:$PORT" >/dev/null 2>&1 || true; rm -f "$HELPER_LOG"' EXIT
    (printf "%s\n" "$TOKEN"; sleep 15) | adb shell "CLASSPATH=$DEX_REMOTE app_process / BridgeCallAudioHelper --port $PORT --mode phase-a" >"$HELPER_LOG" 2>&1 &
    HELPER_PID=$!
    for _ in $(seq 1 40); do
      if grep -q "\[BRCA\] READY" "$HELPER_LOG" 2>/dev/null; then break; fi
      sleep 0.25
    done
    printf "%s\n" "$TOKEN" | "$MAC_BIN" --phase-a --port "$PORT" --duration 3
    wait "$HELPER_PID" || true
    grep -E "\[BRCA" "$HELPER_LOG" || true
    ;;
  --phase-b)
    echo "==> PHASE B: Android synthetic 440Hz downlink -> BRCA -> Mac speakers (NO cellular call)..."
    adb get-state >/dev/null
    adb push "$DEX_LOCAL" "$DEX_REMOTE" >/dev/null
    adb forward "tcp:$PORT" "tcp:$PORT" >/dev/null
    TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
    HELPER_LOG="$(mktemp /tmp/brca_phase_b.XXXXXX)"
    trap 'adb forward --remove "tcp:$PORT" >/dev/null 2>&1 || true; rm -f "$HELPER_LOG"' EXIT
    (printf "%s\n" "$TOKEN"; sleep 15) | adb shell "CLASSPATH=$DEX_REMOTE app_process / BridgeCallAudioHelper --port $PORT --mode phase-b" >"$HELPER_LOG" 2>&1 &
    HELPER_PID=$!
    for _ in $(seq 1 40); do
      if grep -q "\[BRCA\] READY" "$HELPER_LOG" 2>/dev/null; then break; fi
      sleep 0.25
    done
    printf "%s\n" "$TOKEN" | "$MAC_BIN" --phase-b --port "$PORT"
    wait "$HELPER_PID" || true
    grep -E "\[BRCA" "$HELPER_LOG" || true
    ;;
  --phase-c)
    echo "==> PHASE C: Real SIM passive downlink -> BRCA -> Mac speakers (NO Mac mic transmitted)..."
    adb get-state >/dev/null
    adb push "$DEX_LOCAL" "$DEX_REMOTE" >/dev/null
    adb forward "tcp:$PORT" "tcp:$PORT" >/dev/null
    TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
    HELPER_LOG="$(mktemp /tmp/brca_phase_c.XXXXXX)"
    trap 'adb forward --remove "tcp:$PORT" >/dev/null 2>&1 || true; rm -f "$HELPER_LOG"' EXIT
    (printf "%s\n" "$TOKEN"; sleep 120) | adb shell "CLASSPATH=$DEX_REMOTE app_process / BridgeCallAudioHelper --port $PORT --mode passive" >"$HELPER_LOG" 2>&1 &
    HELPER_PID=$!
    for _ in $(seq 1 40); do
      if grep -q "\[BRCA\] READY" "$HELPER_LOG" 2>/dev/null; then break; fi
      sleep 0.25
    done
    printf "%s\n" "$TOKEN" | "$MAC_BIN" --phase-c --port "$PORT" --duration 0
    kill "$HELPER_PID" >/dev/null 2>&1 || true
    wait "$HELPER_PID" >/dev/null 2>&1 || true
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
    adb get-state >/dev/null
    adb push "$DEX_LOCAL" "$DEX_REMOTE" >/dev/null
    adb forward "tcp:$PORT" "tcp:$PORT" >/dev/null
    TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
    HELPER_LOG="$(mktemp /tmp/brca_live.XXXXXX)"
    trap 'adb forward --remove "tcp:$PORT" >/dev/null 2>&1 || true; rm -f "$HELPER_LOG"' EXIT
    (printf "%s\n" "$TOKEN"; sleep 300) | adb shell "CLASSPATH=$DEX_REMOTE app_process / BridgeCallAudioHelper --port $PORT --mode live-duplex --confirm-uplink" >"$HELPER_LOG" 2>&1 &
    HELPER_PID=$!
    for _ in $(seq 1 40); do
      if grep -q "\[BRCA\] READY" "$HELPER_LOG" 2>/dev/null; then break; fi
      sleep 0.25
    done
    printf "%s\n" "$TOKEN" | "$MAC_BIN" --live-duplex --confirm-uplink --port "$PORT" --duration 10
    kill "$HELPER_PID" >/dev/null 2>&1 || true
    wait "$HELPER_PID" >/dev/null 2>&1 || true
    grep -E "\[BRCA" "$HELPER_LOG" || true
    ;;
  *)
    echo "Usage: $0 [--self-test | --synthetic-test [port] | --phase-a [port] | --phase-b [port] | --phase-c [port] | --live-duplex [port]]"
    exit 1
    ;;
esac
