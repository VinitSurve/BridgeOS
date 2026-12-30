export type PlatformType = "macos" | "android";

export type TransportMode = "usb" | "lan" | "webrtc_direct" | "webrtc_turn" | "disconnected";

export type ConnectionQuality = "excellent" | "good" | "fair" | "poor" | "offline";

export interface DeviceIdentity {
  deviceId: string;
  deviceName: string;
  platform: PlatformType;
  model: string;
  osVersion: string;
  appVersion: string;
  publicKeySpkiB64: string;
  fingerprint: string;
}

export interface PairedDeviceRecord {
  deviceId: string;
  deviceName: string;
  platform: PlatformType;
  model: string;
  osVersion: string;
  publicKeySpkiB64: string;
  fingerprint: string;
  pairedAt: number;
  lastSeenAt: number;
  revoked: boolean;
  preferredTransport?: TransportMode;
  lastKnownLanHost?: string;
  lastKnownLanPort?: number;
}

export interface PairingQrPayload {
  v: number;
  deviceId: string;
  deviceName: string;
  platform: PlatformType;
  model: string;
  osVersion: string;
  publicKeySpkiB64: string;
  ephemeralPubKeyB64: string;
  challengeNonce: string;
  expiresAt: number;
  lanEndpoints: Array<{ host: string; port: number }>;
  signalingUrl?: string;
  signatureB64: string;
}

export interface DeviceTelemetry {
  batteryPercent: number;
  isCharging: boolean;
  storageTotalBytes: number;
  storageUsedBytes: number;
  storageFreeBytes: number;
  wifiSsid?: string;
  networkType: "wifi" | "cellular" | "ethernet" | "unknown";
  signalDbm?: number;
  ipAddress?: string;
  activeTransport: TransportMode;
  accessibilityEnabled?: boolean;
  dialerRoleHeld?: boolean;
  rttMs?: number;
  updatedAt: number;
}

export interface FileEntry {
  id: string;
  name: string;
  path: string;
  parentPath: string;
  isDirectory: boolean;
  sizeBytes: number;
  mimeType: string;
  modifiedAt: number;
  childCount?: number;
  contentUri?: string;
  sha256?: string;
}

export interface MediaItem {
  id: string;
  name: string;
  albumName: string;
  albumId: string;
  mediaType: "image" | "video";
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
  durationMs?: number;
  takenAt: number;
  contentUri: string;
  thumbnailB64?: string;
}

export type TransferDirection = "upload" | "download";

export type TransferStatus =
  | "queued"
  | "active"
  | "paused"
  | "verifying"
  | "completed"
  | "failed"
  | "cancelled";

export interface FileTransferState {
  transferId: string;
  direction: TransferDirection;
  fileName: string;
  remotePath: string;
  localPath: string;
  totalBytes: number;
  transferredBytes: number;
  chunkSize: number;
  completedChunks: number;
  totalChunks: number;
  sha256Expected?: string;
  sha256Actual?: string;
  status: TransferStatus;
  errorMessage?: string;
  bytesPerSecond: number;
  startedAt: number;
  updatedAt: number;
}

export interface AndroidNotificationItem {
  key: string;
  packageName: string;
  appName: string;
  title: string;
  text: string;
  postedAt: number;
  isOngoing: boolean;
  canDismiss: boolean;
  category?: string;
}

export interface ContactRecord {
  id: string;
  displayName: string;
  phoneNumbers: Array<{ number: string; typeLabel: string }>;
  emails?: string[];
  accountType?: string;
  accountName?: string;
  sourceLabel?: string;
  starred: boolean;
}

export interface ContactAccountSummary {
  sourceLabel: string;
  accountType: string;
  accountName: string;
  count: number;
}

export interface ContactSyncStatus {
  syncId: string;
  state: "idle" | "syncing" | "complete" | "error";
  totalFound: number;
  totalRawContacts?: number;
  received: number;
  batchesReceived: number;
  totalBatches: number;
  accounts: ContactAccountSummary[];
  error?: string;
}

export interface SmsThread {
  threadId: string;
  address: string;
  contactName?: string;
  snippet: string;
  timestamp: number;
  unreadCount: number;
}

export interface SmsMessage {
  id: string;
  threadId: string;
  address: string;
  body: string;
  timestamp: number;
  direction: "incoming" | "outgoing";
  status: "received" | "sent" | "sending" | "failed";
}

export type CallDirection = "incoming" | "outgoing" | "missed" | "rejected";

export type CallSessionState =
  | "idle"
  | "ringing_incoming"
  | "dialing"
  | "active"
  | "holding"
  | "disconnected";

export type CallAudioRoute = "earpiece" | "speaker" | "bluetooth" | "wired_headset";

export interface CallLogEntry {
  id: string;
  number: string;
  contactName?: string;
  direction: CallDirection;
  timestamp: number;
  durationSec: number;
}

export interface ActiveCallStatus {
  callId: string;
  number: string;
  contactName?: string;
  state: CallSessionState;
  isMuted: boolean;
  audioRoute: CallAudioRoute;
  startedAt: number;
  connectedAt?: number;
  dialerRoleHeld?: boolean;
  capabilitySource?: "incall_service" | "telecom_fallback";
  cellularAudioSupportedOnMac: boolean;
  cellularAudioNote: string;
}

export type CallAudioBridgeState =
  | "idle"
  | "starting"
  | "active"
  | "muted"
  | "error"
  | "unavailable";

export interface CallAudioBridgeStatus {
  state: CallAudioBridgeState;
  mode: "passive" | "live-duplex";
  transport: "adb_brca" | "webrtc_pcm" | "none";
  micTransmitting: boolean;
  speakerReceiving: boolean;
  txSent: number;
  rxFrames: number;
  txDrop: number;
  rxDrop: number;
  seqGaps: number;
  pingRttMs?: number;
  reason?: string;
  experimentalElevatedMode: boolean;
}

export interface RemoteIceDiagnostics {
  iceConnectionState: string;
  connectionState: string;
  dataChannelState: string;
  candidateType?: string;
  transportProtocol?: string;
  turnConfigured: boolean;
  lastError?: string;
}

export interface MirrorConfig {
  mode: "scrcpy_usb" | "scrcpy_wifi" | "webrtc_remote";
  maxSize: number;
  maxFps: number;
  bitRateBps: number;
  forwardAudio: boolean;
  fullscreen: boolean;
  stayAwake: boolean;
}

export interface MirrorDiagnostics {
  running: boolean;
  mode: MirrorConfig["mode"];
  width: number;
  height: number;
  fps: number;
  latencyMs: number;
  bitrateBps: number;
  packetLossPct: number;
  framesDropped: number;
  encoderName?: string;
}

export interface ClipboardItem {
  id: string;
  text: string;
  sourceDeviceId: string;
  timestamp: number;
  sha256: string;
  byteLength: number;
  isSensitive: boolean;
}

export interface IceServerConfig {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface AuditLogEntry {
  id: string;
  timestamp: number;
  eventType:
    | "pairing_started"
    | "pairing_completed"
    | "pairing_failed"
    | "device_revoked"
    | "session_authenticated"
    | "session_rejected"
    | "replay_blocked"
    | "file_transfer_started"
    | "file_transfer_verified"
    | "file_delete"
    | "mirror_started"
    | "mirror_stopped"
    | "emergency_disconnect"
    | "call_action";
  deviceId?: string;
  transport?: TransportMode;
  outcome: "allow" | "deny" | "info";
  summary: string;
}
