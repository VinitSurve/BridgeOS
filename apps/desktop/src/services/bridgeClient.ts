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
  RemoteIceDiagnostics,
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

export function splitDataChannelFrames(json: string, safeBytes = 56 * 1024, sliceChars = 40_000): string[] {
  const utf8 = new TextEncoder().encode(json);
  if (utf8.byteLength <= safeBytes) return [json];
  const fragId = randomNonceB64(9);
  const total = Math.ceil(json.length / sliceChars);
  const frames: string[] = [];
  for (let idx = 0; idx < total; idx++) {
    const part = json.slice(idx * sliceChars, (idx + 1) * sliceChars);
    frames.push(JSON.stringify({ __dc_frag: true, id: fragId, idx, total, part }));
  }
  return frames;
}

export function assembleDataChannelFrame(
  raw: string,
  buckets: Map<string, { total: number; createdAt: number; parts: Map<number, string> }>,
): string | null {
  if (!raw.includes("\"__dc_frag\"")) return raw;
  try {
    const obj = JSON.parse(raw) as {
      __dc_frag?: boolean;
      id?: string;
      idx?: number;
      total?: number;
      part?: string;
    };
    if (!obj.__dc_frag || !obj.id || typeof obj.idx !== "number" || !obj.total || obj.part === undefined) {
      return raw;
    }
    let bucket = buckets.get(obj.id);
    if (!bucket) {
      bucket = { total: obj.total, createdAt: Date.now(), parts: new Map() };
      buckets.set(obj.id, bucket);
    }
    bucket.parts.set(obj.idx, obj.part);
    if (bucket.parts.size !== bucket.total) return null;
    buckets.delete(obj.id);
    let assembled = "";
    for (let i = 0; i < bucket.total; i++) {
      const piece = bucket.parts.get(i);
      if (piece === undefined) return null;
      assembled += piece;
    }
    return assembled;
  } catch {
    return null;
  }
}

export class RemoteWebRtcController {
  private pc: RTCPeerConnection | null = null;
  private controlChannel: RTCDataChannel | null = null;
  private signalWs: WebSocket | null = null;
  private onControlMessage: (msg: string) => void;
  private onRemoteStream: (stream: MediaStream | null) => void;
  private onRemoteAudioStream: (stream: MediaStream | null) => void;
  private onStateChange: (mode: TransportMode, error?: string) => void;
  private onPeerPresence: (online: boolean) => void;
  private signalingUrl = "";
  private roomId = "";
  private localDeviceId = "";
  private targetDeviceId = "";
  private signFn: (canonical: string) => Promise<string>;
  private publicKeySpkiB64 = "";
  private turnConfigured = false;
  private customTurn?: { urls: string; username: string; credential: string } | undefined;
  private pendingRemoteCandidates: RTCIceCandidateInit[] = [];
  private incomingFragments = new Map<
    string,
    { total: number; createdAt: number; parts: Map<number, string> }
  >();
  private reconnectTimer: number | null = null;
  private iceRestartTimer: number | null = null;
  private pingTimer: number | null = null;
  private reconnectAttempt = 0;
  private lastOfferSentAt = 0;
  private sendingOffer = false;
  private manuallyClosed = false;
  private localVoipStream: MediaStream | null = null;
  private voipSender: RTCRtpSender | null = null;

  constructor(opts: {
    onControlMessage: (msg: string) => void;
    onRemoteStream: (stream: MediaStream | null) => void;
    onRemoteAudioStream?: (stream: MediaStream | null) => void;
    onStateChange: (mode: TransportMode, error?: string) => void;
    onPeerPresence?: (online: boolean) => void;
    signFn: (canonical: string) => Promise<string>;
  }) {
    this.onControlMessage = opts.onControlMessage;
    this.onRemoteStream = opts.onRemoteStream;
    this.onRemoteAudioStream = opts.onRemoteAudioStream ?? (() => {});
    this.onStateChange = opts.onStateChange;
    this.onPeerPresence = opts.onPeerPresence ?? (() => {});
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
    this.manuallyClosed = false;
    this.reconnectAttempt = 0;
    this.signalingUrl = params.signalingUrl.replace(/\/$/, "");
    this.roomId = params.roomId;
    this.localDeviceId = params.localDeviceId;
    this.targetDeviceId = params.targetDeviceId;
    this.publicKeySpkiB64 = params.publicKeySpkiB64;
    this.customTurn = params.customTurn;

    const iceServers = await this.loadIceServers();
    this.initPeerConnection(iceServers);
    this.openSignalingSocket();
  }

