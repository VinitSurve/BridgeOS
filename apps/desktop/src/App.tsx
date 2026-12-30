import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { WebRtcCallAudioClient } from "./services/webrtcCallAudio";
import { mergeContactBatch, type ContactSyncAccumulator } from "./services/contactSync";
import { QuickLookModal, type FilePreviewPayload, type StreamDiagnostics } from "./components/QuickLookModal";

function isPhysicalUsbSerial(serial: string): boolean {
  if (!serial) return false;
  if (serial.includes("_adb-tls-connect") || serial.includes("_adb-tls-pairing")) return false;
  if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(serial)) return false;
  return true;
}
import { ReplayGuard, randomNonceB64, verifySignature } from "@bridgeos/crypto";
import {
  MAX_CLIPBOARD_BYTES,
  MAX_FILE_CHUNK_BYTES,
  MAX_WEBRTC_FILE_CHUNK_BYTES,
  PROTOCOL_VERSION,
  type RemoteInputEvent,
  verifyAndDecodeEnvelope,
} from "@bridgeos/protocol";
import type {
  ActiveCallStatus,
  AndroidNotificationItem,
  AuditLogEntry,
  CallAudioBridgeStatus,
  CallAudioRoute,
  CallLogEntry,
  ClipboardItem,
  ContactRecord,
  ContactSyncStatus,
  DeviceIdentity,
  DeviceTelemetry,
  FileEntry,
  FileTransferState,
  MediaItem,
  MirrorDiagnostics,
  PairedDeviceRecord,
  RemoteIceDiagnostics,
  SmsMessage,
  SmsThread,
  TransportMode,
} from "@bridgeos/shared-types";
import { Sidebar, type NavTab } from "./components/Sidebar";
import { HomePage } from "./pages/HomePage";
import { CallsPage, PhonePage } from "./pages/PhoneCallsPages";
import { MessagesPage } from "./pages/MessagesPage";
import { FilesPage, GalleryPage } from "./pages/FilesGalleryPages";
import { MirrorPage } from "./pages/MirrorPage";
import { ClipboardPage, NotificationsPage } from "./pages/NotificationsClipboardPages";
import { SettingsPage } from "./pages/SettingsPage";
import {
  type AdbDeviceInfo,
  type BridgeSettings,
  DEFAULT_BRIDGE_SETTINGS,
  type DiscoveredLanDevice,
  type PairingQrOffer,
  RemotePresenceMonitor,
  RemoteWebRtcController,
  type ScrcpyStatus,
  type SessionAuthState,
  computeSignalingRoomId,
  createSignedProtocolString,
  desktopApi,
  isAuthenticatedSession,
  isTauriRuntime,
  sanitizeRemotePath,
  sha256Hex,
} from "./services/bridgeClient";
import { H264CanvasDecoder, type H264DecoderMetrics } from "./services/h264Decoder";

const SETTINGS_KEY = "bridgeos.desktop.settings.v1";

function loadSettings(): BridgeSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_BRIDGE_SETTINGS;
    return { ...DEFAULT_BRIDGE_SETTINGS, ...(JSON.parse(raw) as Partial<BridgeSettings>) };
  } catch {
    return DEFAULT_BRIDGE_SETTINGS;
  }
}

