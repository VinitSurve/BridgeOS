# Changelog

## v1.0.0 — 2026-12-26

### Added
- Monorepo with `@bridgeos/shared-types`, `@bridgeos/crypto`, and `@bridgeos/protocol` (`v1`).
- Cloudflare Workers + SQLite Durable Object (`BridgeSignalingDO`) using WebSocket Hibernation API (free-tier compatible, zero content storage).
- macOS Tauri 2 + React + TypeScript + Rust desktop app with macOS Keychain identity, ADB USB tunnel, LAN discovery, `scrcpy` mirroring, WebRTC remote mirroring, chunked SHA-256 file transfers, gallery, notifications, clipboard, contacts, SMS, and SIM call control.
- Native Kotlin + Jetpack Compose Android app with `AndroidKeyStore` ECDSA P-256 identity, `EncryptedSharedPreferences`, ZXing QR pairing, `BridgeServerService`, `StorageMediaProvider`, `BridgeNotificationListener`, `BridgeAccessibilityService`, `BridgeInCallService`, and `RemoteMirrorManager`.
- Automated unit, integration, security, and CI workflows.
