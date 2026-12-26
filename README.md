# BridgeOS

> **Your Android phone. Your Mac. One connected experience.**

BridgeOS is a complete, open-source, cryptographically authenticated Android-to-macOS companion ecosystem built with Tauri 2 (React + TypeScript + Rust), native Kotlin + Jetpack Compose, WebRTC, `scrcpy`, and free-tier Cloudflare Workers Durable Objects.

## Key Capabilities

- **Multi-Transport Connectivity**: USB (`adb forward`), Local Wi-Fi (LAN WebSocket + UDP discovery), and Cross-Network Remote (Cloudflare Workers SQLite Durable Objects + WebRTC P2P + optional user-configured TURN).
- **Zero Cloud Content Storage**: Cloudflare is used strictly for ephemeral WebRTC signaling; files, photos, videos, SMS, notifications, and screen frames travel peer-to-peer.
- **Cryptographic Security**: ECDSA P-256 identity in macOS Keychain & `AndroidKeyStore`, signed QR pairing, replay protection (`ReplayGuard`), SHA-256 file verification, device revocation, and Emergency Disconnect.
- **Screen Mirroring**: Managed local USB/Wi-Fi `scrcpy` integration + remote WebRTC `MediaProjection` + `AccessibilityService` mouse/keyboard control.
- **Files & Media Gallery**: Remote storage browser, MediaStore photo/video gallery with thumbnails, chunked resumable transfers, and SHA-256 integrity validation.
- **Phone, Notifications & Clipboard**: Live Android notifications with dismiss, authenticated clipboard sync, Contacts, SMS, Call Logs, and Android `TelecomManager` / `InCallService` SIM call control (with honest cellular call audio boundary reporting).

## Repository Structure

```text
BridgeOS/
├── apps/
│   ├── desktop/          # Tauri 2 + React + TypeScript + Rust macOS app
│   └── android/          # Native Kotlin + Jetpack Compose Android app
├── packages/
│   ├── shared-types/     # Shared TypeScript domain contracts
│   ├── crypto/           # WebCrypto ECDSA P-256, ECDH, HKDF, AES-GCM, ReplayGuard
│   └── protocol/         # Versioned v1 envelope validation & path sanitization
├── cloud/
│   └── worker/           # Cloudflare Worker + SQLite Durable Object signaling
├── docs/                 # Architecture, security, privacy, threat model, testing, release
└── .github/workflows/    # CI & release pipelines
```

## Quick Start

```bash
pnpm install
pnpm build
pnpm test
```

See [docs/release.md](docs/release.md) for macOS `.app`/`.dmg`, Android APK, and Cloudflare Worker setup instructions.
