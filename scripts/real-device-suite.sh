#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"

SERIAL="${1:-$(adb devices | awk 'NR>1 && $2=="device" {print $1; exit}')}"
if [ -z "$SERIAL" ]; then
  echo "ERROR: No authorized Android device connected over ADB."
  exit 1
fi

echo "==> Target Android Device: $SERIAL"
adb -s "$SERIAL" shell "getprop ro.product.model; getprop ro.build.version.release; getprop ro.miui.ui.version.name"

echo "==> Running Android instrumentation tests on real hardware..."
(cd "$ROOT_DIR/apps/android" && ./gradlew connectedDebugAndroidTest)

echo "==> Installing debug APK on $SERIAL (tap 'Install' on phone if MIUI prompts)..."
adb -s "$SERIAL" install -r "$ROOT_DIR/apps/android/app/build/outputs/apk/debug/app-debug.apk"

echo "==> Launching BridgeOS Android app & verifying ADB forward tunnel (:28183)..."
adb -s "$SERIAL" shell am start -n dev.bridgeos.app/.ui.MainActivity
sleep 3
adb -s "$SERIAL" forward tcp:28183 tcp:28183
adb -s "$SERIAL" reverse tcp:28184 tcp:28184

echo "==> Probing live scrcpy 5.2 video+audio capture..."
scrcpy --serial "$SERIAL" --no-window --max-size=720 --max-fps=30 --record=/tmp/bridgeos_hw_probe.mp4 --time-limit=2
ls -lh /tmp/bridgeos_hw_probe.mp4
rm -f /tmp/bridgeos_hw_probe.mp4

echo "==> Real-device hardware suite completed successfully."