export function App() {
  const [activeTab, setActiveTab] = useState<NavTab>("home");
  const [settings, setSettings] = useState<BridgeSettings>(loadSettings);
  const [identity, setIdentity] = useState<DeviceIdentity | null>(null);
  const [pairedDevices, setPairedDevices] = useState<PairedDeviceRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [adbDevices, setAdbDevices] = useState<AdbDeviceInfo[]>([]);
  const [lanDevices, setLanDevices] = useState<DiscoveredLanDevice[]>([]);
  const [pairingOffer, setPairingOffer] = useState<PairingQrOffer | null>(null);

  const [transportMode, setTransportMode] = useState<TransportMode>("disconnected");
  const [authState, setAuthState] = useState<SessionAuthState>("unauthenticated");
  const [authFailureCode, setAuthFailureCode] = useState<string | undefined>();
  const [transportEndpoint, setTransportEndpoint] = useState<string | undefined>();
  const [transportError, setTransportError] = useState<string | undefined>();
  const [activePeerId, setActivePeerId] = useState<string | undefined>();

  const [telemetry, setTelemetry] = useState<DeviceTelemetry | null>(null);
  const [currentPath, setCurrentPath] = useState<string>("/");
  const [fileEntries, setFileEntries] = useState<FileEntry[]>([]);
  const [transfers, setTransfers] = useState<FileTransferState[]>([]);
  const [mediaItems, setMediaItems] = useState<MediaItem[]>([]);
  const [notifications, setNotifications] = useState<AndroidNotificationItem[]>([]);
  const [clipboardHistory, setClipboardHistory] = useState<ClipboardItem[]>([]);
  const [contacts, setContacts] = useState<ContactRecord[]>([]);
  const [contactSyncStatus, setContactSyncStatus] = useState<ContactSyncStatus | null>(null);
  const contactSyncBatchRef = useRef<ContactSyncAccumulator | null>(null);
  const [callLogs, setCallLogs] = useState<CallLogEntry[]>([]);
  const [activeCall, setActiveCall] = useState<ActiveCallStatus | null>(null);
  const [callAudioBridge, setCallAudioBridge] = useState<CallAudioBridgeStatus | null>(null);
  const webrtcCallAudioRef = useRef<WebRtcCallAudioClient | null>(null);
  const [fileThumbnails, setFileThumbnails] = useState<Record<string, string>>({});
  const [quickLookEntry, setQuickLookEntry] = useState<FileEntry | null>(null);
  const [quickLookPreview, setQuickLookPreview] = useState<FilePreviewPayload | null>(null);
  const [quickLookLoading, setQuickLookLoading] = useState(false);
  const [quickLookStreamUrl, setQuickLookStreamUrl] = useState<string | null>(null);
  const [streamDiagnostics, setStreamDiagnostics] = useState<StreamDiagnostics | null>(null);
  const activeStreamSessionRef = useRef<{
    sessionId: string;
    path: string;
    startedAt: number;
    firstByteAt: number | null;
    bytesReceived: number;
    totalBytes: number;
    chunkCount: number;
  } | null>(null);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesLatencyMs, setFilesLatencyMs] = useState<number | null>(null);
  const [dirHistory, setDirHistory] = useState<{ stack: string[]; idx: number }>({ stack: ["/"], idx: 0 });
  const dirCacheRef = useRef<Map<string, FileEntry[]>>(new Map());
  const activeDirTargetRef = useRef<string>("/");
  const dirReqStartRef = useRef<number>(0);
  const [smsThreads, setSmsThreads] = useState<SmsThread[]>([]);
  const [messagesByThread, setMessagesByThread] = useState<Record<string, SmsMessage[]>>({});
  const [smsStatusNote, setSmsStatusNote] = useState<string | undefined>();
  const [previewDataById, setPreviewDataById] = useState<
    Record<string, { dataUrl: string; mimeType: string }>
  >({});

  const [scrcpyStatus, setScrcpyStatus] = useState<ScrcpyStatus | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [remoteAudioStream, setRemoteAudioStream] = useState<MediaStream | null>(null);
  const [remotePeerOnline, setRemotePeerOnline] = useState<Record<string, boolean>>({});
  const [remoteConnecting, setRemoteConnecting] = useState(false);
  const [remoteIceDiag, setRemoteIceDiag] = useState<RemoteIceDiagnostics | null>(null);
  const [callActionFeedback, setCallActionFeedback] = useState<string | undefined>();
  const [voipActive, setVoipActive] = useState(false);
  const [remoteDiagnostics, setRemoteDiagnostics] = useState<Partial<MirrorDiagnostics>>({});
  const [remoteControlActive, setRemoteControlActive] = useState(false);
  const [mirrorStatusNote, setMirrorStatusNote] = useState<string>("");
  const [mirrorAccessibilityEnabled, setMirrorAccessibilityEnabled] = useState<boolean>(false);
  const [mirrorEncoderName, setMirrorEncoderName] = useState<string>("");
  const [mirrorStreamMode, setMirrorStreamMode] = useState<string>("");
  const [decodedMetrics, setDecodedMetrics] = useState<H264DecoderMetrics | null>(null);
  const [androidMirrorStats, setAndroidMirrorStats] = useState<{
    captureFps: number;
    encoderFps: number;
    sentFps: number;
    droppedFrames: number;
    queueDepth: number;
    gesturesCompleted: number;
    gesturesCancelled: number;
  } | null>(null);
  const videoDecoderRef = useRef<H264CanvasDecoder | null>(null);

  const replayGuardRef = useRef(new ReplayGuard());
  const lastClipboardHashRef = useRef<string>("");
  const rtcRef = useRef<RemoteWebRtcController | null>(null);
  const voipAudioElRef = useRef<HTMLAudioElement | null>(null);
  const lastNotifiedCallIdRef = useRef<string>("");
  const lastAutoRemoteAttemptRef = useRef<number>(0);
  const pairedRef = useRef<PairedDeviceRecord[]>([]);
  const identityRef = useRef<DeviceIdentity | null>(null);
  const settingsRef = useRef<BridgeSettings>(settings);
  const authStateRef = useRef<SessionAuthState>("unauthenticated");
  const transportModeRef = useRef<TransportMode>("disconnected");
  const adbDevicesRef = useRef<AdbDeviceInfo[]>([]);
  const lanDevicesRef = useRef<DiscoveredLanDevice[]>([]);
  const telemetryRef = useRef<DeviceTelemetry | null>(null);
  const scrcpyRunningRef = useRef(false);
  const transferFlagsRef = useRef<Map<string, "active" | "paused" | "cancelled">>(new Map());
  const fileInboundChainRef = useRef<Promise<void>>(Promise.resolve());
  const lastTargetRef = useRef<
    | { mode: "usb"; serial: string }
    | { mode: "lan"; host: string; port: number }
    | { mode: "remote"; deviceId: string }
    | null
  >(null);
  const manualDisconnectRef = useRef<boolean>(false);
  const rttMsRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    pairedRef.current = pairedDevices;
  }, [pairedDevices]);

  useEffect(() => {
    identityRef.current = identity;
  }, [identity]);

  useEffect(() => {
    authStateRef.current = authState;
  }, [authState]);

  useEffect(() => {
    lanDevicesRef.current = lanDevices;
    const first = lanDevices[0];
    if (first?.host) {
      try {
        localStorage.setItem("bridgeos.lastLanEndpoint", JSON.stringify({ host: first.host, port: first.port || 28183 }));
      } catch {
        // ignore storage quota
      }
      if (
        (transportModeRef.current === "webrtc_direct" || transportModeRef.current === "webrtc_turn") &&
        !manualDisconnectRef.current &&
        !activeStreamSessionRef.current
      ) {
        setRemoteConnecting(false);
        rtcRef.current?.close();
        lastTargetRef.current = { mode: "lan", host: first.host, port: first.port || 28183 };
        void desktopApi.connectLanBridge(first.host, first.port || 28183).catch(() => {});
      }
    }
  }, [lanDevices]);

  useEffect(() => {
    telemetryRef.current = telemetry;
    if (telemetry?.ipAddress && telemetry.ipAddress !== "0.0.0.0") {
      try {
        localStorage.setItem("bridgeos.lastLanEndpoint", JSON.stringify({ host: telemetry.ipAddress, port: 28183 }));
      } catch {
        // ignore
      }
    }
  }, [telemetry]);

  useEffect(() => {
    if (!quickLookStreamUrl || !activeStreamSessionRef.current) return;
    const t = window.setInterval(() => {
      const sess = activeStreamSessionRef.current;
      if (!sess) return;
      void invoke<{ bytesReceived: number; requests: number; ttfbMs: number; rateBps: number; direct: boolean }>(
        "media_proxy_stats",
        { sessionId: sess.sessionId },
      )
        .then((st) => {
          setStreamDiagnostics((prev) =>
            prev
              ? {
                  ...prev,
                  bytesReceived: st.bytesReceived,
                  chunkCount: st.requests,
                  ttfbMs: st.ttfbMs || prev.ttfbMs,
                  rateBps: st.rateBps,
                  direct: st.direct,
                }
              : prev,
          );
        })
        .catch(() => {});
    }, 450);
    return () => window.clearInterval(t);
  }, [quickLookStreamUrl]);

  useEffect(() => {
    transportModeRef.current = transportMode;
  }, [transportMode]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    void listen<{ reqId: string; sessionId: string; path: string; offset: number; length: number }>(
      "media_proxy_fetch",
      (ev) => {
        const { reqId, path, offset, length } = ev.payload;
        void sendMessageRef.current("files.stream_req", { reqId, path, offset, length });
      },
    ).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  useEffect(() => {
    adbDevicesRef.current = adbDevices;
  }, [adbDevices]);

  useEffect(() => {
    scrcpyRunningRef.current = Boolean(scrcpyStatus?.running);
  }, [scrcpyStatus]);

  useEffect(() => {
    settingsRef.current = settings;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    if (settings.appearance === "system") {
      document.documentElement.removeAttribute("data-theme");
    } else {
      document.documentElement.setAttribute("data-theme", settings.appearance);
    }
  }, [settings]);

  const sendMessage = useCallback(
    async (type: string, payload: Record<string, unknown>, targetId?: string) => {
      const id = identityRef.current;
      if (!id) return;
      const resolvedTargetId = targetId ?? activePeerId;
      const json = await createSignedProtocolString({
        type,
        senderId: id.deviceId,
        ...(resolvedTargetId ? { targetId: resolvedTargetId } : {}),
        payload,
      });
      if (transportMode === "webrtc_direct" || transportMode === "webrtc_turn") {
        const sent = rtcRef.current?.sendDataChannel(json);
        if (!sent) throw new Error("WebRTC DataChannel is not open");
      } else {
        await desktopApi.sendTransportMessage(json);
      }
    },
    [activePeerId, transportMode],
  );

  const sendMessageRef = useRef(sendMessage);
  useEffect(() => {
    sendMessageRef.current = sendMessage;
  }, [sendMessage]);

  const refreshLocalState = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const [id, paired, logs, adb, lan, scrcpy] = await Promise.all([
        desktopApi.getIdentity(),
        desktopApi.listPairedDevices(),
        desktopApi.getAuditLogs(),
        desktopApi.listAdbDevices().catch(() => []),
        desktopApi.listDiscoveredLan().catch(() => []),
        desktopApi.getScrcpyStatus().catch(() => null),
      ]);
      setIdentity(id);
      setPairedDevices(paired);
      setAuditLogs(logs);
      setAdbDevices(adb);
      setLanDevices(lan);
      if (scrcpy) setScrcpyStatus(scrcpy);
    } catch (err) {
      setTransportError(String(err));
    }
  }, []);

  const handleInboundRawMessage = useCallback(async (rawJson: string) => {
    let parsed: {
      type?: string;
      senderId?: string;
      payload?: Record<string, unknown>;
      signatureB64?: string;
    };
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return;
    }

    const senderId = parsed.senderId ?? "";
    const paired = pairedRef.current.find((d) => d.deviceId === senderId);
    const revokedIds = new Set(pairedRef.current.filter((d) => d.revoked).map((d) => d.deviceId));

    // Allow initial pair.accept using embedded public key, verified via signature
    if (parsed.type === "pair.accept" && parsed.payload) {
      const peerPub = String(parsed.payload.publicKeySpkiB64 ?? "");
      const peerName = String(parsed.payload.deviceName ?? "Android Phone");
      const peerModel = String(parsed.payload.model ?? "Android");
      const peerOs = String(parsed.payload.osVersion ?? "Android");
      const peerFp = String(parsed.payload.fingerprint ?? "");
      const corrId = String(parsed.payload.correlationId ?? "").slice(0, 16);
      const peerLanIp =
        typeof parsed.payload.lanIp === "string" && parsed.payload.lanIp
          ? parsed.payload.lanIp
          : undefined;
      const peerWsPort =
        typeof parsed.payload.wsPort === "number" ? parsed.payload.wsPort : 28183;
      if (!peerPub || !senderId || revokedIds.has(senderId)) return;

      const check = await verifyAndDecodeEnvelope({
        rawJson,
        senderPublicKeySpkiB64: peerPub,
        replayGuard: replayGuardRef.current,
        revokedDeviceIds: revokedIds,
      });
      if (!check.ok) {
        setAuthState("error");
        setAuthFailureCode("AUTHENTICATION_FAILED");
        setTransportError(`AUTHENTICATION_FAILED: Pairing rejected (${check.reason})`);
        return;
      }

      const record: PairedDeviceRecord = {
        deviceId: senderId,
        deviceName: peerName,
        platform: "android",
        model: peerModel,
        osVersion: peerOs,
        publicKeySpkiB64: peerPub,
        fingerprint: peerFp,
        pairedAt: Date.now(),
        lastSeenAt: Date.now(),
        revoked: false,
        ...(peerLanIp ? { lastKnownLanHost: peerLanIp, lastKnownLanPort: peerWsPort } : {}),
      };
      await desktopApi.upsertPairedDevice(record);
      pairedRef.current = [record, ...pairedRef.current.filter((d) => d.deviceId !== senderId)];
      setActivePeerId(senderId);
      setPairingOffer(null);
      setAuthFailureCode(undefined);
      setTransportError(undefined);
      await refreshLocalState();

      const confirmJson = await createSignedProtocolString({
        type: "pair.confirm",
        senderId: identityRef.current?.deviceId ?? "mac",
        targetId: senderId,
        payload: { accepted: true, correlationId: corrId },
      });
      await desktopApi.sendPairingReply(confirmJson).catch(() => {});
      rtcRef.current?.sendDataChannel(confirmJson);

      if (transportModeRef.current !== "disconnected") {
        setAuthState("authenticating");
      } else if (isTauriRuntime()) {
        const readyUsb = adbDevicesRef.current.find((d) => d.state === "device" && isPhysicalUsbSerial(d.serial));
        if (readyUsb) {
          manualDisconnectRef.current = false;
          lastTargetRef.current = { mode: "usb", serial: readyUsb.serial };
          await desktopApi.connectUsbBridge(readyUsb.serial).catch((err) => {
            setTransportError(String(err));
          });
        } else if (peerLanIp) {
          manualDisconnectRef.current = false;
          lastTargetRef.current = { mode: "lan", host: peerLanIp, port: peerWsPort };
          await desktopApi.connectLanBridge(peerLanIp, peerWsPort).catch((err) => {
            setTransportError(String(err));
          });
        }
      }
      return;
    }

    // Allow signed auth.reject even when Mac isn't yet registered on Android
    if (parsed.type === "auth.reject" && parsed.payload) {
      const peerPub = String(parsed.payload.publicKeySpkiB64 ?? paired?.publicKeySpkiB64 ?? "");
      if (peerPub) {
        const sigCheck = await verifyAndDecodeEnvelope({
          rawJson,
          senderPublicKeySpkiB64: peerPub,
          replayGuard: replayGuardRef.current,
          revokedDeviceIds: revokedIds,
        });
        if (!sigCheck.ok) return;
      }
      const code = String(parsed.payload.code ?? "AUTHENTICATION_FAILED");
      const msg = String(parsed.payload.message ?? "Android rejected authentication");
      setAuthState("error");
      setAuthFailureCode(code);
      setTransportError(`${code}: ${msg}`);
      await desktopApi
        .appendAuditLog({
          eventType: code === "DEVICE_NOT_REGISTERED" ? "pairing_failed" : "session_rejected",
          ...(senderId ? { deviceId: senderId } : {}),
          outcome: "deny",
          summary: `${code}: ${msg}`,
        })
        .catch(() => {});
      await refreshLocalState();
      return;
    }

    if (!paired || paired.revoked) {
      return;
    }

    const verified = await verifyAndDecodeEnvelope({
      rawJson,
      senderPublicKeySpkiB64: paired.publicKeySpkiB64,
      replayGuard: replayGuardRef.current,
      revokedDeviceIds: revokedIds,
    });
    if (!verified.ok) {
      await desktopApi
        .appendAuditLog({
          eventType: verified.reason.includes("replay") ? "replay_blocked" : "session_rejected",
          deviceId: senderId,
          outcome: "deny",
          summary: `Blocked message: ${verified.reason}`,
        })
        .catch(() => {});
      return;
    }

    setActivePeerId(senderId);
    const { type, payload } = verified.envelope;

    switch (type) {
      case "auth.response": {
        if (payload.authenticated !== true) {
          setAuthState("error");
          setAuthFailureCode("AUTHENTICATION_FAILED");
          setTransportError("AUTHENTICATION_FAILED: Peer denied session authentication.");
          break;
        }
        setAuthState("authenticated");
        setAuthFailureCode(undefined);
        setTransportError(undefined);
        await desktopApi
          .appendAuditLog({
            eventType: "session_authenticated",
            deviceId: senderId,
            transport: transportModeRef.current,
            outcome: "allow",
            summary: `Mutual ECDSA authentication succeeded with ${paired.deviceName}`,
          })
          .catch(() => {});
        await refreshLocalState();
        if (settingsRef.current.customTurnUrls.trim()) {
          await sendMessageRef.current("session.turn_config", {
            urls: settingsRef.current.customTurnUrls.trim(),
            username: settingsRef.current.customTurnUsername,
            credential: settingsRef.current.customTurnCredential,
          }).catch(() => {});
        }
        await Promise.allSettled([
          sendMessageRef.current("files.list_req", { path: "/" }),
          sendMessageRef.current("notifications.snapshot", { request: true }),
          sendMessageRef.current("media.gallery_req", { limit: 60 }),
          sendMessageRef.current("contacts.list_req", {}),
          sendMessageRef.current("calls.logs_req", {}),
          sendMessageRef.current("calls.status_req", {}),
          sendMessageRef.current("sms.threads_req", {}),
        ]);
        break;
      }
      case "device.telemetry": {
        setTelemetry({
          ...(payload as unknown as DeviceTelemetry),
          ...(rttMsRef.current !== undefined ? { rttMs: rttMsRef.current } : {}),
        });
        if (typeof payload.accessibilityEnabled === "boolean") {
          setMirrorAccessibilityEnabled(payload.accessibilityEnabled);
        }
        break;
      }
      case "session.pong":
        if (typeof payload.sentAt === "number") {
          rttMsRef.current = Math.max(1, Date.now() - payload.sentAt);
        }
        break;
      case "files.op_res": {
        const tid = String(payload.transferId ?? "");
        const verifiedOk = Boolean(payload.verified);
        const actual = typeof payload.sha256 === "string" ? payload.sha256 : undefined;
        if (tid) {
          const errMsg = typeof payload.error === "string" ? payload.error : "Remote SHA-256 verification failed";
          setTransfers((prev) =>
            prev.map((t) =>
              t.transferId === tid
                ? {
                    ...t,
                    status: verifiedOk ? "completed" : "failed",
                    ...(actual ? { sha256Actual: actual } : {}),
                    ...(verifiedOk ? {} : { errorMessage: errMsg }),
                  }
                : t,
            ),
          );
        }
        break;
      }
      case "files.list_res": {
        const resPath = typeof payload.path === "string" ? payload.path : "";
        if (resPath && activeDirTargetRef.current && resPath !== activeDirTargetRef.current) {
          break; // Stale response from earlier folder
        }
        if (resPath) setCurrentPath(resPath);
        if (Array.isArray(payload.entries)) {
          const list = payload.entries as FileEntry[];
          setFileEntries(list);
          if (resPath) dirCacheRef.current.set(resPath, list);
        }
        setFilesLoading(false);
        if (dirReqStartRef.current > 0) {
          setFilesLatencyMs(Math.round(performance.now() - dirReqStartRef.current));
          dirReqStartRef.current = 0;
        }
        break;
      }
      case "files.transfer_chunk": {
        const transferId = String(payload.transferId ?? "");
        const fileName = String(payload.fileName ?? "download.bin");
        const offset = Number(payload.offset ?? 0);
        const totalBytes = Number(payload.totalBytes ?? 0);
        const dataB64 = String(payload.dataB64 ?? "");
        const isFirst = offset === 0;
        const job = fileInboundChainRef.current.then(async () => {
          const destDir = await desktopApi.getDefaultDownloadsDir();
          const savedPath = await desktopApi.writeDownloadChunkB64(
            destDir,
            fileName,
            offset,
            dataB64,
            isFirst,
          );
          const chunkBytes = Math.floor((dataB64.length * 3) / 4);
          setTransfers((prev) =>
            prev.map((t) =>
              t.transferId === transferId
                ? {
                    ...t,
                    localPath: savedPath,
                    transferredBytes: Math.min(totalBytes, offset + chunkBytes),
                    completedChunks: t.completedChunks + 1,
                    status: "active",
                    updatedAt: Date.now(),
                  }
                : t,
            ),
          );
        });
        fileInboundChainRef.current = job.catch(() => {});
        await job;
        break;
      }
      case "files.transfer_complete": {
        const transferId = String(payload.transferId ?? "");
        const expectedSha = typeof payload.sha256 === "string" ? payload.sha256 : "";
        const finishJob = fileInboundChainRef.current.then(() => {
          setTransfers((prev) =>
            prev.map((t) => {
              if (t.transferId !== transferId) return t;
              if (t.direction === "download" && t.localPath && expectedSha) {
                desktopApi.computeFileSha256(t.localPath).then(([actualSha]) => {
                  const ok = actualSha.toLowerCase() === expectedSha.toLowerCase();
                  setTransfers((curr) =>
                    curr.map((item) =>
                      item.transferId === transferId
                        ? {
                            ...item,
                            sha256Expected: expectedSha,
                            sha256Actual: actualSha,
                            status: ok ? "completed" : "failed",
                            ...(ok ? {} : { errorMessage: "SHA-256 verification mismatch!" }),
                          }
                        : item,
                    ),
                  );
                });
              }
              return { ...t, status: "verifying", updatedAt: Date.now() };
            }),
          );
        });
        fileInboundChainRef.current = finishJob.catch(() => {});
        await finishJob;
        break;
      }
      case "media.gallery_res":
        if (Array.isArray(payload.items)) setMediaItems(payload.items as MediaItem[]);
        break;
      case "media.preview_res": {
        const mediaId = String(payload.mediaId ?? "");
        const dataB64 = typeof payload.dataB64 === "string" ? payload.dataB64 : "";
        const mimeType = typeof payload.mimeType === "string" ? payload.mimeType : "image/jpeg";
        if (mediaId && dataB64) {
          setPreviewDataById((prev) => ({
            ...prev,
            [mediaId]: { dataUrl: `data:${mimeType};base64,${dataB64}`, mimeType },
          }));
        }
        break;
      }
      case "notifications.snapshot":
        if (Array.isArray(payload.items)) {
          setNotifications(payload.items as AndroidNotificationItem[]);
        }
        break;
      case "notifications.event": {
        const action = String(payload.action ?? "posted");
        const item = payload.item as AndroidNotificationItem | undefined;
        if (!item) break;
        if (action === "removed") {
          setNotifications((prev) => prev.filter((n) => n.key !== item.key));
        } else {
          setNotifications((prev) => [item, ...prev.filter((n) => n.key !== item.key)]);
          if (settingsRef.current.notificationsEnabled && isTauriRuntime()) {
            import("@tauri-apps/plugin-notification").then(({ sendNotification }) => {
              sendNotification({ title: `${item.appName}: ${item.title}`, body: item.text });
            }).catch(() => {});
          }
        }
        break;
      }
      case "clipboard.sync": {
        if (!settingsRef.current.clipboardSyncEnabled) break;
        const text = String(payload.text ?? "");
        const isSensitive = Boolean(payload.isSensitive);
        const bytes = new TextEncoder().encode(text).byteLength;
        if (!text || bytes > MAX_CLIPBOARD_BYTES) break;
        const hash = await sha256Hex(text);
        if (hash === lastClipboardHashRef.current) break;
        lastClipboardHashRef.current = hash;
        if (!isSensitive && isTauriRuntime()) {
          await desktopApi.writeLocalClipboard(text).catch(() => {});
        }
        setClipboardHistory((prev) => [
          {
            id: verified.envelope.id,
            text,
            sourceDeviceId: senderId,
            timestamp: verified.envelope.timestamp,
            sha256: hash,
            byteLength: bytes,
            isSensitive,
          },
          ...prev.slice(0, 49),
        ]);
        break;
      }
      case "contacts.list_res": {
        const merged = mergeContactBatch(contactSyncBatchRef.current, payload);
        contactSyncBatchRef.current = merged.accumulator;
        setContactSyncStatus(merged.status);
        if (merged.contacts) {
          setContacts(merged.contacts);
        }
        break;
      }
      case "calls.logs_res":
        if (Array.isArray(payload.logs)) setCallLogs(payload.logs as CallLogEntry[]);
        break;
      case "calls.status": {
        const nextCall = payload as unknown as ActiveCallStatus;
        setActiveCall(nextCall);
        if (
          nextCall.state === "ringing_incoming" &&
          nextCall.callId &&
          lastNotifiedCallIdRef.current !== nextCall.callId
        ) {
          lastNotifiedCallIdRef.current = nextCall.callId;
          if (settingsRef.current.notificationsEnabled && isTauriRuntime()) {
            import("@tauri-apps/plugin-notification")
              .then(({ sendNotification }) => {
                sendNotification({
                  title: "Incoming Call on Android",
                  body: nextCall.contactName
                    ? `${nextCall.contactName} (${nextCall.number})`
                    : nextCall.number || "Incoming Cellular Call",
                });
              })
              .catch(() => {});
          }
        }
        break;
      }
      case "calls.action_res": {
        const ok = Boolean(payload.ok);
        const action = String(payload.action ?? "call");
        const src = String(payload.source ?? "");
        const err = typeof payload.error === "string" ? payload.error : "";
        setCallActionFeedback(
          ok
            ? `${action.toUpperCase()} executed via ${src}`
            : `${action.toUpperCase()} failed: ${err || "Denied or no active call"}`,
        );
        break;
      }
      case "calls.audio_frame": {
        if (typeof payload.pcmB64 === "string") {
          webrtcCallAudioRef.current?.playDownlinkFrame(payload.pcmB64);
        }
        break;
      }
      case "calls.audio_bridge_status": {
        setCallAudioBridge(payload as unknown as CallAudioBridgeStatus);
        break;
      }
      case "calls.audio_bridge_res": {
        if (!Boolean(payload.ok) && typeof payload.error === "string") {
          setCallActionFeedback(payload.error);
        }
        break;
      }
      case "files.thumbnail_res": {
        const path = String(payload.path ?? "");
        const dataB64 = String(payload.dataB64 ?? "");
        const mime = String(payload.mimeType ?? "image/jpeg");
        if (path && dataB64) {
          setFileThumbnails((prev) => ({ ...prev, [path]: `data:${mime};base64,${dataB64}` }));
        }
        break;
      }
      case "files.preview_res": {
        const res = payload as unknown as FilePreviewPayload;
        setQuickLookPreview(res);
        setQuickLookLoading(false);
        if (res.ok && (res.kind === "video" || res.kind === "audio") && res.path) {
          const mode = transportModeRef.current;
          if (mode === "lan" || mode === "usb") {
            setStreamDiagnostics({
              sessionId: "",
              state: "Connecting",
              bytesReceived: 0,
              totalBytes: res.sizeBytes ?? 0,
              chunkCount: 0,
              rateBps: 0,
              ttfbMs: null,
              direct: true,
            });
            void sendMessage("files.stream_token_req", { path: res.path, reqId: `tok-${Date.now()}` });
          } else {
            const totalBytes = res.sizeBytes ?? 0;
            const mimeType = res.mimeType || (res.kind === "video" ? "video/mp4" : "audio/mpeg");
            void invoke<{ sessionId: string; url: string }>("media_proxy_open", {
              path: res.path,
              mimeType,
              totalBytes,
            }).then(({ sessionId, url }) => {
              activeStreamSessionRef.current = {
                sessionId,
                path: res.path!,
                startedAt: performance.now(),
                firstByteAt: null,
                bytesReceived: 0,
                totalBytes,
                chunkCount: 0,
              };
              setStreamDiagnostics({
                sessionId,
                state: "Initial buffering",
                bytesReceived: 0,
                totalBytes,
                chunkCount: 0,
                rateBps: 0,
                ttfbMs: null,
              });
              setQuickLookStreamUrl(url);
            });
          }
        }
        break;
      }
      case "files.stream_token_res": {
        const ok = Boolean(payload.ok);
        const path = String(payload.path ?? "");
        const httpPort = Number(payload.httpPort ?? 28185);
        const streamToken = String(payload.streamToken ?? "");
        const totalBytes = Number(payload.totalBytes ?? 0);
        const mimeType = String(payload.mimeType ?? "video/mp4");
        let savedLanHost: string | undefined;
        try {
          const raw = localStorage.getItem("bridgeos.lastLanEndpoint");
          if (raw) savedLanHost = (JSON.parse(raw) as { host?: string }).host;
        } catch {
          // ignore
        }
        const directHost =
          transportModeRef.current === "usb"
            ? "127.0.0.1"
            : lanDevicesRef.current[0]?.host ||
              (lastTargetRef.current?.mode === "lan" ? lastTargetRef.current.host : undefined) ||
              telemetryRef.current?.ipAddress ||
              savedLanHost ||
              undefined;
        if (ok && streamToken && directHost) {
          void invoke<{ sessionId: string; url: string }>("media_proxy_open", {
            path,
            mimeType,
            totalBytes,
            directAddr: `${directHost}:${httpPort}`,
            directToken: streamToken,
          }).then(({ sessionId, url }) => {
            activeStreamSessionRef.current = {
              sessionId,
              path,
              startedAt: performance.now(),
              firstByteAt: null,
              bytesReceived: 0,
              totalBytes,
              chunkCount: 0,
            };
            setStreamDiagnostics({
              sessionId,
              state: "Initial buffering",
              bytesReceived: 0,
              totalBytes,
              chunkCount: 0,
              rateBps: 0,
              ttfbMs: null,
              direct: true,
            });
            setQuickLookStreamUrl(url);
          });
        } else {
          // Fallback to WebRTC/WS chunked proxy
          void invoke<{ sessionId: string; url: string }>("media_proxy_open", {
            path,
            mimeType,
            totalBytes,
          }).then(({ sessionId, url }) => {
            activeStreamSessionRef.current = {
              sessionId,
              path,
              startedAt: performance.now(),
              firstByteAt: null,
              bytesReceived: 0,
              totalBytes,
              chunkCount: 0,
            };
            setStreamDiagnostics({
              sessionId,
              state: "Initial buffering",
              bytesReceived: 0,
              totalBytes,
              chunkCount: 0,
              rateBps: 0,
              ttfbMs: null,
            });
            setQuickLookStreamUrl(url);
          });
        }
        break;
      }
      case "files.stream_res": {
        const ok = Boolean(payload.ok);
        const reqId = String(payload.reqId ?? "");
        const dataB64 = String(payload.dataB64 ?? "");
        const total = Number(payload.totalBytes ?? 0);
        const mime = String(payload.mimeType ?? "video/mp4");
        const err = typeof payload.error === "string" ? payload.error : null;
        if (reqId && isTauriRuntime()) {
          void invoke("media_proxy_fulfill", {
            reqId,
            dataB64,
            totalBytes: total,
            mimeType: mime,
            ok,
            error: err,
          }).catch(() => {});
          const sess = activeStreamSessionRef.current;
          if (sess) {
            const now = performance.now();
            if (ok && dataB64) {
              const approxBytes = Math.floor((dataB64.length * 3) / 4);
              if (sess.firstByteAt == null) sess.firstByteAt = now;
              sess.bytesReceived += approxBytes;
              sess.chunkCount += 1;
              if (total > 0) sess.totalBytes = total;
              const elapsedSec = Math.max(0.05, (now - sess.startedAt) / 1000);
              setStreamDiagnostics({
                sessionId: sess.sessionId,
                state: "Initial buffering",
                bytesReceived: sess.bytesReceived,
                totalBytes: sess.totalBytes,
                chunkCount: sess.chunkCount,
                rateBps: Math.round(sess.bytesReceived / elapsedSec),
                ttfbMs: Math.round((sess.firstByteAt ?? now) - sess.startedAt),
              });
            } else if (!ok) {
              setStreamDiagnostics((prev) =>
                prev ? { ...prev, state: "Failed", error: err ?? "Stream error" } : null,
              );
            }
          }
        }
        break;
      }
      case "sms.threads_res":
        if (Array.isArray(payload.threads)) setSmsThreads(payload.threads as SmsThread[]);
        break;
      case "sms.messages_res":
        if (typeof payload.threadId === "string" && Array.isArray(payload.messages)) {
          setMessagesByThread((prev) => ({
            ...prev,
            [String(payload.threadId)]: payload.messages as SmsMessage[],
          }));
        }
        break;
      case "sms.send_res":
        setSmsStatusNote(
          payload.ok ? "SMS sent via Android." : `SMS failed: ${String(payload.error ?? "Permission denied")}`,
        );
        break;
      case "mirror.status": {
        const running = Boolean(payload.running);
        setRemoteControlActive(running);
        if (typeof payload.note === "string") setMirrorStatusNote(payload.note);
        if (typeof payload.accessibilityEnabled === "boolean") {
          setMirrorAccessibilityEnabled(payload.accessibilityEnabled);
        }
        if (typeof payload.encoderName === "string") setMirrorEncoderName(payload.encoderName);
        if (typeof payload.streamMode === "string") setMirrorStreamMode(payload.streamMode);
        if (
          typeof payload.captureFps === "number" ||
          typeof payload.sentFps === "number" ||
          typeof payload.droppedFrames === "number"
        ) {
          setAndroidMirrorStats({
            captureFps: Number(payload.captureFps ?? payload.fps ?? 0),
            encoderFps: Number(payload.fps ?? 0),
            sentFps: Number(payload.sentFps ?? 0),
            droppedFrames: Number(payload.droppedFrames ?? 0),
            queueDepth: Number(payload.queueDepth ?? 0),
            gesturesCompleted: Number(payload.gesturesCompleted ?? 0),
            gesturesCancelled: Number(payload.gesturesCancelled ?? 0),
          });
        }
        if (
          typeof payload.width === "number" ||
          typeof payload.height === "number" ||
          typeof payload.fps === "number" ||
          typeof payload.bitrateBps === "number"
        ) {
          setRemoteDiagnostics((prev) => ({
            ...prev,
            running,
            ...(typeof payload.width === "number" ? { width: payload.width } : {}),
            ...(typeof payload.height === "number" ? { height: payload.height } : {}),
            ...(typeof payload.fps === "number" ? { fps: payload.fps } : {}),
            ...(typeof payload.bitrateBps === "number" ? { bitrateBps: payload.bitrateBps } : {}),
            ...(typeof payload.encoderName === "string" ? { encoderName: payload.encoderName } : {}),
            ...(rttMsRef.current !== undefined ? { latencyMs: rttMsRef.current } : {}),
          }));
        }
        if (!running) {
          videoDecoderRef.current?.reset();
        }
        break;
      }
      default:
        break;
    }
  }, [refreshLocalState]);

  useEffect(() => {
    refreshLocalState();
    if (!isTauriRuntime()) return;

    if (!videoDecoderRef.current) {
      videoDecoderRef.current = new H264CanvasDecoder({
        onMetrics: (m) => {
          setDecodedMetrics(m);
          if (!scrcpyRunningRef.current) {
            setRemoteControlActive(true);
            setRemoteDiagnostics((prev) => ({
              ...prev,
              running: true,
              width: m.width,
              height: m.height,
              fps: m.fps,
              bitrateBps: m.bitrateBps,
              framesDropped: m.framesDropped,
              latencyMs: rttMsRef.current ?? m.decodeTimeMs,
            }));
          }
        },
        onRequestKeyframe: () => {
          if (scrcpyRunningRef.current) {
            desktopApi.requestScrcpyKeyframe().catch(() => {});
          } else {
            sendMessageRef.current("mirror.keyframe_req", {}).catch(() => {});
          }
        },
      });
    }
    let unsubVideo: (() => void) | undefined;
    desktopApi
      .subscribeVideoStream((pkt) => {
        videoDecoderRef.current?.pushPacket(pkt);
      })
      .then((fn) => {
        unsubVideo = fn;
      })
      .catch(() => {});

    let unlistenMsg: (() => void) | undefined;
    let unlistenTransport: (() => void) | undefined;
    let unlistenLan: (() => void) | undefined;

    import("@tauri-apps/api/event").then(async ({ listen }) => {
      unlistenMsg = await listen<string>("bridge://message", (e) => {
        handleInboundRawMessage(e.payload);
      });
      unlistenTransport = await listen<{
        connected: boolean;
        mode: TransportMode;
        endpoint?: string;
        lastError?: string;
      }>("bridge://transport-status", (e) => {
        if (e.payload.connected) {
          setTransportMode(e.payload.mode);
          setTransportEndpoint(e.payload.endpoint);
          setTransportError(e.payload.lastError);
          setAuthFailureCode(undefined);
          setAuthState("authenticating");
        } else {
          setTransportMode("disconnected");
          setAuthState("unauthenticated");
          setActivePeerId(undefined);
          setRemoteControlActive(false);
          setDecodedMetrics(null);
          setAndroidMirrorStats(null);
          videoDecoderRef.current?.reset();
          setTransportEndpoint(e.payload.endpoint);
          setTransportError(e.payload.lastError);
        }
      });
      unlistenLan = await listen<DiscoveredLanDevice>("bridge://lan-discovered", (e) => {
        setLanDevices((prev) => [
          e.payload,
          ...prev.filter((d) => d.deviceId !== e.payload.deviceId),
        ]);
      });
    });

    const interval = setInterval(() => {
      desktopApi.getScrcpyStatus().then(setScrcpyStatus).catch(() => {});
      desktopApi.listAdbDevices().then(setAdbDevices).catch(() => {});
      desktopApi.listDiscoveredLan().then(setLanDevices).catch(() => {});
      if (rtcRef.current) {
        rtcRef.current.getStatsSummary().then(setRemoteDiagnostics).catch(() => {});
        rtcRef.current.getIceDiagnostics().then(setRemoteIceDiag).catch(() => {});
      } else {
        setRemoteIceDiag(null);
      }
    }, 1500);

    return () => {
      unsubVideo?.();
      unlistenMsg?.();
      unlistenTransport?.();
      unlistenLan?.();
      clearInterval(interval);
    };
  }, [handleInboundRawMessage, refreshLocalState]);

  // Automatic mutual auth.challenge on transport open + 8s handshake timeout
  useEffect(() => {
    if (!isTauriRuntime() && transportMode !== "webrtc_direct" && transportMode !== "webrtc_turn") {
      return;
    }
    if (transportMode === "disconnected" || authState !== "authenticating") {
      return;
    }
    let cancelled = false;
    const id = identityRef.current;
    if (id) {
      const corrId = crypto.randomUUID().slice(0, 8);
      console.info(`[BridgeOS][AUTH:${corrId}] Sending auth.challenge over ${transportMode}`);
      sendMessage("auth.challenge", {
        correlationId: corrId,
        nonce: randomNonceB64(18),
        publicKeySpkiB64: id.publicKeySpkiB64,
        deviceName: id.deviceName,
        fingerprint: id.fingerprint,
        protocolVersion: PROTOCOL_VERSION,
      }).catch((err) => {
        if (!cancelled) {
          setAuthState("error");
          setAuthFailureCode("WEBSOCKET_CONNECT_FAILED");
          setTransportError(`WEBSOCKET_CONNECT_FAILED: Failed to send auth.challenge (${String(err)})`);
        }
      });
    }

    const timer = setTimeout(() => {
      if (!cancelled && authStateRef.current === "authenticating") {
        setAuthState("error");
        setAuthFailureCode("HANDSHAKE_TIMEOUT");
        setTransportError(
          "HANDSHAKE_TIMEOUT: Transport connected, but Android did not respond to auth.challenge within 8s. Ensure BridgeOS is open/active on phone.",
        );
      }
    }, 8000);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [authState, sendMessage, transportMode]);

  // Auto-reconnect on unexpected transport drop (USB / LAN / Remote WebRTC) + Mac network switch/wake recovery
  useEffect(() => {
    if (!isTauriRuntime()) return;
    if (isAuthenticatedSession(transportMode, authState)) {
      const pingTimer = setInterval(() => {
        sendMessage("session.ping", { sentAt: Date.now() }).catch(() => {});
      }, 10_000);
      return () => clearInterval(pingTimer);
    }
    if (transportMode !== "disconnected") {
      return;
    }

    if (!settings.autoReconnect || manualDisconnectRef.current || !lastTargetRef.current) {
      return;
    }

    let cancelled = false;
    let attempt = 0;
    const tryReconnect = async () => {
      while (!cancelled && attempt < 5) {
        const delayMs = Math.min(30_000, 2000 * 2 ** attempt);
        attempt++;
        await new Promise((r) => setTimeout(r, delayMs));
        if (cancelled || manualDisconnectRef.current || !lastTargetRef.current) return;
        try {
          const target = lastTargetRef.current;
          if (target.mode === "usb") {
            await desktopApi.connectUsbBridge(target.serial);
          } else if (target.mode === "lan") {
            await desktopApi.connectLanBridge(target.host, target.port);
          } else {
            await handleConnectRemote(target.deviceId);
            await new Promise((r) => setTimeout(r, 9000));
            if (cancelled) return;
            if (transportModeRef.current === "disconnected") {
              throw new Error("Remote WebRTC did not open within 9s");
            }
          }
          return;
        } catch {
          // retry with exponential backoff up to 5 attempts
        }
      }
    };
    tryReconnect();
    return () => {
      cancelled = true;
    };
  }, [authState, sendMessage, settings.autoReconnect, transportMode]);

  // Zero-touch auto-discovery & reconnect on fresh launch or when lastTargetRef is unavailable
  // Priority: USB (ADB ready) -> LAN (discovered or saved IP) -> Remote WebRTC
  useEffect(() => {
    if (
      transportMode !== "disconnected" ||
      !settings.autoReconnect ||
      manualDisconnectRef.current ||
      pairedDevices.length === 0
    ) {
      return;
    }

    let cancelled = false;
    let attempt = 0;

    const tryZeroTouchConnect = async () => {
      while (!cancelled && transportModeRef.current === "disconnected" && !manualDisconnectRef.current) {
        const delayMs = attempt === 0 ? 500 : Math.min(30_000, 2500 * 2 ** (attempt - 1));
        attempt++;
        await new Promise((r) => setTimeout(r, delayMs));
        if (
          cancelled ||
          transportModeRef.current !== "disconnected" ||
          manualDisconnectRef.current ||
          pairedRef.current.length === 0
        ) {
          return;
        }

        const primaryDevice = pairedRef.current[0];
        try {
          const readyUsb = adbDevicesRef.current.find((d) => d.state === "device" && isPhysicalUsbSerial(d.serial));
          if (readyUsb) {
            await desktopApi.connectUsbBridge(readyUsb.serial);
            return;
          }

          let savedLan: { host?: string; port?: number } | null = null;
          try {
            const raw = localStorage.getItem("bridgeos.lastLanEndpoint");
            if (raw) savedLan = JSON.parse(raw) as { host?: string; port?: number };
          } catch {
            // ignore
          }
          const lanHost = lanDevicesRef.current[0]?.host || savedLan?.host;
          const lanPort = lanDevicesRef.current[0]?.port || savedLan?.port || 28183;
          if (lanHost) {
            try {
              lastTargetRef.current = { mode: "lan", host: lanHost, port: lanPort };
              await desktopApi.connectLanBridge(lanHost, lanPort);
              return;
            } catch {
              // Saved LAN IP unreachable (likely on different network); fall through to Remote
            }
          }

          if (attempt >= 2 && primaryDevice?.deviceId && settings.signalingUrl) {
            await handleConnectRemote(primaryDevice.deviceId);
            await new Promise((r) => setTimeout(r, 9000));
            if (cancelled || transportModeRef.current !== "disconnected") return;
          }
        } catch {
          // Retry with exponential backoff
        }
      }
    };

    tryZeroTouchConnect();
    return () => {
      cancelled = true;
    };
  }, [adbDevices.length, lanDevices.length, pairedDevices.length, settings.autoReconnect, settings.signalingUrl, transportMode]);

  // Listen to Mac network changes (online/offline) and Mac sleep/wake clock jumps for WebRTC recovery
  useEffect(() => {
    const onOnline = () => {
      if (transportModeRef.current === "webrtc_direct" || transportModeRef.current === "webrtc_turn") {
        rtcRef.current?.handleHostNetworkChange().catch(() => {});
      }
    };
    let lastBeat = Date.now();
    const wakeCheck = setInterval(() => {
      const now = Date.now();
      if (now - lastBeat > 15_000) {
        if (transportModeRef.current === "webrtc_direct" || transportModeRef.current === "webrtc_turn") {
          rtcRef.current?.handleHostNetworkChange().catch(() => {});
        }
      }
      lastBeat = now;
    }, 5000);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("online", onOnline);
      clearInterval(wakeCheck);
    };
  }, []);

  // Attach incoming WebRTC VoIP audio stream to hidden audio sink
  useEffect(() => {
    if (voipAudioElRef.current) {
      voipAudioElRef.current.srcObject = remoteAudioStream;
    }
  }, [remoteAudioStream]);

  // Background Cloudflare room presence monitor for cross-network auto-discovery
  useEffect(() => {
    if (!isTauriRuntime() || !identity || !settings.signalingUrl.trim()) return;
    if (remoteConnecting || transportMode === "webrtc_direct" || transportMode === "webrtc_turn") return;

    const monitors: RemotePresenceMonitor[] = [];
    let cancelled = false;
    const activeDevices = pairedDevices.filter((d) => !d.revoked);

    Promise.all(
      activeDevices.map(async (dev) => {
        const roomId = await computeSignalingRoomId(identity.deviceId, dev.deviceId);
        if (cancelled) return;
        const mon = new RemotePresenceMonitor({
          signalingUrl: settings.signalingUrl.trim(),
          roomId,
          localDeviceId: identity.deviceId,
          targetDeviceId: dev.deviceId,
          publicKeySpkiB64: identity.publicKeySpkiB64,
          signFn: (canonical) => desktopApi.signCanonicalPayload(canonical),
          onPresenceChange: (peerId, online) => {
            setRemotePeerOnline((prev) => ({ ...prev, [peerId]: online }));
          },
        });
        monitors.push(mon);
        mon.start();
      }),
    ).catch(() => {});

    return () => {
      cancelled = true;
      monitors.forEach((m) => m.stop());
    };
  }, [identity, pairedDevices, remoteConnecting, settings.signalingUrl, transportMode]);

  // Automatic cross-network discovery & connection when USB/LAN are unavailable and phone is online on Cloudflare
  useEffect(() => {
    if (!isTauriRuntime() || !identity || !settings.signalingUrl.trim()) return;
    if (!settings.autoReconnect || manualDisconnectRef.current || remoteConnecting) return;
    if (transportMode !== "disconnected") return;
    const hasReadyUsb = adbDevices.some((d) => d.state === "device" && isPhysicalUsbSerial(d.serial));
    if (hasReadyUsb || lanDevices.length > 0) return;

    const onlinePeer = pairedDevices.find((d) => !d.revoked && remotePeerOnline[d.deviceId]);
    if (!onlinePeer) return;
    const now = Date.now();
    if (now - lastAutoRemoteAttemptRef.current < 15_000) return;
    const timer = window.setTimeout(() => {
      if (
        transportModeRef.current !== "disconnected" ||
        manualDisconnectRef.current ||
        lanDevicesRef.current.length > 0 ||
        adbDevicesRef.current.some((d) => d.state === "device" && isPhysicalUsbSerial(d.serial))
      ) {
        return;
      }
      lastAutoRemoteAttemptRef.current = Date.now();
      handleConnectRemote(onlinePeer.deviceId).catch(() => {});
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [
    adbDevices,
    identity,
    lanDevices.length,
    pairedDevices,
    remotePeerOnline,
    settings.autoReconnect,
    settings.signalingUrl,
    transportMode,
  ]);

  // Clipboard polling on Mac when sync enabled and authenticated
  useEffect(() => {
    if (!isTauriRuntime() || !isAuthenticatedSession(transportMode, authState) || !settings.clipboardSyncEnabled) {
      return;
    }
    const timer = setInterval(async () => {
      try {
        const text = await desktopApi.readLocalClipboard();
        const bytes = new TextEncoder().encode(text).byteLength;
        if (!text || bytes > MAX_CLIPBOARD_BYTES) return;
        const hash = await sha256Hex(text);
        if (hash === lastClipboardHashRef.current) return;
        lastClipboardHashRef.current = hash;
        await sendMessage("clipboard.sync", {
          text,
          sha256: hash,
          byteLength: bytes,
          isSensitive: false,
        });
      } catch {
        // ignore empty/non-text pasteboard
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [authState, sendMessage, settings.clipboardSyncEnabled, transportMode]);

  const handleEmergencyDisconnect = async () => {
    manualDisconnectRef.current = true;
    lastTargetRef.current = null;
    setRemoteConnecting(false);
    rtcRef.current?.close();
    setRemoteStream(null);
    setRemoteAudioStream(null);
    setRemoteIceDiag(null);
    setVoipActive(false);
    setRemoteControlActive(false);
    setDecodedMetrics(null);
    setMirrorStatusNote("");
    videoDecoderRef.current?.reset();
    if (isTauriRuntime()) {
      await desktopApi.emergencyDisconnect();
    }
    setTransportMode("disconnected");
    setAuthState("unauthenticated");
    setAuthFailureCode(undefined);
    setActivePeerId(undefined);
    setTransportEndpoint(undefined);
    refreshLocalState();
  };

  const handleConnectRemote = async (targetDeviceId: string) => {
    if (!identity || !settings.signalingUrl.trim()) return;
    manualDisconnectRef.current = false;
    lastTargetRef.current = { mode: "remote", deviceId: targetDeviceId };
    setRemoteConnecting(true);
    rtcRef.current?.close();
    const ctrl = new RemoteWebRtcController({
      onControlMessage: handleInboundRawMessage,
      onRemoteStream: setRemoteStream,
      onRemoteAudioStream: setRemoteAudioStream,
      onPeerPresence: (online) =>
        setRemotePeerOnline((prev) => ({ ...prev, [targetDeviceId]: online })),
      onStateChange: (mode, error) => {
        if (mode === "disconnected" && error) {
          setRemoteConnecting(false);
        }
        setTransportMode(mode);
        setTransportEndpoint(mode === "webrtc_turn" ? "Cloudflare + TURN Relay" : mode === "webrtc_direct" ? "Cloudflare + WebRTC P2P" : undefined);
        setAuthState(mode === "disconnected" ? "unauthenticated" : "authenticating");
        setAuthFailureCode(undefined);
        setTransportError(error);
      },
      signFn: (canonical) => desktopApi.signCanonicalPayload(canonical),
    });
    rtcRef.current = ctrl;
    const roomId = await computeSignalingRoomId(identity.deviceId, targetDeviceId);
    await ctrl.connect({
      signalingUrl: settings.signalingUrl.trim(),
      roomId,
      localDeviceId: identity.deviceId,
      targetDeviceId,
      publicKeySpkiB64: identity.publicKeySpkiB64,
      ...(settings.customTurnUrls
        ? {
            customTurn: {
              urls: settings.customTurnUrls,
              username: settings.customTurnUsername,
              credential: settings.customTurnCredential,
            },
          }
        : {}),
    });
    setActivePeerId(targetDeviceId);
  };

  const handleUploadPick = async () => {
    if (!isTauriRuntime()) return;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ multiple: false });
    if (!picked || typeof picked !== "string") return;

    const [sha256, totalBytes] = await desktopApi.computeFileSha256(picked);
    const fileName = picked.split("/").pop() || "upload.bin";
    const transferId = crypto.randomUUID();
    const isRemote = transportMode === "webrtc_direct" || transportMode === "webrtc_turn";
    const chunkSize = isRemote ? MAX_WEBRTC_FILE_CHUNK_BYTES : MAX_FILE_CHUNK_BYTES;
    const totalChunks = Math.max(1, Math.ceil(totalBytes / chunkSize));

    const entry: FileTransferState = {
      transferId,
      direction: "upload",
      fileName,
      remotePath: currentPath === "/" ? `/${fileName}` : `${currentPath}/${fileName}`,
      localPath: picked,
      totalBytes,
      transferredBytes: 0,
      chunkSize,
      completedChunks: 0,
      totalChunks,
      sha256Expected: sha256,
      status: "active",
      bytesPerSecond: 0,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    };
    setTransfers((prev) => [entry, ...prev]);

    transferFlagsRef.current.set(transferId, "active");
    await sendMessage("files.transfer_init", {
      transferId,
      direction: "upload",
      fileName,
      remotePath: entry.remotePath,
      totalBytes,
      sha256,
    });

    for (let offset = 0, idx = 0; offset < totalBytes; offset += chunkSize, idx++) {
      while (transferFlagsRef.current.get(transferId) === "paused") {
        await new Promise((r) => setTimeout(r, 250));
      }
      if (isRemote && rtcRef.current) {
        let waits = 0;
        while (rtcRef.current.getDataChannelBufferedAmount() > 262_144 && waits < 300) {
          await new Promise((r) => setTimeout(r, 30));
          waits++;
        }
      }
      if (transferFlagsRef.current.get(transferId) === "cancelled") {
        setTransfers((prev) =>
          prev.map((t) => (t.transferId === transferId ? { ...t, status: "cancelled" } : t)),
        );
        return;
      }
      const dataB64 = await desktopApi.readFileChunkB64(picked, offset, chunkSize);
      await sendMessage("files.transfer_chunk", {
        transferId,
        chunkIndex: idx,
        offset,
        totalBytes,
        dataB64,
      });
      setTransfers((prev) =>
        prev.map((t) =>
          t.transferId === transferId
            ? {
                ...t,
                transferredBytes: Math.min(totalBytes, offset + chunkSize),
                completedChunks: idx + 1,
                updatedAt: Date.now(),
              }
            : t,
        ),
      );
    }

    await sendMessage("files.transfer_complete", { transferId, sha256 });
    setTransfers((prev) =>
      prev.map((t) =>
        t.transferId === transferId ? { ...t, status: "verifying" } : t,
      ),
    );
  };

  const handleTransferControl = async (
    transferId: string,
    action: "pause" | "resume" | "cancel" | "retry",
  ) => {
    const t = transfers.find((item) => item.transferId === transferId);
    if (!t) return;
    if (action === "pause") {
      transferFlagsRef.current.set(transferId, "paused");
      setTransfers((prev) =>
        prev.map((item) => (item.transferId === transferId ? { ...item, status: "paused" } : item)),
      );
    } else if (action === "resume" || action === "retry") {
      transferFlagsRef.current.set(transferId, "active");
      setTransfers((prev) =>
        prev.map((item) => (item.transferId === transferId ? { ...item, status: "active" } : item)),
      );
      if (t.direction === "download") {
        await sendMessage("files.transfer_init", {
          transferId: t.transferId,
          direction: "download",
          remotePath: t.remotePath,
          fileName: t.fileName,
          offset: t.transferredBytes,
        });
        return;
      }
    } else if (action === "cancel") {
      transferFlagsRef.current.set(transferId, "cancelled");
      setTransfers((prev) =>
        prev.map((item) =>
          item.transferId === transferId ? { ...item, status: "cancelled" } : item,
        ),
      );
    }
    await sendMessage("files.transfer_control", { transferId, action }).catch(() => {});
  };

  const handleDownloadFile = async (entry: FileEntry) => {
    const rawTarget = entry.contentUri || entry.path;
    const isContentUri = rawTarget.startsWith("content://");
    let remoteTarget = rawTarget;
    if (!isContentUri) {
      const safe = sanitizeRemotePath(entry.path);
      if (!safe.ok) return;
      remoteTarget = safe.normalized;
    }
    const transferId = crypto.randomUUID();
    const isRemote = transportMode === "webrtc_direct" || transportMode === "webrtc_turn";
    const chunkSize = isRemote ? MAX_WEBRTC_FILE_CHUNK_BYTES : MAX_FILE_CHUNK_BYTES;
    setTransfers((prev) => [
      {
        transferId,
        direction: "download",
        fileName: entry.name,
        remotePath: remoteTarget,
        localPath: "",
        totalBytes: entry.sizeBytes,
        transferredBytes: 0,
        chunkSize,
        completedChunks: 0,
        totalChunks: Math.max(1, Math.ceil(entry.sizeBytes / chunkSize)),
        status: "active",
        bytesPerSecond: 0,
        startedAt: Date.now(),
        updatedAt: Date.now(),
      },
      ...prev,
    ]);
    await sendMessage("files.transfer_init", {
      transferId,
      direction: "download",
      remotePath: remoteTarget,
      fileName: entry.name,
    });
  };

  const connected = isAuthenticatedSession(transportMode, authState);

  const handleSendUsbPairOffer = async () => {
    try {
      const offer = await desktopApi.generatePairingQr(settings.signalingUrl || undefined);
      setPairingOffer(offer);
      const corrId = crypto.randomUUID().slice(0, 8);
      console.info(`[BridgeOS][PAIR:${corrId}] Sending signed pair.qr_offer over ${transportMode}`);
      await sendMessage("pair.qr_offer", {
        correlationId: corrId,
        offer,
      });
      setTransportError("Sent pairing request to phone — tap 'Approve & Pair' on your Android screen.");
    } catch (err) {
      setTransportError(`USB_PAIR_SEND_FAILED: ${String(err)}`);
    }
  };

  const handleAttachCanvas = useCallback((canvas: HTMLCanvasElement | null) => {
    const changed = videoDecoderRef.current?.isAttachedCanvas(canvas) === false;
    videoDecoderRef.current?.attachCanvas(canvas);
    if (canvas && changed) {
      if (scrcpyRunningRef.current) {
        desktopApi.requestScrcpyKeyframe().catch(() => {});
      } else {
        sendMessageRef.current("mirror.keyframe_req", {}).catch(() => {});
      }
    }
  }, []);

  const handleRequestKeyframe = useCallback(() => {
    if (scrcpyRunningRef.current) {
      desktopApi.requestScrcpyKeyframe().catch(() => {});
    } else {
      sendMessageRef.current("mirror.keyframe_req", {}).catch(() => {});
    }
  }, []);

  const handleStartScrcpy = useCallback(
    async (opts: Parameters<typeof desktopApi.startScrcpyMirror>[0]) => {
      videoDecoderRef.current?.reset();
      setDecodedMetrics(null);
      const st = await desktopApi.startScrcpyMirror(opts);
      setScrcpyStatus(st);
    },
    [],
  );

  const handleStopScrcpy = useCallback(async () => {
    videoDecoderRef.current?.reset();
    setDecodedMetrics(null);
    const st = await desktopApi.stopScrcpyMirror();
    setScrcpyStatus(st);
  }, []);

  useEffect(() => {
    const tabMap: Record<string, NavTab> = {
      "1": "home",
      "2": "mirror",
      "3": "clipboard",
      "4": "notifications",
      "5": "phone",
      "6": "calls",
      "7": "messages",
      "8": "files",
      "9": "gallery",
      ",": "settings",
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      const next = tabMap[e.key];
      if (next) {
        e.preventDefault();
        setActiveTab(next);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="app-shell">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        transportMode={transportMode}
        authState={authState}
        scrcpyStatus={scrcpyStatus}
        mirrorPresentedFps={decodedMetrics?.renderedFps ?? null}
        mirrorHasPresentedFrame={Boolean(decodedMetrics?.hasFirstFrame)}
        adbConnected={adbDevices.some((d) => d.state === "device" && isPhysicalUsbSerial(d.serial))}
        unreadNotifications={notifications.length}
        activeTransfers={transfers.filter((t) => t.status === "active").length}
        onEmergencyDisconnect={handleEmergencyDisconnect}
      />

      <main className="main-area">
        <audio ref={voipAudioElRef} autoPlay style={{ display: "none" }} />

        {activeCall && activeCall.state !== "idle" && activeCall.state !== "disconnected" && (
          <div className="continuity-call-banner">
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span
                className={`status-dot ${activeCall.state === "ringing_incoming" ? "amber" : "green"}`}
              />
              <span>
                {activeCall.state === "ringing_incoming"
                  ? "Incoming Cellular Call"
                  : `Call ${activeCall.state.toUpperCase()}`}
                {" · "}
                <strong>{activeCall.contactName || activeCall.number || "Unknown"}</strong>
                {activeCall.contactName && activeCall.number ? ` (${activeCall.number})` : ""}
              </span>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              {activeCall.state === "ringing_incoming" ? (
                <>
                  <button
                    type="button"
                    className="btn btn-green"
                    onClick={() => sendMessage("calls.action_req", { type: "answer" })}
                  >
                    Answer
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => sendMessage("calls.action_req", { type: "reject" })}
                  >
                    Reject
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className="btn" onClick={() => setActiveTab("phone")}>
                    Open Phone
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => sendMessage("calls.action_req", { type: "end" })}
                  >
                    End Call
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {(remoteControlActive || scrcpyStatus?.running) && (
          <div className="remote-banner">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <span className="status-dot green" />
              {scrcpyStatus?.running
                ? decodedMetrics?.hasFirstFrame
                  ? `iPhone-Style Mirror Live · ${decodedMetrics.width}×${decodedMetrics.height} @ ${decodedMetrics.renderedFps} FPS`
                  : `Starting Mirror Session (PID ${scrcpyStatus.pid ?? "N/A"}) · decoding first frame…`
                : "Remote Screen Mirroring Active (WebRTC MediaProjection)"}
            </span>
            <button type="button" className="btn btn-danger" onClick={handleEmergencyDisconnect}>
              Stop Now
            </button>
          </div>
        )}

        <header className="topbar">
          <div className="topbar-title">
            {activeTab === "mirror" ? "Screen Mirror" : activeTab}
          </div>
          <div className="topbar-actions">
            {telemetry && (
              <span className="pill">
                <span className={`status-dot ${telemetry.batteryPercent > 20 ? "green" : "amber"}`} />
                {telemetry.batteryPercent}%{telemetry.isCharging ? " ⚡" : ""}
              </span>
            )}
            {adbDevices.some((d) => d.state === "device" && isPhysicalUsbSerial(d.serial)) && (
              <span className="pill ok">USB Ready</span>
            )}
            {scrcpyStatus?.running && (
              <span className={`pill ${decodedMetrics?.hasFirstFrame ? "ok" : "warn"}`}>
                {decodedMetrics?.hasFirstFrame
                  ? `Mirror Live · ${decodedMetrics.renderedFps} FPS`
                  : "Mirror Starting…"}
              </span>
            )}
            <span className={`pill ${connected ? "ok" : "warn"}`}>
              <span className={`status-dot ${connected ? "green" : "amber"}`} />
              {connected
                ? transportMode === "usb"
                  ? "Connected · USB"
                  : transportMode === "lan"
                    ? "Connected · Wi-Fi"
                    : "Connected · Remote"
                : transportMode !== "disconnected"
                  ? `${transportMode.toUpperCase()} · ${authFailureCode ?? authState}`
                  : "Offline"}
            </span>
          </div>
        </header>

        <div className="page-scroll">
          <div className="page-container">
          {activeTab === "home" && (
            <HomePage
              identity={identity}
              telemetry={telemetry}
              transportMode={transportMode}
              authState={authState}
              {...(authFailureCode ? { authFailureCode } : {})}
              {...(activePeerId ? { activePeerId } : {})}
              {...(transportEndpoint ? { transportEndpoint } : {})}
              {...(transportError ? { transportError } : {})}
              adbDevices={adbDevices}
              lanDevices={lanDevices}
              pairedDevices={pairedDevices}
              remotePeerOnline={remotePeerOnline}
              remoteIceDiag={remoteIceDiag}
              auditLogs={auditLogs}
              pairingOffer={pairingOffer}
              signalingUrl={settings.signalingUrl}
              onRefreshDiscovery={refreshLocalState}
              onGenerateQr={async () => {
                const offer = await desktopApi.generatePairingQr(settings.signalingUrl || undefined);
                setPairingOffer(offer);
                refreshLocalState();
              }}
              onSendUsbPairOffer={handleSendUsbPairOffer}
              onConnectUsb={async (serial) => {
                try {
                  manualDisconnectRef.current = false;
                  setRemoteConnecting(false);
                  rtcRef.current?.close();
                  lastTargetRef.current = { mode: "usb", serial };
                  await desktopApi.connectUsbBridge(serial);
                } catch (err) {
                  setTransportError(String(err));
                }
              }}
              onConnectLan={async (host, port) => {
                try {
                  manualDisconnectRef.current = false;
                  setRemoteConnecting(false);
                  rtcRef.current?.close();
                  lastTargetRef.current = { mode: "lan", host, port };
                  await desktopApi.connectLanBridge(host, port);
                } catch (err) {
                  setTransportError(String(err));
                }
              }}
              onConnectRemote={handleConnectRemote}
              onDisconnect={handleEmergencyDisconnect}
            />
          )}

          {activeTab === "phone" && (
            <PhonePage
              connected={connected}
              transportMode={transportMode}
              contacts={contacts}
              contactSyncStatus={contactSyncStatus}
              activeCall={activeCall}
              callAudioBridge={callAudioBridge}
              onCallAudioAction={(action) => {
                if (transportMode === "webrtc_direct" || transportMode === "webrtc_turn") {
                  if (action === "stop") {
                    webrtcCallAudioRef.current?.stop();
                    void sendMessage("calls.audio_bridge_req", { action: "stop" });
                    return;
                  }
                  if (!webrtcCallAudioRef.current) {
                    webrtcCallAudioRef.current = new WebRtcCallAudioClient();
                  }
                  const mode = action === "start_duplex" ? "live-duplex" : "passive";
                  const confirmUplink = action === "start_duplex";
                  void sendMessage("calls.audio_bridge_req", {
                    action: "start",
                    mode,
                    confirmUplink,
                  });
                  if (action === "start_duplex") {
                    webrtcCallAudioRef.current
                      .startMicUplink((seq, tsMs, pcmB64) => {
                        void sendMessage("calls.audio_frame", { seq, tsMs, pcmB64 });
                      })
                      .catch((e: unknown) => setCallActionFeedback(String(e)));
                  } else {
                    webrtcCallAudioRef.current.stopMicUplink();
                  }
                  return;
                }
                if (action === "stop") {
                  invoke<CallAudioBridgeStatus>("call_audio_stop")
                    .then((st: CallAudioBridgeStatus) => setCallAudioBridge(st))
                    .catch((e: unknown) => setCallActionFeedback(String(e)));
                  return;
                }
                const mode = action === "start_duplex" ? "live-duplex" : "passive";
                const confirmUplink = action === "start_duplex";
                invoke<CallAudioBridgeStatus>("call_audio_start", {
                  mode,
                  confirmUplink,
                  serial: adbDevices[0]?.serial ?? null,
                })
                  .then((st: CallAudioBridgeStatus) => setCallAudioBridge(st))
                  .catch((e: unknown) => setCallActionFeedback(String(e)));
              }}
              {...(callActionFeedback ? { callActionFeedback } : {})}
              voipActive={voipActive}
              onRefreshContacts={() => sendMessage("contacts.list_req", { syncId: `sync-${Date.now()}` })}
              onRefreshCallStatus={() => sendMessage("calls.status_req", {})}
              onToggleVoip={async (enable) => {
                if (enable) {
                  const micOk = await rtcRef.current?.setVoipMicEnabled(true);
                  await sendMessage("calls.action_req", { type: "voip_start" });
                  setVoipActive(true);
                  if (!micOk) {
                    setCallActionFeedback(
                      "VOIP_START receive-only: Mac microphone permission denied or unavailable",
                    );
                  }
                } else {
                  await rtcRef.current?.setVoipMicEnabled(false);
                  await sendMessage("calls.action_req", { type: "voip_stop" });
                  setVoipActive(false);
                }
              }}
              onCallAction={(action) => sendMessage("calls.action_req", action)}
            />
          )}

          {activeTab === "calls" && (
            <CallsPage
              connected={connected}
              callLogs={callLogs}
              onRefreshLogs={() => sendMessage("calls.logs_req", {})}
              onDialNumber={(number) => {
                setActiveTab("phone");
                sendMessage("calls.action_req", { type: "dial", number });
              }}
            />
          )}

          {activeTab === "messages" && (
            <MessagesPage
              connected={connected}
              threads={smsThreads}
              messagesByThread={messagesByThread}
              {...(smsStatusNote ? { smsStatusNote } : {})}
              onRefreshThreads={() => sendMessage("sms.threads_req", {})}
              onLoadThread={(threadId) => sendMessage("sms.messages_req", { threadId })}
              onSendSms={(address, body) => sendMessage("sms.send_req", { address, body })}
            />
          )}

          {activeTab === "files" && (
            <FilesPage
              connected={connected}
              currentPath={currentPath}
              entries={fileEntries}
              transfers={transfers}
              thumbnails={fileThumbnails}
              isLoading={filesLoading}
              lastLatencyMs={filesLatencyMs}
              canGoBack={dirHistory.idx > 0}
              canGoForward={dirHistory.idx < dirHistory.stack.length - 1}
              onBack={() => {
                if (dirHistory.idx <= 0) return;
                const nextIdx = dirHistory.idx - 1;
                const target = dirHistory.stack[nextIdx] ?? "/";
                setDirHistory({ stack: dirHistory.stack, idx: nextIdx });
                activeDirTargetRef.current = target;
                setCurrentPath(target);
                const cached = dirCacheRef.current.get(target);
                if (cached) setFileEntries(cached);
                else setFilesLoading(true);
                dirReqStartRef.current = performance.now();
                void sendMessage("files.list_req", { path: target });
              }}
              onForward={() => {
                if (dirHistory.idx >= dirHistory.stack.length - 1) return;
                const nextIdx = dirHistory.idx + 1;
                const target = dirHistory.stack[nextIdx] ?? "/";
                setDirHistory({ stack: dirHistory.stack, idx: nextIdx });
                activeDirTargetRef.current = target;
                setCurrentPath(target);
                const cached = dirCacheRef.current.get(target);
                if (cached) setFileEntries(cached);
                else setFilesLoading(true);
                dirReqStartRef.current = performance.now();
                void sendMessage("files.list_req", { path: target });
              }}
              onRefresh={() => {
                dirCacheRef.current.delete(currentPath);
                setFilesLoading(true);
                dirReqStartRef.current = performance.now();
                void sendMessage("files.list_req", { path: currentPath });
              }}
              onRequestThumbnail={(entry) => {
                void sendMessage("files.thumbnail_req", { path: entry.path });
              }}
              onPreview={(entry) => {
                if (activeStreamSessionRef.current) {
                  void invoke("media_proxy_close", { sessionId: activeStreamSessionRef.current.sessionId }).catch(() => {});
                  activeStreamSessionRef.current = null;
                }
                setQuickLookEntry(entry);
                setQuickLookPreview(null);
                setQuickLookLoading(true);
                setQuickLookStreamUrl(null);
                setStreamDiagnostics(null);
                void sendMessage("files.preview_req", { path: entry.path });
              }}
              onNavigate={(path) => {
                const safe = sanitizeRemotePath(path);
                if (!safe.ok) return;
                const target = safe.normalized;
                activeDirTargetRef.current = target;
                if (target !== currentPath) {
                  setDirHistory((prev) => {
                    const sliced = prev.stack.slice(0, prev.idx + 1);
                    if (sliced[sliced.length - 1] === target) return prev;
                    return { stack: [...sliced, target], idx: sliced.length };
                  });
                }
                setCurrentPath(target);
                const cached = dirCacheRef.current.get(target);
                if (cached) {
                  setFileEntries(cached);
                  setFilesLoading(false);
                } else {
                  setFileEntries([]);
                  setFilesLoading(true);
                }
                dirReqStartRef.current = performance.now();
                void sendMessage("files.list_req", { path: target });
              }}
              onSearch={(query) => {
                activeDirTargetRef.current = query ? "" : currentPath;
                setFilesLoading(true);
                dirReqStartRef.current = performance.now();
                void sendMessage("files.list_req", { path: currentPath, query });
              }}
              onUploadPick={() => {
                dirCacheRef.current.delete(currentPath);
                handleUploadPick();
              }}
              onDownload={handleDownloadFile}
              onMkdir={(folderName) => {
                dirCacheRef.current.delete(currentPath);
                void sendMessage("files.mkdir_req", {
                  path: currentPath === "/" ? `/${folderName}` : `${currentPath}/${folderName}`,
                });
              }}
              onRename={(entry, newName) => {
                dirCacheRef.current.delete(currentPath);
                void sendMessage("files.rename_req", { path: entry.path, newName });
              }}
              onDelete={(entry) => {
                dirCacheRef.current.delete(currentPath);
                void sendMessage("files.delete_req", { path: entry.path });
              }}
              onTransferAction={handleTransferControl}
            />
          )}

          {quickLookEntry && (
            <QuickLookModal
              entry={quickLookEntry}
              preview={quickLookPreview}
              loading={quickLookLoading}
              streamUrl={quickLookStreamUrl}
              streamDiagnostics={streamDiagnostics}
              hasPrev={fileEntries.findIndex((f) => f.path === quickLookEntry.path && !f.isDirectory) > 0}
              hasNext={
                (() => {
                  const filesOnly = fileEntries.filter((f) => !f.isDirectory);
                  const idx = filesOnly.findIndex((f) => f.path === quickLookEntry.path);
                  return idx >= 0 && idx < filesOnly.length - 1;
                })()
              }
              onClose={() => {
                if (activeStreamSessionRef.current) {
                  void invoke("media_proxy_close", { sessionId: activeStreamSessionRef.current.sessionId }).catch(() => {});
                  activeStreamSessionRef.current = null;
                }
                setQuickLookEntry(null);
                setQuickLookPreview(null);
                setQuickLookStreamUrl(null);
                setStreamDiagnostics(null);
              }}
              onRetry={() => {
                if (!quickLookEntry) return;
                if (activeStreamSessionRef.current) {
                  void invoke("media_proxy_close", { sessionId: activeStreamSessionRef.current.sessionId }).catch(() => {});
                  activeStreamSessionRef.current = null;
                }
                setQuickLookStreamUrl(null);
                setStreamDiagnostics(null);
                setQuickLookLoading(true);
                if (quickLookEntry.path.startsWith("content://")) {
                  void invoke<{ sessionId: string; url: string }>("media_proxy_open", {
                    path: quickLookEntry.path,
                    mimeType: quickLookEntry.mimeType || "video/mp4",
                    totalBytes: quickLookEntry.sizeBytes,
                  }).then(({ sessionId, url }) => {
                    activeStreamSessionRef.current = {
                      sessionId,
                      path: quickLookEntry.path,
                      startedAt: performance.now(),
                      firstByteAt: null,
                      bytesReceived: 0,
                      totalBytes: quickLookEntry.sizeBytes,
                      chunkCount: 0,
                    };
                    setQuickLookPreview({ ok: true, kind: "video", path: quickLookEntry.path, name: quickLookEntry.name, mimeType: quickLookEntry.mimeType, sizeBytes: quickLookEntry.sizeBytes });
                    setQuickLookLoading(false);
                    setStreamDiagnostics({ sessionId, state: "Initial buffering", bytesReceived: 0, totalBytes: quickLookEntry.sizeBytes, chunkCount: 0, rateBps: 0, ttfbMs: null });
                    setQuickLookStreamUrl(url);
                  });
                } else {
                  void sendMessage("files.preview_req", { path: quickLookEntry.path });
                }
              }}
              onPrev={() => {
                const filesOnly = fileEntries.filter((f) => !f.isDirectory);
                const idx = filesOnly.findIndex((f) => f.path === quickLookEntry.path);
                const prevEntry = idx > 0 ? filesOnly[idx - 1] : undefined;
                if (prevEntry) {
                  if (activeStreamSessionRef.current) {
                    void invoke("media_proxy_close", { sessionId: activeStreamSessionRef.current.sessionId }).catch(() => {});
                    activeStreamSessionRef.current = null;
                  }
                  setQuickLookEntry(prevEntry);
                  setQuickLookPreview(null);
                  setQuickLookLoading(true);
                  setQuickLookStreamUrl(null);
                  setStreamDiagnostics(null);
                  void sendMessage("files.preview_req", { path: prevEntry.path });
                }
              }}
              onNext={() => {
                const filesOnly = fileEntries.filter((f) => !f.isDirectory);
                const idx = filesOnly.findIndex((f) => f.path === quickLookEntry.path);
                const nextEntry = idx >= 0 && idx < filesOnly.length - 1 ? filesOnly[idx + 1] : undefined;
                if (nextEntry) {
                  if (activeStreamSessionRef.current) {
                    void invoke("media_proxy_close", { sessionId: activeStreamSessionRef.current.sessionId }).catch(() => {});
                    activeStreamSessionRef.current = null;
                  }
                  setQuickLookEntry(nextEntry);
                  setQuickLookPreview(null);
                  setQuickLookLoading(true);
                  setQuickLookStreamUrl(null);
                  setStreamDiagnostics(null);
                  void sendMessage("files.preview_req", { path: nextEntry.path });
                }
              }}
              onDownload={handleDownloadFile}
            />
          )}

          {activeTab === "gallery" && (
            <GalleryPage
              connected={connected}
              items={mediaItems}
              previewDataById={previewDataById}
              onRefreshGallery={() => sendMessage("media.gallery_req", { limit: 120 })}
              onRequestPreview={(item) =>
                sendMessage("media.preview_req", {
                  mediaId: item.id,
                  contentUri: item.contentUri,
                  mediaType: item.mediaType,
                  mimeType: item.mimeType,
                })
              }
              onOpenStreamPlayer={(item) => {
                const entry: FileEntry = {
                  id: item.id,
                  name: item.name,
                  path: item.contentUri,
                  parentPath: "/",
                  isDirectory: false,
                  sizeBytes: item.sizeBytes,
                  mimeType: item.mimeType || "video/mp4",
                  modifiedAt: item.takenAt,
                };
                if (activeStreamSessionRef.current) {
                  void invoke("media_proxy_close", { sessionId: activeStreamSessionRef.current.sessionId }).catch(() => {});
                  activeStreamSessionRef.current = null;
                }
                setQuickLookEntry(entry);
                setQuickLookPreview({
                  ok: true,
                  kind: "video",
                  path: item.contentUri,
                  name: item.name,
                  mimeType: item.mimeType || "video/mp4",
                  sizeBytes: item.sizeBytes,
                });
                setQuickLookLoading(false);
                setQuickLookStreamUrl(null);
                setStreamDiagnostics(null);
                if (transportModeRef.current === "lan" || transportModeRef.current === "usb") {
                  void sendMessage("files.stream_token_req", { path: item.contentUri, reqId: `tok-${Date.now()}` });
                } else {
                  void invoke<{ sessionId: string; url: string }>("media_proxy_open", {
                    path: item.contentUri,
                    mimeType: item.mimeType || "video/mp4",
                    totalBytes: item.sizeBytes,
                  }).then(({ sessionId, url }) => {
                    activeStreamSessionRef.current = {
                      sessionId,
                      path: item.contentUri,
                      startedAt: performance.now(),
                      firstByteAt: null,
                      bytesReceived: 0,
                      totalBytes: item.sizeBytes,
                      chunkCount: 0,
                    };
                    setStreamDiagnostics({
                      sessionId,
                      state: "Initial buffering",
                      bytesReceived: 0,
                      totalBytes: item.sizeBytes,
                      chunkCount: 0,
                      rateBps: 0,
                      ttfbMs: null,
                    });
                    setQuickLookStreamUrl(url);
                  });
                }
              }}
              onDownloadMedia={(item) =>
                handleDownloadFile({
                  id: item.id,
                  name: item.name,
                  path: item.contentUri,
                  parentPath: "/",
                  isDirectory: false,
                  sizeBytes: item.sizeBytes,
                  mimeType: item.mimeType,
                  modifiedAt: item.takenAt,
                  contentUri: item.contentUri,
                })
              }
            />
          )}

          {activeTab === "mirror" && (
            <MirrorPage
              connected={connected}
              pairedCount={pairedDevices.length}
              transportMode={transportMode}
              adbDevices={adbDevices}
              scrcpyStatus={scrcpyStatus}
              remoteStream={remoteStream}
              remoteDiagnostics={remoteDiagnostics}
              decodedMetrics={decodedMetrics}
              androidMirrorStats={androidMirrorStats}
              mirrorRunning={remoteControlActive}
              mirrorStatusNote={mirrorStatusNote}
              accessibilityEnabled={mirrorAccessibilityEnabled}
              encoderName={mirrorEncoderName}
              streamMode={mirrorStreamMode}
              onAttachCanvas={handleAttachCanvas}
              onStartScrcpy={handleStartScrcpy}
              onStopScrcpy={handleStopScrcpy}
              onStartRemoteMirror={async (opts) => {
                videoDecoderRef.current?.reset();
                setDecodedMetrics(null);
                setAndroidMirrorStats(null);
                setMirrorStatusNote("Waiting for MediaProjection approval on Android phone...");
                await sendMessage("mirror.start_req", opts);
              }}
              onStopRemoteMirror={async () => {
                videoDecoderRef.current?.reset();
                setRemoteControlActive(false);
                setDecodedMetrics(null);
                setAndroidMirrorStats(null);
                await sendMessage("mirror.stop_req", {});
              }}
              onRequestKeyframe={handleRequestKeyframe}
              onSendRemoteInput={(event: RemoteInputEvent) =>
                sendMessage("mirror.input_event", event as unknown as Record<string, unknown>)
              }
            />
          )}

          {activeTab === "notifications" && (
            <NotificationsPage
              connected={connected}
              notifications={notifications}
              onRefresh={() => sendMessage("notifications.snapshot", { request: true })}
              onDismiss={(key) => {
                setNotifications((prev) => prev.filter((n) => n.key !== key));
                sendMessage("notifications.dismiss_req", { key });
              }}
            />
          )}

          {activeTab === "clipboard" && (
            <ClipboardPage
              connected={connected}
              syncEnabled={settings.clipboardSyncEnabled}
              onToggleSync={(clipboardSyncEnabled) =>
                setSettings((prev) => ({ ...prev, clipboardSyncEnabled }))
              }
              history={clipboardHistory}
              onPushMacClipboard={async (text) => {
                const bytes = new TextEncoder().encode(text).byteLength;
                if (bytes > MAX_CLIPBOARD_BYTES) return;
                const hash = await sha256Hex(text);
                lastClipboardHashRef.current = hash;
                await sendMessage("clipboard.sync", {
                  text,
                  sha256: hash,
                  byteLength: bytes,
                  isSensitive: false,
                });
                setClipboardHistory((prev) => [
                  {
                    id: crypto.randomUUID(),
                    text,
                    sourceDeviceId: identity?.deviceId ?? "mac",
                    timestamp: Date.now(),
                    sha256: hash,
                    byteLength: bytes,
                    isSensitive: false,
                  },
                  ...prev,
                ]);
              }}
              onCopyToMac={(text) => desktopApi.writeLocalClipboard(text)}
            />
          )}

          {activeTab === "settings" && (
            <SettingsPage
              identity={identity}
              settings={settings}
              pairedDevices={pairedDevices}
              auditLogs={auditLogs}
              onUpdateSettings={setSettings}
              onRevokeDevice={async (deviceId) => {
                await sendMessage("session.revoke", { targetDeviceId: deviceId }, deviceId).catch(
                  () => {},
                );
                await desktopApi.revokePairedDevice(deviceId);
                refreshLocalState();
              }}
            />
          )}
          </div>
        </div>
      </main>
    </div>
  );
}

export default App;
