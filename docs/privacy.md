# BridgeOS Privacy Policy & Data Handling

## Zero Content Cloud Storage

BridgeOS is peer-to-peer by design. **Cloudflare Workers and Durable Objects NEVER receive or store:**
- Personal files, photos, or videos
- SMS messages or contacts
- Call logs or call audio
- Notification contents
- Clipboard text
- Screen-mirroring video frames

## Distinction Between Data Categories

1. **No Intentional Content Storage**: All files, gallery media, SMS, notifications, and screen frames travel directly between your paired Mac and Android device over USB, LAN, or encrypted WebRTC DTLS-SRTP.
2. **Temporary Connection Processing**: When devices are on different networks, the Cloudflare Worker `BridgeSignalingDO` temporarily relays signed WebRTC SDP offers/answers, ICE candidates, and device authentication handshakes between WebSocket connections in the same room. Disallowed message kinds (such as file chunks) are rejected at the edge.
3. **Operational Metadata & Provider Retention**: The SQLite-backed Durable Object stores only ephemeral `device_id`, `public_key_spki_b64`, `revoked` flag, `registered_at`, and `expires_at` (max 24h TTL, purged automatically via Durable Object `alarm()`). Standard Cloudflare Workers network edge logs may apply per Cloudflare's platform terms while traversing the edge.

## Local Privacy Controls

- **Notifications**: Forwarded transiently in memory; dismissed notifications are removed immediately.
- **Clipboard**: Explicit enable/disable toggle; Android 13+ `EXTRA_IS_SENSITIVE` clipboard items are masked on Mac and not written blindly to history.
- **Audit Logs**: Security events (`pairing_completed`, `replay_blocked`, `device_revoked`, `emergency_disconnect`) log event metadata only—never file contents, SMS bodies, or clipboard strings.