  private async loadIceServers(): Promise<IceServerConfig[]> {
    const iceServers: IceServerConfig[] = [
      {
        urls: [
          "stun:stun.cloudflare.com:3478",
          "stun:stun.l.google.com:19302",
          "stun:stun1.l.google.com:19302",
        ],
      },
    ];
    this.turnConfigured = false;
    try {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 4500);
      const resp = await fetch(`${this.signalingUrl}/ice-config`, { signal: controller.signal });
      clearTimeout(timeout);
      if (resp.ok) {
        const data = (await resp.json()) as {
          iceServers?: IceServerConfig[];
          turnConfigured?: boolean;
        };
        if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
          iceServers.splice(0, iceServers.length, ...data.iceServers);
        }
        if (data.turnConfigured) {
          this.turnConfigured = true;
        }
      }
    } catch {
      // Fallback to public STUN list above
    }

    if (this.customTurn?.urls?.trim()) {
      const urls = this.customTurn.urls
        .split(/[,\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (urls.length > 0) {
        iceServers.push({
          urls,
          ...(this.customTurn.username ? { username: this.customTurn.username } : {}),
          ...(this.customTurn.credential ? { credential: this.customTurn.credential } : {}),
        });
        if (urls.some((u) => u.startsWith("turn:") || u.startsWith("turns:"))) {
          this.turnConfigured = true;
        }
      }
    }
    return iceServers;
  }

  private initPeerConnection(iceServers: IceServerConfig[]): void {
    this.pendingRemoteCandidates = [];
    this.incomingFragments.clear();
    this.lastOfferSentAt = 0;
    this.sendingOffer = false;
    this.controlChannel?.close();
    this.pc?.close();

    this.pc = new RTCPeerConnection({
      iceServers: iceServers as RTCIceServer[],
      iceCandidatePoolSize: 2,
    });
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
      if (ev.track.kind === "audio") {
        this.onRemoteAudioStream(stream);
      } else {
        this.onRemoteStream(stream);
      }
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
        if (this.iceRestartTimer !== null) {
          clearTimeout(this.iceRestartTimer);
          this.iceRestartTimer = null;
        }
        this.detectCandidateMode().then((mode) => {
          if (this.controlChannel?.readyState === "open") {
            this.onStateChange(mode);
          }
        });
      } else if (st === "disconnected") {
        if (this.iceRestartTimer === null) {
          this.iceRestartTimer = window.setTimeout(() => {
            this.iceRestartTimer = null;
            this.restartIce().catch(() => {});
          }, 1500);
        }
      } else if (st === "failed") {
        const msg = this.turnConfigured
          ? "WebRTC ICE failed even with TURN configured. Verify TURN reachability, ports (3478/5349/443), and credentials."
          : "Direct WebRTC P2P failed (Symmetric NAT or UDP-blocked Wi-Fi). Configure a self-hosted coturn or custom TURN relay in Settings.";
        this.onStateChange("disconnected", msg);
      }
    };
  }

  private openSignalingSocket(): void {
    if (this.manuallyClosed) return;
    if (this.signalWs) {
      try {
        this.signalWs.close(1000, "reconnect");
      } catch {
        // ignore
      }
      this.signalWs = null;
    }

    const wsUrl = this.signalingUrl.replace(/^http/, "ws") + `/rooms/${this.roomId}/ws`;
    const ws = new WebSocket(wsUrl);
    this.signalWs = ws;

    ws.onopen = async () => {
      if (this.signalWs !== ws || this.manuallyClosed) return;
      this.reconnectAttempt = 0;
      await this.sendSignal("register", { role: "desktop" }, true);
      if (this.pingTimer !== null) clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => {
        this.sendSignal("ping", {}).catch(() => {});
      }, 20_000);
    };

    ws.onmessage = async (ev) => {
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
          const online = Array.isArray(msg.otherPeers) && msg.otherPeers.includes(this.targetDeviceId);
          this.onPeerPresence(online);
          if (online) {
            await this.createAndSendOffer(false);
          }
          return;
        }
        if (msg.type === "peer_online" && msg.deviceId === this.targetDeviceId) {
          this.onPeerPresence(true);
          if (this.pc?.signalingState === "stable" && Date.now() - this.lastOfferSentAt > 2500) {
            await this.createAndSendOffer(false);
          }
          return;
        }
        if (msg.type === "peer_offline" && msg.deviceId === this.targetDeviceId) {
          this.onPeerPresence(false);
          return;
        }
        if (msg.type === "relayed" && msg.payload && this.pc) {
          const kind = msg.payload.kind;
          if (kind === "rtc.ready") {
            this.onPeerPresence(true);
            if (this.pc.signalingState === "stable" && Date.now() - this.lastOfferSentAt > 2500) {
              await this.createAndSendOffer(this.pc.iceConnectionState !== "new");
            }
          } else if (kind === "rtc.renegotiate") {
            await this.createAndSendOffer(false);
          } else if (kind === "rtc.ice_restart") {
            await this.restartIce();
          } else if (kind === "rtc.answer" && msg.payload.sdp) {
            if (this.pc.signalingState === "have-local-offer") {
              await this.pc.setRemoteDescription({ type: "answer", sdp: msg.payload.sdp });
              await this.flushPendingCandidates();
            }
          } else if (kind === "rtc.offer" && msg.payload.sdp) {
            if (this.pc.signalingState === "have-local-offer") {
              await this.pc.setLocalDescription({ type: "rollback" });
            }
            await this.pc.setRemoteDescription({ type: "offer", sdp: msg.payload.sdp });
            await this.flushPendingCandidates();
            const answer = await this.pc.createAnswer();
            await this.pc.setLocalDescription(answer);
            await this.sendSignal("relay", { kind: "rtc.answer", sdp: answer.sdp });
          } else if (kind === "rtc.ice_candidate" && msg.payload.candidate) {
            if (!this.pc.remoteDescription) {
              this.pendingRemoteCandidates.push(msg.payload.candidate);
            } else {
              await this.pc.addIceCandidate(msg.payload.candidate);
            }
          }
        }
      } catch (err) {
        this.onStateChange("disconnected", String(err));
      }
    };

    ws.onclose = (ev) => {
      if (this.signalWs !== ws) return;
      this.signalWs = null;
      if (this.pingTimer !== null) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (!this.manuallyClosed && ev.code !== 4000) {
        this.scheduleSignalReconnect();
      }
    };

    ws.onerror = () => {
      if (this.signalWs === ws && !this.manuallyClosed) {
        this.onStateChange("disconnected", "Signaling WebSocket connection interrupted — retrying...");
      }
    };
  }

  private scheduleSignalReconnect(): void {
    if (this.manuallyClosed || this.reconnectTimer !== null) return;
    const attempt = this.reconnectAttempt++;
    const delayMs = Math.min(30_000, 2000 * 2 ** Math.min(attempt, 4));
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manuallyClosed && (!this.signalWs || this.signalWs.readyState === WebSocket.CLOSED)) {
        this.openSignalingSocket();
      }
    }, delayMs);
  }

  async handleHostNetworkChange(): Promise<void> {
    if (this.manuallyClosed) return;
    const iceServers = await this.loadIceServers();
    if (this.pc) {
      this.pc.setConfiguration({ iceServers: iceServers as RTCIceServer[], iceCandidatePoolSize: 2 });
    }
    this.openSignalingSocket();
    await this.restartIce();
  }

  async restartIce(): Promise<void> {
    if (!this.pc || this.pc.signalingState === "closed") return;
    if (typeof this.pc.restartIce === "function") {
      this.pc.restartIce();
    }
    await this.createAndSendOffer(true);
  }

  private async flushPendingCandidates(): Promise<void> {
    if (!this.pc || !this.pc.remoteDescription) return;
    const queued = this.pendingRemoteCandidates.splice(0);
    for (const c of queued) {
      await this.pc.addIceCandidate(c).catch(() => {});
    }
  }

  private async createAndSendOffer(iceRestart = false): Promise<void> {
    if (!this.pc || this.pc.signalingState === "closed" || this.sendingOffer) return;
    if (!iceRestart && this.pc.signalingState === "have-local-offer") return;
    this.sendingOffer = true;
    try {
      if (this.pc.getTransceivers().length === 0) {
        this.pc.addTransceiver("video", { direction: "recvonly" });
        this.pc.addTransceiver("audio", { direction: "sendrecv" });
      }
      const offer = await this.pc.createOffer({ iceRestart });
      await this.pc.setLocalDescription(offer);
      this.lastOfferSentAt = Date.now();
      await this.sendSignal("relay", { kind: "rtc.offer", sdp: offer.sdp });
    } finally {
      this.sendingOffer = false;
    }
  }

  async setVoipMicEnabled(enabled: boolean): Promise<boolean> {
    if (!this.pc) return false;
    if (!enabled) {
      if (this.voipSender) {
        try {
          await this.voipSender.replaceTrack(null);
        } catch {
          // ignore
        }
      }
      this.localVoipStream?.getTracks().forEach((t) => t.stop());
      this.localVoipStream = null;
      return true;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
      const track = stream.getAudioTracks()[0];
      if (!track) return false;
      this.localVoipStream = stream;
      const audioTransceiver = this.pc
        .getTransceivers()
        .find((t) => t.receiver.track?.kind === "audio" || t.sender.track?.kind === "audio");
      if (audioTransceiver) {
        await audioTransceiver.sender.replaceTrack(track);
        this.voipSender = audioTransceiver.sender;
      } else {
        this.voipSender = this.pc.addTrack(track, stream);
      }
      await this.createAndSendOffer(false);
      return true;
    } catch {
      return false;
    }
  }

  private handleIncomingDataChannelPayload(raw: string): void {
    const assembled = assembleDataChannelFrame(raw, this.incomingFragments);
    if (assembled !== null) {
      this.onControlMessage(assembled);
    }
  }

  private wireDataChannel(dc: RTCDataChannel): void {
    dc.onopen = () => {
      this.detectCandidateMode().then((mode) => this.onStateChange(mode));
    };
    dc.onmessage = (ev) => {
      this.handleIncomingDataChannelPayload(String(ev.data));
    };
    dc.onclose = () => {
      if (!this.manuallyClosed) {
        this.onStateChange("disconnected", "WebRTC DataChannel closed — reconnecting...");
      }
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

  async getIceDiagnostics(): Promise<RemoteIceDiagnostics> {
    if (!this.pc) {
      return {
        iceConnectionState: "closed",
        connectionState: "closed",
        dataChannelState: "closed",
        turnConfigured: this.turnConfigured,
      };
    }
    let candidateType: string | undefined;
    let transportProtocol: string | undefined;
    try {
      const stats = await this.pc.getStats();
      for (const report of stats.values()) {
        if (report.type === "candidate-pair" && report.state === "succeeded" && report.nominated) {
          const remote = stats.get(report.remoteCandidateId);
          candidateType = typeof remote?.candidateType === "string" ? remote.candidateType : undefined;
          transportProtocol = typeof remote?.protocol === "string" ? remote.protocol : undefined;
          break;
        }
      }
    } catch {
      // ignore
    }
    return {
      iceConnectionState: this.pc.iceConnectionState,
      connectionState: this.pc.connectionState,
      dataChannelState: this.controlChannel?.readyState ?? "closed",
      ...(candidateType ? { candidateType } : {}),
      ...(transportProtocol ? { transportProtocol } : {}),
      turnConfigured: this.turnConfigured,
    };
  }

  getDataChannelBufferedAmount(): number {
    return this.controlChannel?.bufferedAmount ?? 0;
  }

  sendDataChannel(json: string): boolean {
    if (!this.controlChannel || this.controlChannel.readyState !== "open") return false;
    for (const frame of splitDataChannelFrames(json)) {
      this.controlChannel.send(frame);
    }
    return true;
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
    type: "register" | "relay" | "ping",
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
    this.manuallyClosed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.iceRestartTimer !== null) {
      clearTimeout(this.iceRestartTimer);
      this.iceRestartTimer = null;
    }
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.localVoipStream?.getTracks().forEach((t) => t.stop());
    this.localVoipStream = null;
    this.voipSender = null;
    this.controlChannel?.close();
    this.controlChannel = null;
    this.pc?.close();
    this.pc = null;
    this.signalWs?.close();
    this.signalWs = null;
    this.onRemoteStream(null);
    this.onRemoteAudioStream(null);
    this.onPeerPresence(false);
  }
}

