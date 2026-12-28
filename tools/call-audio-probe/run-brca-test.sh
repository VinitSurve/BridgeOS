#!/usr/bin/env bash
set -euo pipefail

# BridgeOS BRCA v1.1 authenticated USB call-audio test runner (Phase E hardened).
# - No sleep subshells; waits for actual Android helper completion.
# - Always captures helper summary and cleans up adb forward + temp files on EXIT/INT/TERM.
# - Never enables wireless debugging, never persists PCM, never injects uplink without YES.

MODE="${1:---self-test}"
PORT="${2:-28199}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
MAC_BIN="$SCRIPT_DIR/build_mac/mac_brca_client"
DEX_LOCAL="$SCRIPT_DIR/build_brca/classes.dex"
DEX_REMOTE="/data/local/tmp/bridge_call_audio_helper.dex"

HELPER_PID=""
HELPER_LOG=""
FORWARDED="0"

cleanup() {
  if [ -n "$HELPER_PID" ] && kill -0 "$HELPER_PID" 2>/dev/null; then
    adb shell "pkill -f BridgeCallAudioHelper 2>/dev/null || true" >/dev/null 2>&1 || true
    wait "$HELPER_PID" 2>/dev/null || true
  fi
  if [ "$FORWARDED" = "1" ]; then
    adb forward --remove "tcp:$PORT" >/dev/null 2>&1 || true
    FORWARDED="0"
  fi
  if [ -n "$HELPER_LOG" ] && [ -f "$HELPER_LOG" ]; then
    echo "--- Android helper summary ---"
    grep -E "\[BRCA" "$HELPER_LOG" || true
    rm -f "$HELPER_LOG"
    HELPER_LOG=""
  fi
}
trap cleanup EXIT INT TERM

start_helper_and_wait() {
  local helper_args="$1"
  local token="$2"
  adb get-state >/dev/null
  adb push "$DEX_LOCAL" "$DEX_REMOTE" >/dev/null
  adb forward "tcp:$PORT" "tcp:$PORT" >/dev/null
  FORWARDED="1"
  HELPER_LOG="$(mktemp /tmp/brca_helper.XXXXXX)"
  # Token passed once via stdin (no sleep subshell, never in process args)
  printf "%s\n" "$token" | adb shell "CLASSPATH=$DEX_REMOTE app_process / BridgeCallAudioHelper --port $PORT $helper_args" >"$HELPER_LOG" 2>&1 &
  HELPER_PID=$!
  for _ in $(seq 1 40); do
    if grep -q "\[BRCA\] READY" "$HELPER_LOG" 2>/dev/null; then return 0; fi
    if ! kill -0 "$HELPER_PID" 2>/dev/null; then
      echo "ERROR: Helper exited before READY."
      return 1
    fi
    sleep 0.25
  done
  echo "ERROR: Timed out waiting for [BRCA] READY."
  return 1
}

wait_helper_exit() {
  if [ -n "$HELPER_PID" ]; then
    wait "$HELPER_PID" 2>/dev/null || true
    HELPER_PID=""
  fi
}

case "$MODE" in
  --self-test)
    echo "==> Independent Mac mic capture + speaker playback self-test (no phone, no audio saved)..."
    "$MAC_BIN" --self-test
    ;;
  --auth-fail-test)
    echo "==> AUTH FAILURE TEST: mismatched HMAC token must be rejected..."
    REAL_TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
    BAD_TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
    start_helper_and_wait "--mode synthetic-test" "$REAL_TOKEN"
    set +e
    printf "%s\n" "$BAD_TOKEN" | "$MAC_BIN" --synthetic-test --port "$PORT"
    MAC_RC=$?
    set -e
    wait_helper_exit
    if [ "$MAC_RC" -eq 0 ]; then
      echo "ERROR: bad token unexpectedly succeeded!"
      exit 1
    fi
    echo "==> Auth failure rejected cleanly (mac_rc=$MAC_RC)."
    ;;
  --synthetic-test)
    echo "==> Framed BRCA v1.1 authenticated USB transport test (synthetic 440Hz echo, NO cellular call)..."
    TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
    start_helper_and_wait "--mode synthetic-test" "$TOKEN"
    printf "%s\n" "$TOKEN" | "$MAC_BIN" --synthetic-test --port "$PORT"
    wait_helper_exit
    ;;
  --phase-a)
    echo "==> PHASE A: Live Mac mic -> BRCA -> Android helper (NO cellular uplink written)..."
    TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
    start_helper_and_wait "--mode phase-a" "$TOKEN"
    printf "%s\n" "$TOKEN" | "$MAC_BIN" --phase-a --port "$PORT" --duration 3
    wait_helper_exit
    ;;
  --phase-b)
    echo "==> PHASE B: Android synthetic 440Hz downlink -> BRCA -> Mac speakers (NO cellular call)..."
    TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
    start_helper_and_wait "--mode phase-b" "$TOKEN"
    printf "%s\n" "$TOKEN" | "$MAC_BIN" --phase-b --port "$PORT"
    wait_helper_exit
    ;;
  --phase-c)
    echo "==> PHASE C: Real SIM passive downlink -> BRCA -> Mac speakers (NO Mac mic transmitted)..."
    TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
    start_helper_and_wait "--mode passive" "$TOKEN"
    printf "%s\n" "$TOKEN" | "$MAC_BIN" --phase-c --port "$PORT" --duration 0
    wait_helper_exit
    ;;
  --live-duplex)
    echo "WARNING: --live-duplex routes Mac microphone audio into an active SIM call (10s max)."
    echo "Do NOT use on emergency numbers or without caller consent."
    printf "Type YES to confirm explicit consent: "
    read -r ANS
    if [ "$ANS" != "YES" ]; then
      echo "Aborted. Zero audio transmitted."
      exit 0
    fi
    TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
    start_helper_and_wait "--mode live-duplex --confirm-uplink" "$TOKEN"
    printf "%s\n" "$TOKEN" | "$MAC_BIN" --live-duplex --confirm-uplink --port "$PORT" --duration 10
    wait_helper_exit
    ;;
  *)
    echo "Usage: $0 [--self-test | --auth-fail-test | --synthetic-test | --phase-a | --phase-b | --phase-c | --live-duplex] [port]"
    exit 1
    ;;
esac
