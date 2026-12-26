# Android System Integration & Permissions

BridgeOS targets Android 8.0+ (minSdk 26, targetSdk 34) and is verified on Redmi 10 Prime (Android 13, MIUI 14).

## Permissions & Play-Compliant Boundaries

- **Media (`READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `READ_MEDIA_AUDIO`)**: Grants access to shared photos, videos, and audio without requesting broad `MANAGE_EXTERNAL_STORAGE`.
- **Notifications (`NotificationListenerService`)**: Requires manual toggle in Android Settings → Notification access. Gracefully handles revocation.
- **Remote Control (`AccessibilityService`)**: Requires manual toggle in Settings → Accessibility. Restricted strictly to active authenticated mirroring sessions (`remoteSessionAuthorized = true`).
- **Screen Capture (`MediaProjection`)**: Prompts the user on every remote mirror session start; uses `FOREGROUND_SERVICE_MEDIA_PROJECTION`.
- **Contacts, Call Log, SMS (`READ_CONTACTS`, `READ_CALL_LOG`, `READ_SMS`, `SEND_SMS`)**: Runtime-requested; features degrade cleanly with explicit status messages if denied.
- **MIUI/HyperOS Battery Restrictions**: Android settings prompt helps users disable MIUI background throttling (`ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`) so background WebSocket/signaling stays responsive.
