# BridgeOS Architecture

BridgeOS is a transport-independent, cryptographically authenticated companion ecosystem connecting Android smartphones to macOS computers.

## Monorepo Components

- `apps/desktop`: Tauri 2 + React + TypeScript + Rust macOS application (`dev.bridgeos.desktop`).
  - Uses macOS Keychain (`keyring` crate) for ECDSA P-256 identity storage.
  - Manages local USB (`adb forward`/`reverse`), LAN WebSocket + UDP discovery, and `scrcpy` local screen mirroring.
  - Uses Chromium WebRTC + WebCrypto inside Tauri WebView for cross-network remote MediaProjection streaming and DataChannels.
- `apps/android`: Native Kotlin + Jetpack Compose Android application (`dev.bridgeos.app`).
  - Uses `AndroidKeyStore` ECDSA P-256 keys and `EncryptedSharedPreferences` for device trust.
  - Runs `BridgeServerService` foreground service (`connectedDevice|dataSync|mediaProjection`) for local WebSocket bridge (`:27183`), LAN discovery beacons (`:27185`), and remote WebRTC (`stream-webrtc-android`).
  - Integrates `MediaStore`, `ContentResolver`, `NotificationListenerService`, `AccessibilityService`, `ClipboardManager`, `ContactsContract`, `SmsManager`, `TelecomManager`, and `InCallService`.
- `packages/shared-types`, `packages/crypto`, `packages/protocol`: Shared TypeScript contracts, WebCrypto ECDSA P-256/ECDH/HKDF/AES-GCM primitives, canonical JSON signing, replay guard, and path traversal sanitization.
- `cloud/worker`: Cloudflare Worker + SQLite-backed Durable Object (`BridgeSignalingDO`) using the WebSocket Hibernation API for free-tier remote WebRTC signaling.

## Transport Hierarchy

1. **USB Tunnel (`adb forward`)**: Lowest latency (<100 ms with scrcpy), zero Wi-Fi dependency, no ADB exposed externally.
2. **Local Wi-Fi (`ws://<android-ip>:27183/bridge`)**: Direct LAN WebSocket + UDP discovery + `scrcpy --tcpip` option.
3. **Cloudflare Signaling + Direct WebRTC**: Free-tier Worker + public STUN (`stun.cloudflare.com:3478`, `stun.l.google.com:19302`) for NAT traversal across different networks (e.g., college Wi-Fi ↔ mobile data).
4. **Optional User-Configured TURN**: Self-hosted `coturn` or user-supplied TURN server if symmetric NAT blocks direct peer-to-peer UDP.
