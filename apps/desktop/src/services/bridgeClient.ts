import {
  canonicalJson,
  randomNonceB64,
  sha256Hex,
} from "@bridgeos/crypto";
import { PROTOCOL_VERSION, sanitizeRemotePath } from "@bridgeos/protocol";
import type {
  ActiveCallStatus,
  AndroidNotificationItem,
  AuditLogEntry,
  CallAudioRoute,
  CallLogEntry,
  ClipboardItem,
  ContactRecord,
  DeviceIdentity,
  DeviceTelemetry,
  FileEntry,
  FileTransferState,
  IceServerConfig,
  MediaItem,
  MirrorConfig,
  MirrorDiagnostics,
  PairedDeviceRecord,
  SmsMessage,
  SmsThread,
  TransportMode,
} from "@bridgeos/shared-types";

export interface AdbDeviceInfo {
  serial: string;
  state: string;
  model?: string;
  device?: string;
  product?: string;
  transportId?: string;
}

export interface DiscoveredLanDevice {
  deviceId: string;
  deviceName: string;
  model: string;
  host: string;
  port: number;
  fingerprint: string;
  discoveredAt: number;
}

export type ScrcpySessionState = "stopped" | "connecting" | "streaming" | "error";

export interface ScrcpyStatus {
  running: boolean;
  sessionState: ScrcpySessionState;
  adbConnected: boolean;
  videoStreamActive: boolean;
  inputActive: boolean;
  multitouchSupported: boolean;
  framesReceived: number;
  scrcpyAvailable: boolean;
  scrcpyPath?: string | null;
  adbAvailable: boolean;
  adbPath?: string | null;
  pid?: number | null;
  mode?: string | null;
  fps?: number | null;
  throughputKbps?: number | null;
  framesSkipped?: number | null;
  resolution?: string | null;
  inputMode?: string | null;
  decoderInfo?: string | null;
  cpuPercent?: number | null;
  memoryMb?: number | null;
  stayAwakeSupported: boolean;
  stayAwakeWarning?: string | null;
  lastLogs: string[];
  lastError?: string | null;
}

export type ScrcpyInputEvent =
  | { kind: "touch"; action: "down" | "move" | "up"; normX: number; normY: number }
  | {
      kind: "multi_touch";
      active1: boolean;
      normX1: number;
      normY1: number;
      active2: boolean;
      normX2: number;
      normY2: number;
    }
  | { kind: "wheel"; deltaY: number }
  | {
      kind: "key";
      code: string;
      key: string;
      shift?: boolean;
      ctrl?: boolean;
      alt?: boolean;
      meta?: boolean;
    }
  | { kind: "text"; text: string }
  | { kind: "nav"; button: "home" | "back" | "recents" | "notifications" | "power" }
  | { kind: "batch"; events: ScrcpyInputEvent[] };

export function formatTelemetryMetric(
  value: number | string | null | undefined,
  suffix = "",
  fallback = "N/A",
): string {
  if (value === null || value === undefined || value === "") {
    return fallback;
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    return fallback;
  }
  return suffix ? `${value} ${suffix}` : String(value);
}

