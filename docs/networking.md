# BridgeOS Networking & Cloudflare Free-Tier Design

## Connection Priority

1. **USB (`adb forward tcp:28183 tcp:28183`)**: Loopback WebSocket tunnel over USB. Requires USB Debugging enabled on Android; never exposes ADB to the network.
2. **LAN (`ws://<phone-ip>:28183/bridge`)**: Direct Wi-Fi WebSocket + UDP broadcast discovery (`:28185`).
3. **Remote WebRTC (`wss://<worker>/rooms/<roomId>/ws`)**: Cross-network discovery & ICE negotiation via Cloudflare Worker + SQLite Durable Objects.

## Cloudflare Free-Tier Verification & Cost Constraint

BridgeOS uses **Workers Free Plan** features that require **no paid subscription and no billing activation**:
- **SQLite-backed Durable Objects** (`new_sqlite_classes = ["BridgeSignalingDO"]`): Free Plan supports up to 100,000 requests/day, 13,000 GB-s/day compute duration, 5M SQL rows read/day, 100k SQL rows written/day, and 5 GB SQLite storage.
- **WebSocket Hibernation API**: `ctx.acceptWebSocket()` allows idle signaling connections to hibernate without consuming the 13,000 GB-s/day active duration budget.
- **No paid Cloudflare Calls/TURN**: Public STUN (`stun:stun.cloudflare.com:3478`, `stun:stun.l.google.com:19302`) is used by default. If two networks have symmetric NAT / carrier-grade NAT that blocks direct WebRTC UDP, users can configure their own self-hosted `coturn` or third-party TURN credentials in **Settings** (or via `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL` Worker env vars).

## Network Switching & Recovery

- Android registers `ConnectivityManager.NetworkCallback` to detect Wi-Fi ↔ mobile data transitions and re-establishes signaling WebSockets automatically.
- Mac WebRTC triggers `restartIce()` on `iceConnectionState === "disconnected"`.
