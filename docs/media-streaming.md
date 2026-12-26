# BridgeOS Media, File Transfers & Screen Mirroring

## File Browser & Integrity

- Uses `Environment.getExternalStorageDirectory()` / `MediaStore` / `ContentResolver` without requiring `MANAGE_EXTERNAL_STORAGE`.
- Chunked transfers (`MAX_FILE_CHUNK_BYTES = 256 KB`) track offset and chunk count so interrupted large transfers can be resumed or retried.
- Every transfer computes and verifies a full-file **SHA-256** digest before marking status `completed`.

## Local Screen Mirroring (`scrcpy`)

- Powered by unmodified upstream `scrcpy` (Apache-2.0) launched as a managed child process from Rust (`ScrcpyManager`) — never via raw Terminal windows.
- Supports USB (`--serial`) and local wireless (`--tcpip`), configurable resolution (`--max-size`), FPS (`--max-fps`), bitrate (`--video-bit-rate`), audio forwarding (`--no-audio` toggle), fullscreen, and stay-awake.

## Remote Screen Mirroring (`MediaProjection` + WebRTC)

- Android requests explicit user consent via `MediaProjectionManager.createScreenCaptureIntent()` and runs inside a declared `foregroundServiceType="mediaProjection"` service (Android 14+ compliant).
- Hardware-accelerated H.264/VP8 encoding via `DefaultVideoEncoderFactory` + `ScreenCapturerAndroid`.
- Mac renders the `MediaStream` track in hardware-decoded `<video>` and sends normalized pointer/scroll/nav/key events over the authenticated `bridge-control` DataChannel to `BridgeAccessibilityService`.