export interface PairingQrOffer {
  v: number;
  deviceId: string;
  deviceName: string;
  platform: string;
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

export type SessionAuthState = "unauthenticated" | "authenticating" | "authenticated" | "error";

export function isAuthenticatedSession(
  transportMode: TransportMode,
  authState: SessionAuthState,
): boolean {
  return transportMode !== "disconnected" && authState === "authenticated";
}

export interface BridgeSettings {
  signalingUrl: string;
  customTurnUrls: string;
  customTurnUsername: string;
  customTurnCredential: string;
  clipboardSyncEnabled: boolean;
  notificationsEnabled: boolean;
  appearance: "system" | "light" | "dark";
  autoReconnect: boolean;
}

export const DEFAULT_SIGNALING_URL = "https://bridgeos-signaling.survevinit56.workers.dev";

export const DEFAULT_BRIDGE_SETTINGS: BridgeSettings = {
  signalingUrl: DEFAULT_SIGNALING_URL,
  customTurnUrls: "",
  customTurnUsername: "",
  customTurnCredential: "",
  clipboardSyncEnabled: true,
  notificationsEnabled: true,
  appearance: "system",
  autoReconnect: true,
};

export async function computeSignalingRoomId(deviceIdA: string, deviceIdB: string): Promise<string> {
  const joined = [deviceIdA, deviceIdB].sort().join(":");
  const digest = await sha256Hex(joined);
  return digest.slice(0, 32);
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriRuntime()) {
    throw new Error(`Tauri native runtime unavailable for command: ${cmd}`);
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export class RemoteWebRtcController {
  private pc: RTCPeerConnection | null = null;
  private controlChannel: RTCDataChannel | null = null;
  private signalWs: WebSocket | null = null;
  private onControlMessage: (msg: string) => void;
  private onRemoteStream: (stream: MediaStream | null) => void;
  private onStateChange: (mode: TransportMode, error?: string) => void;
  private signalingUrl = "";
  private roomId = "";
  private localDeviceId = "";
  private targetDeviceId = "";
  private signFn: (canonical: string) => Promise<string>;
  private publicKeySpkiB64 = "";

  constructor(opts: {
    onControlMessage: (msg: string) => void;
    onRemoteStream: (stream: MediaStream | null) => void;
    onStateChange: (mode: TransportMode, error?: string) => void;
    signFn: (canonical: string) => Promise<string>;
  }) {
    this.onControlMessage = opts.onControlMessage;
    this.onRemoteStream = opts.onRemoteStream;
    this.onStateChange = opts.onStateChange;
    this.signFn = opts.signFn;
  }

  async connect(params: {
    signalingUrl: string;
    roomId: string;
    localDeviceId: string;
    targetDeviceId: string;
    publicKeySpkiB64: string;
    customTurn?: { urls: string; username: string; credential: string };
  }): Promise<void> {
    this.close();
    this.signalingUrl = params.signalingUrl.replace(/\/$/, "");
    this.roomId = params.roomId;
    this.localDeviceId = params.localDeviceId;
    this.targetDeviceId = params.targetDeviceId;
    this.publicKeySpkiB64 = params.publicKeySpkiB64;

    const iceServers: IceServerConfig[] = [
      { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] },
    ];
    try {
      const resp = await fetch(`${this.signalingUrl}/ice-config`);
      if (resp.ok) {
        const data = (await resp.json()) as { iceServers?: IceServerConfig[] };
        if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
          iceServers.splice(0, iceServers.length, ...data.iceServers);
        }
      }
    } catch {
      // Fallback to public STUN list above
    }

    if (
      params.customTurn?.urls &&
      params.customTurn.username &&
      params.customTurn.credential
    ) {
      iceServers.push({
        urls: params.customTurn.urls.split(",").map((s) => s.trim()).filter(Boolean),
        username: params.customTurn.username,
        credential: params.customTurn.credential,
      });
    }

    const wsUrl = this.signalingUrl.replace(/^http/, "ws") + `/rooms/${this.roomId}/ws`;
    this.signalWs = new WebSocket(wsUrl);

    this.pc = new RTCPeerConnection({ iceServers: iceServers as RTCIceServer[] });
    this.controlChannel = this.pc.createDataChannel("bridge-control", { ordered: true });
    this.wireDataChannel(this.controlChannel);

    this.pc.ondatachannel = (ev) => {
      if (ev.channel.label === "bridge-control") {
        this.controlChannel = ev.channel;
        this.wireDataChannel(ev.channel);
      }
    };

    this.pc.ontrack = (ev) => {
      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      this.onRemoteStream(stream);
    };

    this.pc.onicecandidate = async (ev) => {
      if (ev.candidate) {
        await this.sendSignal("relay", {
          kind: "rtc.ice_candidate",
          candidate: ev.candidate.toJSON(),
        });
      }
    };

    this.pc.oniceconnectionstatechange = () => {
      const st = this.pc?.iceConnectionState;
      if (st === "connected" || st === "completed") {
        this.detectCandidateMode().then((mode) => this.onStateChange(mode));
      } else if (st === "failed") {
        this.onStateChange(
          "disconnected",
          "Direct WebRTC P2P failed (symmetric NAT). Configure a self-hosted or custom TURN server in Settings.",
        );
      } else if (st === "disconnected") {
        this.pc?.restartIce();
      }
    };

    this.signalWs.onopen = async () => {
      await this.sendSignal("register", { role: "desktop" }, true);
    };

    this.signalWs.onmessage = async (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          type: string;
          otherPeers?: string[];
          deviceId?: string;
          payload?: { kind?: string; sdp?: string; candidate?: RTCIceCandidateInit };
          code?: string;
        };
        if (msg.type === "error") {
          this.onStateChange("disconnected", `Signaling error: ${msg.code ?? "unknown"}`);
          return;
        }
        if (msg.type === "registered") {
          if (Array.isArray(msg.otherPeers) && msg.otherPeers.includes(this.targetDeviceId)) {
            await this.createAndSendOffer();
          }
          return;
        }
        if (msg.type === "peer_online" && msg.deviceId === this.targetDeviceId) {
          await this.createAndSendOffer();
          return;
        }
        if (msg.type === "relayed" && msg.payload && this.pc) {
          if (msg.payload.kind === "rtc.ready") {
            await this.createAndSendOffer();
          } else if (msg.payload.kind === "rtc.answer" && msg.payload.sdp) {
            if (this.pc.signalingState === "have-local-offer") {
              await this.pc.setRemoteDescription({ type: "answer", sdp: msg.payload.sdp });
            }
          } else if (msg.payload.kind === "rtc.offer" && msg.payload.sdp) {
            await this.pc.setRemoteDescription({ type: "offer", sdp: msg.payload.sdp });
            const answer = await this.pc.createAnswer();
            await this.pc.setLocalDescription(answer);
            await this.sendSignal("relay", { kind: "rtc.answer", sdp: answer.sdp });
          } else if (msg.payload.kind === "rtc.ice_candidate" && msg.payload.candidate) {
            await this.pc.addIceCandidate(msg.payload.candidate);
          }
        }
      } catch (err) {
        this.onStateChange("disconnected", String(err));
      }
    };

    this.signalWs.onerror = () => {
      this.onStateChange("disconnected", "Signaling WebSocket connection failed");
    };
  }

  private async createAndSendOffer(): Promise<void> {
    if (!this.pc) return;
    if (this.pc.getTransceivers().length === 0) {
      this.pc.addTransceiver("video", { direction: "recvonly" });
      this.pc.addTransceiver("audio", { direction: "sendrecv" });
    }
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    await this.sendSignal("relay", { kind: "rtc.offer", sdp: offer.sdp });
  }

  private wireDataChannel(dc: RTCDataChannel): void {
    dc.onopen = () => {
      this.detectCandidateMode().then((mode) => this.onStateChange(mode));
    };
    dc.onmessage = (ev) => {
      this.onControlMessage(String(ev.data));
    };
    dc.onclose = () => {
      this.onStateChange("disconnected");
    };
  }

  private async detectCandidateMode(): Promise<TransportMode> {
    if (!this.pc) return "webrtc_direct";
    try {
      const stats = await this.pc.getStats();
      for (const report of stats.values()) {
        if (report.type === "candidate-pair" && report.state === "succeeded" && report.nominated) {
          const remote = stats.get(report.remoteCandidateId);
          if (remote && remote.candidateType === "relay") {
            return "webrtc_turn";
          }
        }
      }
    } catch {
      // ignore stats error
    }
    return "webrtc_direct";
  }

  sendDataChannel(json: string): boolean {
    if (this.controlChannel && this.controlChannel.readyState === "open") {
      this.controlChannel.send(json);
      return true;
    }
    return false;
  }

  async getStatsSummary(): Promise<Partial<MirrorDiagnostics>> {
    if (!this.pc) return {};
    const stats = await this.pc.getStats();
    let bitrateBps = 0;
    let fps = 0;
    let framesDropped = 0;
    let width = 0;
    let height = 0;
    let latencyMs = 0;
    for (const r of stats.values()) {
      if (r.type === "inbound-rtp" && r.kind === "video") {
        fps = Number(r.framesPerSecond ?? 0);
        framesDropped = Number(r.framesDropped ?? 0);
        width = Number(r.frameWidth ?? 0);
        height = Number(r.frameHeight ?? 0);
      }
      if (r.type === "candidate-pair" && r.state === "succeeded" && r.nominated) {
        if (typeof r.currentRoundTripTime === "number") {
          latencyMs = Math.round(r.currentRoundTripTime * 1000);
        }
        if (typeof r.availableIncomingBitrate === "number") {
          bitrateBps = Math.round(r.availableIncomingBitrate);
        }
      }
    }
    return { fps, framesDropped, width, height, latencyMs, bitrateBps };
  }

  private async sendSignal(
    type: "register" | "relay",
    payload: Record<string, unknown>,
    includePubKey = false,
  ): Promise<void> {
    if (!this.signalWs || this.signalWs.readyState !== WebSocket.OPEN) return;
    const timestamp = Date.now();
    const nonce = randomNonceB64(18);
    const targetId = type === "relay" ? this.targetDeviceId : undefined;
    const signingBody = canonicalJson({
      v: PROTOCOL_VERSION,
      type,
      senderId: this.localDeviceId,
      targetId,
      timestamp,
      nonce,
      payload,
    });
    const signatureB64 = await this.signFn(signingBody);
    this.signalWs.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type,
        senderId: this.localDeviceId,
        targetId,
        timestamp,
        nonce,
        ...(includePubKey ? { publicKeySpkiB64: this.publicKeySpkiB64 } : {}),
        payload,
        signatureB64,
      }),
    );
  }

  close(): void {
    this.controlChannel?.close();
    this.controlChannel = null;
    this.pc?.close();
    this.pc = null;
    this.signalWs?.close();
    this.signalWs = null;
    this.onRemoteStream(null);
  }
}

