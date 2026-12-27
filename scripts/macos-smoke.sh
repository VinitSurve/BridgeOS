#!/usr/bin/env bash
set -euo pipefail

APP_BUNDLE="$(cd "$(dirname "$0")/.." && pwd)/apps/desktop/src-tauri/target/release/bundle/macos/BridgeOS.app"
BIN="$APP_BUNDLE/Contents/MacOS/bridgeos-desktop"

if [ ! -x "$BIN" ]; then
  echo "ERROR: BridgeOS.app binary not found at $BIN"
  exit 1
fi

pkill -f bridgeos-desktop 2>/dev/null || true
sleep 1

BEFORE_CRASH_COUNT=$( (ls -1 "$HOME/Library/Logs/DiagnosticReports/"*bridgeos* 2>/dev/null || true) | wc -l | tr -d ' ')

echo "==> 1. Direct Terminal startup check..."
"$BIN" >/tmp/bridgeos_smoke_1.log 2>&1 &
PID1=$!
sleep 4
ps -p "$PID1" -o pid,state,comm
lsof -nP -p "$PID1" | grep -E "28184|28185"
kill "$PID1" 2>/dev/null || true
wait "$PID1" 2>/dev/null || true

echo "==> 2. LaunchServices open -n startup check..."
open -n "$APP_BUNDLE"
sleep 4
PID2=$(pgrep -n -f bridgeos-desktop)
ps -p "$PID2" -o pid,state,comm
lsof -nP -p "$PID2" | grep -E "28184|28185"
kill "$PID2" 2>/dev/null || true
sleep 1

echo "==> 3. Finder AppleEvent startup check..."
osascript -e "tell application \"Finder\" to open POSIX file \"$APP_BUNDLE\""
sleep 4
PID3=$(pgrep -n -f bridgeos-desktop)
ps -p "$PID3" -o pid,state,comm
lsof -nP -p "$PID3" | grep -E "28184|28185"

AFTER_CRASH_COUNT=$( (ls -1 "$HOME/Library/Logs/DiagnosticReports/"*bridgeos* 2>/dev/null || true) | wc -l | tr -d ' ')
if [ "$AFTER_CRASH_COUNT" -gt "$BEFORE_CRASH_COUNT" ]; then
  echo "ERROR: New crash report detected ($BEFORE_CRASH_COUNT -> $AFTER_CRASH_COUNT)"
  exit 1
fi

echo "==> macOS startup smoke passed across all 3 launch methods (PID $PID3 still running, 0 crashes)."