export class RemotePresenceMonitor {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private closed = false;

  constructor(
    private readonly params: {
      signalingUrl: string;
      roomId: string;
      localDeviceId: string;
      targetDeviceId: string;
      publicKeySpkiB64: string;
      signFn: (canonical: string) => Promise<string>;
      onPresenceChange: (peerId: string, online: boolean) => void;
    },
  ) {}

  start(): void {
    this.closed = false;
    this.openSocket();
  }

  private openSocket(): void {
    if (this.closed) return;
    const base = this.params.signalingUrl.replace(/\/$/, "");
    const wsUrl = base.replace(/^http/, "ws") + `/rooms/${this.params.roomId}/ws`;
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    const sendSigned = async (type: "register" | "ping", payload: Record<string, unknown>, includePub = false) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const timestamp = Date.now();
      const nonce = randomNonceB64(18);
      const body = canonicalJson({
        v: PROTOCOL_VERSION,
        type,
        senderId: this.params.localDeviceId,
        timestamp,
        nonce,
        payload,
      });
      const signatureB64 = await this.params.signFn(body);
      ws.send(
        JSON.stringify({
          v: PROTOCOL_VERSION,
          type,
          senderId: this.params.localDeviceId,
          timestamp,
          nonce,
          ...(includePub ? { publicKeySpkiB64: this.params.publicKeySpkiB64 } : {}),
          payload,
          signatureB64,
        }),
      );
    };