export const desktopApi = {
  getIdentity: () => tauriInvoke<DeviceIdentity>("get_desktop_identity"),
  signCanonicalPayload: (canonicalPayload: string) =>
    tauriInvoke<string>("sign_canonical_payload", { canonicalPayload }),
  generatePairingQr: (signalingUrl?: string) =>
    tauriInvoke<PairingQrOffer>("generate_pairing_qr", { signalingUrl: signalingUrl || null }),
  listAdbDevices: () => tauriInvoke<AdbDeviceInfo[]>("list_adb_devices"),
  connectUsbBridge: (serial: string) =>
    tauriInvoke<{ connected: boolean; mode: string; endpoint?: string; lastError?: string }>(
      "connect_usb_bridge",
      { serial },
    ),
  connectLanBridge: (host: string, port: number) =>
    tauriInvoke<{ connected: boolean; mode: string; endpoint?: string; lastError?: string }>(
      "connect_lan_bridge",
      { host, port },
    ),
  disconnectBridge: () => tauriInvoke("disconnect_bridge"),
  emergencyDisconnect: () => tauriInvoke("emergency_disconnect"),
  listDiscoveredLan: () => tauriInvoke<DiscoveredLanDevice[]>("list_discovered_lan"),
  listPairedDevices: () => tauriInvoke<PairedDeviceRecord[]>("list_paired_devices"),
  upsertPairedDevice: (device: PairedDeviceRecord) =>
    tauriInvoke<void>("upsert_paired_device", { device }),
  revokePairedDevice: (deviceId: string) =>
    tauriInvoke<boolean>("revoke_paired_device", { deviceId }),
  getAuditLogs: () => tauriInvoke<AuditLogEntry[]>("get_audit_logs"),
  appendAuditLog: (entry: {
    eventType: string;
    deviceId?: string;
    transport?: string;
    outcome: string;
    summary: string;
  }) => tauriInvoke<void>("append_audit_log", entry),
  startScrcpyMirror: (options: {
    serial?: string;
    tcpipHost?: string;
    maxSize: number;
    maxFps: number;
    bitRateBps: number;
    forwardAudio: boolean;
    fullscreen: boolean;
    stayAwake: boolean;
    turnScreenOff?: boolean;
    alwaysOnTop?: boolean;
    inputMode?: "auto" | "uhid" | "sdk" | "disabled";
    windowX?: number;
    windowY?: number;
    windowHeight?: number;
  }) => tauriInvoke<ScrcpyStatus>("start_scrcpy_mirror", { options }),
  stopScrcpyMirror: () => tauriInvoke<ScrcpyStatus>("stop_scrcpy_mirror"),
  getScrcpyStatus: () => tauriInvoke<ScrcpyStatus>("get_scrcpy_status"),
  sendScrcpyInput: (event: ScrcpyInputEvent) => tauriInvoke<void>("send_scrcpy_input", { event }),
  requestScrcpyKeyframe: () => tauriInvoke<void>("request_scrcpy_keyframe"),
  readLocalClipboard: () => tauriInvoke<string>("read_local_clipboard"),
  writeLocalClipboard: (text: string) => tauriInvoke<void>("write_local_clipboard", { text }),
  computeFileSha256: (path: string) => tauriInvoke<[string, number]>("compute_file_sha256", { path }),
  readFileChunkB64: (path: string, offset: number, chunkSize: number) =>
    tauriInvoke<string>("read_file_chunk_b64", { path, offset, chunkSize }),
  writeDownloadChunkB64: (
    destDir: string,
    fileName: string,
    offset: number,
    dataB64: string,
    truncateFirst: boolean,
  ) =>
    tauriInvoke<string>("write_download_chunk_b64", {
      destDir,
      fileName,
      offset,
      dataB64,
      truncateFirst,
    }),
  getDefaultDownloadsDir: () => tauriInvoke<string>("get_default_downloads_dir"),
  sendTransportMessage: (messageJson: string) =>
    tauriInvoke<void>("send_transport_message", { messageJson }),
  sendPairingReply: (messageJson: string) =>
    tauriInvoke<void>("send_pairing_reply", { messageJson }),
  subscribeVideoStream: async (onPacket: (packet: Uint8Array) => void): Promise<() => void> => {
    if (!isTauriRuntime()) return () => {};
    let closed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let audioCtx: AudioContext | null = null;
    let nextAudioTime = 0;

    const playPcmChunk = (bytes: Uint8Array) => {
      if (bytes.byteLength <= 16) return;
      const pcmBytes = bytes.subarray(16);
      const samplesTotal = Math.floor(pcmBytes.byteLength / 2);
      const frames = Math.floor(samplesTotal / 2);
      if (frames <= 0) return;
      if (!audioCtx && typeof AudioContext !== "undefined") {
        audioCtx = new AudioContext({ sampleRate: 48000 });
        nextAudioTime = audioCtx.currentTime + 0.02;
      }
      if (!audioCtx) return;
      if (audioCtx.state === "suspended") {
        audioCtx.resume().catch(() => {});
      }
      const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength);
      const buf = audioCtx.createBuffer(2, frames, 48000);
      const ch0 = buf.getChannelData(0);
      const ch1 = buf.getChannelData(1);
      for (let i = 0; i < frames; i++) {
        ch0[i] = view.getInt16(i * 4, true) / 32768;
        ch1[i] = view.getInt16(i * 4 + 2, true) / 32768;
      }
      const src = audioCtx.createBufferSource();
      src.buffer = buf;
      src.connect(audioCtx.destination);
      const now = audioCtx.currentTime;
      if (nextAudioTime < now || nextAudioTime > now + 0.16) {
        nextAudioTime = now + 0.02;
      }
      src.start(nextAudioTime);
      nextAudioTime += buf.duration;
    };

    const connectLoop = async () => {
      if (closed) return;
      try {
        const { url } = await tauriInvoke<{ url: string }>("get_video_stream_endpoint");
        if (closed) return;
        ws = new WebSocket(url);
        ws.binaryType = "arraybuffer";
        ws.onmessage = (ev) => {
          if (ev.data instanceof ArrayBuffer) {
            const bytes = new Uint8Array(ev.data);
            if (bytes[0] === 0x42 && bytes[1] === 0x41 && bytes[2] === 0x01) {
              playPcmChunk(bytes);
            } else {
              onPacket(bytes);
            }
          }
        };
        ws.onclose = () => {
          if (!closed) {
            reconnectTimer = window.setTimeout(() => {
              connectLoop().catch(() => {});
            }, 750);
          }
        };
        ws.onerror = () => {
          ws?.close();
        };
      } catch {
        if (!closed) {
          reconnectTimer = window.setTimeout(() => {
            connectLoop().catch(() => {});
          }, 1000);
        }
      }
    };

    await connectLoop();
    return () => {
      closed = true;
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      ws?.close();
      audioCtx?.close().catch(() => {});
    };
  },
};

export async function createSignedProtocolString(params: {
  type: string;
  senderId: string;
  targetId?: string;
  payload: Record<string, unknown>;
}): Promise<string> {
  const id = randomNonceB64(12);
  const timestamp = Date.now();
  const nonce = randomNonceB64(18);
  const unsigned = {
    v: PROTOCOL_VERSION,
    id,
    type: params.type,
    senderId: params.senderId,
    ...(params.targetId ? { targetId: params.targetId } : {}),
    timestamp,
    nonce,
    payload: params.payload,
  };
  const signatureB64 = await desktopApi.signCanonicalPayload(canonicalJson(unsigned));
  return JSON.stringify({ ...unsigned, signatureB64 });
}

export { sanitizeRemotePath, sha256Hex };
export type {
  ActiveCallStatus,
  AndroidNotificationItem,
  AuditLogEntry,
  CallAudioRoute,
  CallLogEntry,
  ClipboardItem,
  ContactRecord,
  DeviceIdentity,
  DeviceTelemetry,
  FileEntry,
  FileTransferState,
  MediaItem,
  MirrorConfig,
  MirrorDiagnostics,
  PairedDeviceRecord,
  SmsMessage,
  SmsThread,
  TransportMode,
};
