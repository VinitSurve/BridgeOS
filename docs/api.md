# BridgeOS Protocol API (`v1`)

All control messages use a signed JSON envelope:

```json
{
  "v": 1,
  "id": "base64-id",
  "type": "files.list_req",
  "senderId": "mac-uuid",
  "targetId": "android-uuid",
  "timestamp": 1735200000000,
  "nonce": "base64-18-bytes",
  "payload": {},
  "signatureB64": "base64-64-byte-ecdsa-p256-ieee-p1363"
}
```

## Message Types

- **Pairing & Session**: `pair.qr_offer`, `pair.accept`, `pair.confirm`, `auth.challenge`, `auth.response`, `auth.ok`, `auth.reject`, `session.revoke`, `session.ping`, `session.pong`
- **Telemetry**: `device.telemetry`
- **Files & Media**: `files.list_req`, `files.list_res`, `files.mkdir_req`, `files.rename_req`, `files.delete_req`, `files.op_res`, `files.transfer_init`, `files.transfer_ack`, `files.transfer_chunk`, `files.transfer_complete`, `files.transfer_control`, `media.gallery_req`, `media.gallery_res`
- **Notifications & Clipboard**: `notifications.snapshot`, `notifications.event`, `notifications.dismiss_req`, `clipboard.sync`
- **Contacts, SMS, Calls**: `contacts.list_req`, `contacts.list_res`, `sms.threads_req`, `sms.threads_res`, `sms.messages_req`, `sms.messages_res`, `sms.send_req`, `sms.send_res`, `calls.logs_req`, `calls.logs_res`, `calls.status`, `calls.action_req`, `calls.action_res`
- **Mirroring & WebRTC Signaling**: `mirror.start_req`, `mirror.stop_req`, `mirror.status`, `mirror.input_event`, `rtc.offer`, `rtc.answer`, `rtc.ice_candidate`, `rtc.ice_restart`
