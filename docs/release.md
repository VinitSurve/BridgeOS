# BridgeOS Release & Installation Guide

## Prerequisites

- **macOS**: Apple Silicon or Intel Mac running macOS 13.0+. Install `scrcpy` and `adb` for local mirroring & USB bridge:
  ```bash
  brew install scrcpy android-platform-tools
  ```
- **Android**: Android 8.0+ (API 26+). Enable **Developer Options → USB Debugging** for USB mode.

## Building from Source

```bash
# 1. Install workspace dependencies & build shared packages + desktop UI
pnpm install
pnpm build

# 2. Build macOS Desktop App (.app & .dmg)
pnpm --filter @bridgeos/desktop tauri build

# 3. Build Android APK
cd apps/android && ./gradlew assembleDebug assembleRelease

# 4. Deploy Cloudflare Signaling Worker (Free Plan, optional for cross-network mode)
cd cloud/worker && npx wrangler login && npx wrangler deploy
```

## Troubleshooting

- **USB device not detected**: Run `adb devices -l` and accept the RSA debugging prompt on Android.
- **MIUI kills background service**: Tap *Disable MIUI/Android Battery Restrictions* inside BridgeOS Android and lock BridgeOS in Recents if needed.
- **Remote WebRTC fails on college Wi-Fi / symmetric NAT**: Configure a self-hosted `coturn` URL + credentials in **Settings → Optional Custom TURN**.