    ws.onopen = () => {
      sendSigned("register", { role: "presence" }, true).catch(() => {});
      if (this.pingTimer !== null) clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => {
        sendSigned("ping", {}).catch(() => {});
      }, 25_000);
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          type?: string;
          otherPeers?: string[];
          deviceId?: string;
        };
        if (msg.type === "registered") {
          const online = Array.isArray(msg.otherPeers) && msg.otherPeers.includes(this.params.targetDeviceId);
          this.params.onPresenceChange(this.params.targetDeviceId, online);
        } else if (msg.type === "peer_online" && msg.deviceId === this.params.targetDeviceId) {
          this.params.onPresenceChange(this.params.targetDeviceId, true);
        } else if (msg.type === "peer_offline" && msg.deviceId === this.params.targetDeviceId) {
          this.params.onPresenceChange(this.params.targetDeviceId, false);
        }
      } catch {
        // ignore
      }
    };

    ws.onclose = (ev) => {
      if (this.pingTimer !== null) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (!this.closed && ev.code !== 4000) {
        this.reconnectTimer = window.setTimeout(() => {
          this.reconnectTimer = null;
          this.openSocket();
        }, 5000);
      }
    };

    ws.onerror = () => ws.close();
  }

  stop(): void {
    this.closed = true;
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.ws?.close();
    this.ws = null;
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
