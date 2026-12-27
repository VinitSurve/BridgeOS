# Android System Integration & Permissions

BridgeOS targets Android 8.0+ (minSdk 26, targetSdk 34) and is verified on Redmi 10 Prime (Android 13, MIUI 14).

## Permissions & Play-Compliant Boundaries

- **Media (`READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `READ_MEDIA_AUDIO`)**: Grants access to shared photos, videos, and audio without requesting broad `MANAGE_EXTERNAL_STORAGE`.
- **Notifications (`NotificationListenerService`)**: Requires manual toggle in Android Settings → Notification access. Gracefully handles revocation.
- **Remote Control (`AccessibilityService`)**: Requires manual toggle in Android Settings → Accessibility → Downloaded apps → BridgeOS. Strictly gated behind authenticated Mac sessions and active `MediaProjection` capture (`remoteSessionAuthorized = true`). Supports tap, drag, scroll gestures, `Back` / `Home` / `Recents` / `Notifications` / `Power`, and keyboard text input (`isShowingHintText` aware). On Android 13+ / MIUI 14 sideloads, users must first open App Info (`App Info (MIUI Restricted)` button in BridgeOS) → `⋮` → **Allow restricted settings** before Android lets Accessibility access be toggled on.
- **Screen Capture (`MediaProjection`)**: Prompts the user via `MediaProjectionManager.createScreenCaptureIntent()` on mirror start; promotes `BridgeServerService` with `FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION` right before acquiring `MediaProjection`, handles dynamic portrait/landscape `DisplayManager` rotation changes, and tears down capture + `remoteSessionAuthorized` immediately on stop or socket close.
- **Contacts, Call Log, SMS (`READ_CONTACTS`, `READ_CALL_LOG`, `READ_SMS`, `SEND_SMS`)**: Runtime-requested; features degrade cleanly with explicit status messages if denied.
- **MIUI/HyperOS Battery Restrictions**: Android settings prompt helps users disable MIUI background throttling (`ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`) so background WebSocket/signaling stays responsive.
