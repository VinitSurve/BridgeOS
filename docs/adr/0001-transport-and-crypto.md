# ADR 0001: Cross-Platform Transport & Cryptographic Identity

## Status
Accepted

## Context
BridgeOS connects three runtimes: Rust + TypeScript (macOS Tauri), Kotlin (Android), and Cloudflare Workers (Edge signaling). All three must sign, verify, and exchange messages without vendor lock-in or paid cloud storage.

## Decision
1. Use **ECDSA P-256 (`secp256r1`)** with **SHA-256**, **X.509 SPKI** public keys, and **IEEE P1363 64-byte `(r || s)`** signatures over **Canonical JSON**. This runs natively in `AndroidKeyStore` hardware TEE, macOS Keychain + Rust `p256`, Browser WebCrypto, and Cloudflare Workers.
2. Prioritize transports in order: **USB (`adb forward` localhost WebSocket)** → **LAN (`ws://<ip>:28183`)** → **Cloudflare Worker WebSocket Signaling + Direct WebRTC** → **User-configured TURN**.
