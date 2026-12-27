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

- Android initializes its baseline `ConnectivityManager` signature on service startup (`BridgeServerService`) and monitors `onAvailable`, `onLinkPropertiesChanged`, and `onLost` to detect Wi-Fi ↔ mobile data transitions without destroying active `PeerConnection` / `DataChannel` state, issuing `rtc.ice_restart` once Cloudflare signaling is re-established.
- Mac WebRTC triggers `restartIce()` (`createOffer({ iceRestart: true })`) on `iceConnectionState === "disconnected"`, handles host network/wake events (`handleHostNetworkChange`), queues early remote ICE candidates until `remoteDescription` is set, and prevents `RemotePresenceMonitor` from superseding an active `RemoteWebRtcController` signaling socket (`close code 4000`).

## Empirical Cross-Network Notes (Mac Wi-Fi ↔ Redmi Airtel 4G LTE)

- Deployed free-tier Cloudflare Worker: `https://bridgeos-signaling.survevinit56.workers.dev` (`freeTierCompatible: true`, `turnConfigured: false`, `RATE_LIMIT_MAX_PER_MIN: "300"`).
- **Direct STUN (`srflx (udp)`)** succeeded across Mac Home Wi-Fi (`192.168.0.100`) ↔ Redmi Airtel 4G LTE CGNAT (`100.70.64.36`), carrying live telemetry, Contacts (`250`), Recent Calls (`80`), SMS threads, Gallery thumbnails (`60–94`), full-res previews, Clipboard sync, and SHA-256 verified file download (`GooglePay_QR.png`), plus seamless live `CELLULAR -> WIFI -> CELLULAR` ICE restarts.
- **Carrier CGNAT / Symmetric NAT Reality**: Carrier LTE gateways occasionally rotate port mappings to Endpoint-Dependent (Symmetric) NAT behavior where free public STUN alone cannot punch through (`ICE: failed`). BridgeOS detects this honestly (`"Direct WebRTC P2P failed (Symmetric NAT or UDP-blocked Wi-Fi). Configure a self-hosted coturn or custom TURN relay in Settings"`) without imposing any paid TURN service.
