import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Bell,
  Home,
  Keyboard,
  Layers,
  Maximize2,
  Minimize2,
  MonitorSmartphone,
  Play,
  Power,
  RefreshCw,
  Square,
  Volume2,
  VolumeX,
  Zap,
} from "lucide-react";
import type { MirrorDiagnostics, TransportMode } from "@bridgeos/shared-types";
import type { RemoteInputEvent } from "@bridgeos/protocol";
import { formatTelemetryMetric, type AdbDeviceInfo, type ScrcpyStatus } from "../services/bridgeClient";
import type { H264DecoderMetrics } from "../services/h264Decoder";

export interface AndroidMirrorPipelineStats {
  captureFps: number;
  encoderFps: number;
  sentFps: number;
  droppedFrames: number;
  queueDepth: number;
  gesturesCompleted: number;
  gesturesCancelled: number;
}

interface MirrorPageProps {
  connected: boolean;
  pairedCount?: number;
  transportMode: TransportMode;
  adbDevices: AdbDeviceInfo[];
  scrcpyStatus: ScrcpyStatus | null;
  remoteStream: MediaStream | null;
  remoteDiagnostics: Partial<MirrorDiagnostics>;
  decodedMetrics: H264DecoderMetrics | null;
  androidMirrorStats: AndroidMirrorPipelineStats | null;
  mirrorRunning: boolean;
  mirrorStatusNote: string;
  accessibilityEnabled: boolean;
  encoderName: string;
  streamMode: string;
  onAttachCanvas: (canvas: HTMLCanvasElement | null) => void;
  onStartScrcpy: (opts: {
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
  }) => void;
  onStopScrcpy: () => void;
  onStartRemoteMirror: (opts: {
    maxSize: number;
    maxFps: number;
    bitRateBps: number;
    forwardAudio: boolean;
    streamMode: string;
  }) => void;
  onStopRemoteMirror: () => void;
  onRequestKeyframe: () => void;
  onSendRemoteInput: (event: RemoteInputEvent) => void;
}

export function fitAspectBox(
  containerW: number,
  containerH: number,
  mediaW: number,
  mediaH: number,
): { width: number; height: number } {
  const safeCW = Math.max(120, containerW);
  const safeCH = Math.max(160, containerH);
  const aspect = Math.max(0.25, Math.min(4, mediaW / Math.max(1, mediaH)));
  let fitH = safeCH;
  let fitW = Math.round(fitH * aspect);
  if (fitW > safeCW) {
    fitW = safeCW;
    fitH = Math.round(fitW / aspect);
  }
  return { width: Math.max(120, fitW), height: Math.max(160, fitH) };
}

export function MirrorPage({
  connected,
  pairedCount = 0,
  transportMode,
  adbDevices,
  scrcpyStatus,
  remoteStream,
  remoteDiagnostics,
  decodedMetrics,
  androidMirrorStats,
  mirrorRunning,
  mirrorStatusNote,
  accessibilityEnabled,
  encoderName,
  streamMode,
  onAttachCanvas,
  onStartScrcpy,
  onStopScrcpy,
  onStartRemoteMirror,
  onStopRemoteMirror,
  onRequestKeyframe,
  onSendRemoteInput,
}: MirrorPageProps) {
  const isRemoteWebRtc = transportMode === "webrtc_direct" || transportMode === "webrtc_turn";
  const [engine, setEngine] = useState<"local_usb" | "local_wifi" | "embedded">(
    isRemoteWebRtc ? "embedded" : "local_usb",
  );
  const [maxSize, setMaxSize] = useState(720);
  const [maxFps, setMaxFps] = useState(60);
  const [bitRateMbps, setBitRateMbps] = useState(8);
  const [forwardAudio, setForwardAudio] = useState(true);
  const [fullscreenWindow, setFullscreenWindow] = useState(false);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [turnScreenOff, setTurnScreenOff] = useState(false);
  const [inputMode, setInputMode] = useState<"auto" | "uhid" | "sdk" | "disabled">("auto");
  const [isStageFullscreen, setIsStageFullscreen] = useState(false);
  const [isViewportFocused, setIsViewportFocused] = useState(false);
  const [stayAwake, setStayAwake] = useState(true);
  const [wifiHost, setWifiHost] = useState("");
  const [keyDraft, setKeyDraft] = useState("");
  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({ w: 720, h: 560 });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const viewportBoxRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pointerDownRef = useRef(false);
  const lastMoveSentRef = useRef(0);
  const wheelAccumRef = useRef<{ dx: number; dy: number; normX: number; normY: number; timer: number | null }>({
    dx: 0,
    dy: 0,
    normX: 0.5,
    normY: 0.5,
    timer: null,
  });

  useEffect(() => {
    if (isRemoteWebRtc) {
      setEngine("embedded");
    }
  }, [isRemoteWebRtc]);

  const handleCanvasRef = useCallback(
    (node: HTMLCanvasElement | null) => {
      canvasRef.current = node;
      onAttachCanvas(node);
    },
    [onAttachCanvas],
  );

  useEffect(() => {
    return () => onAttachCanvas(null);
  }, [onAttachCanvas]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.srcObject = remoteStream;
    }
  }, [remoteStream]);

  useEffect(() => {
    const onFsChange = () => {
      setIsStageFullscreen(document.fullscreenElement === stageRef.current);
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  useEffect(() => {
    const el = viewportBoxRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const cr = entry.contentRect;
        if (cr.width > 0 && cr.height > 0) {
          setBoxSize({ w: Math.floor(cr.width), h: Math.floor(cr.height) });
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [isStageFullscreen]);

  const toggleStageFullscreen = () => {
    if (document.fullscreenElement === stageRef.current) {
      document.exitFullscreen().catch(() => {});
    } else {
      stageRef.current?.requestFullscreen().catch(() => {});
    }
  };

  const computeNormCoords = (clientX: number, clientY: number, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const normX = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
    const normY = Math.min(1, Math.max(0, (clientY - rect.top) / Math.max(1, rect.height)));
    return { normX, normY };
  };

  const sendPointer = (action: "down" | "move" | "up", clientX: number, clientY: number, el: HTMLElement) => {
    const { normX, normY } = computeNormCoords(clientX, clientY, el);
    onSendRemoteInput({ kind: "pointer", action, normX, normY, pointerId: 0 });
  };

  const handleWheel = (e: React.WheelEvent<HTMLElement>) => {
    const { normX, normY } = computeNormCoords(e.clientX, e.clientY, e.currentTarget);
    const acc = wheelAccumRef.current;
    acc.dx += e.deltaX;
    acc.dy += e.deltaY;
    acc.normX = normX;
    acc.normY = normY;
    if (acc.timer === null) {
      // 210ms cooldown ensures Android's 120ms Accessibility scroll completes with 0 cancellations
      acc.timer = window.setTimeout(() => {
        const deltaX = Math.max(-550, Math.min(550, acc.dx * 2.5));
        const deltaY = Math.max(-550, Math.min(550, acc.dy * 2.5));
        acc.dx = 0;
        acc.dy = 0;
        acc.timer = null;
        if (Math.abs(deltaX) > 4 || Math.abs(deltaY) > 4) {
          onSendRemoteInput({
            kind: "scroll",
            normX: acc.normX,
            normY: acc.normY,
            deltaX,
            deltaY,
          });
        }
      }, 210);
    }
  };

  const handleStageKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!connected || !mirrorRunning) return;
    if (e.metaKey || e.ctrlKey) return;
    if (e.key === "Backspace") {
      e.preventDefault();
      onSendRemoteInput({ kind: "key", action: "press", keyCode: 67, metaState: 0 });
    } else if (e.key === "Enter") {
      e.preventDefault();
      onSendRemoteInput({ kind: "key", action: "press", keyCode: 66, metaState: 0 });
    } else if (e.key === "Escape") {
      e.preventDefault();
      onSendRemoteInput({ kind: "nav", button: "back" });
    } else if (e.key.length === 1) {
      e.preventDefault();
      onSendRemoteInput({ kind: "key", action: "press", keyCode: 0, text: e.key, metaState: 0 });
    }
  };

  const activeW = decodedMetrics?.width ?? remoteDiagnostics.width ?? 720;
  const activeH = decodedMetrics?.height ?? remoteDiagnostics.height ?? 1600;
  const fitted = fitAspectBox(boxSize.w, boxSize.h, activeW, activeH);
  const captureFps = androidMirrorStats?.captureFps ?? remoteDiagnostics.fps ?? 0;
  const encoderFps = androidMirrorStats?.encoderFps ?? captureFps;
  const receivedFps = decodedMetrics?.receivedFps ?? remoteDiagnostics.fps ?? 0;
  const decodedFps = decodedMetrics?.fps ?? remoteDiagnostics.fps ?? 0;
  const renderedFps = decodedMetrics?.renderedFps ?? decodedFps;
  const activeBitrateMbps =
    ((decodedMetrics?.bitrateBps ?? remoteDiagnostics.bitrateBps ?? 0) / 1_000_000).toFixed(1);
  const activeLatency = remoteDiagnostics.latencyMs ?? decodedMetrics?.decodeTimeMs ?? 0;
  const droppedTotal = (decodedMetrics?.framesDropped ?? 0) + (androidMirrorStats?.droppedFrames ?? 0);
  const queueDepth = decodedMetrics?.queueDepth ?? androidMirrorStats?.queueDepth ?? 0;
  const isUsingWebRtc = Boolean(remoteStream) || isRemoteWebRtc;
  const hasH264Frame = Boolean(decodedMetrics && decodedMetrics.framesDecoded > 0);
  const readyAdb = adbDevices.find((d) => d.state === "device" && !d.serial.startsWith("adb-")) ??
    adbDevices.find((d) => d.state === "device");

  const startPrimaryNativeMirror = () => {
    const winX = typeof window !== "undefined" ? Math.max(20, window.screenX + window.outerWidth + 14) : 100;
    const winY = typeof window !== "undefined" ? Math.max(40, window.screenY) : 60;
    const winH = typeof window !== "undefined" ? Math.min(920, Math.max(640, window.outerHeight)) : 800;

    onStartScrcpy({
      ...(engine === "local_usb" && readyAdb?.serial ? { serial: readyAdb.serial } : {}),
      ...(engine === "local_wifi" && wifiHost.trim() ? { tcpipHost: wifiHost.trim() } : {}),
      maxSize,
      maxFps,
      bitRateBps: bitRateMbps * 1_000_000,
      forwardAudio,
      fullscreen: fullscreenWindow,
      stayAwake,
      turnScreenOff,
      alwaysOnTop,
      inputMode,
      windowX: winX,
      windowY: winY,
      windowHeight: winH,
    });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="card">
        <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
          <button
            type="button"
            className={`btn ${engine === "local_usb" ? "btn-primary" : ""}`}
            onClick={() => setEngine("local_usb")}
          >
            <Zap size={14} /> High-FPS USB Mirror (Metal + VideoToolbox)
          </button>
          <button
            type="button"
            className={`btn ${engine === "local_wifi" ? "btn-primary" : ""}`}
            onClick={() => setEngine("local_wifi")}
          >
            Local Wi-Fi Mirror (Metal + VideoToolbox)
          </button>
          <button
            type="button"
            className={`btn ${engine === "embedded" ? "btn-primary" : ""}`}
            onClick={() => setEngine("embedded")}
          >
            <MonitorSmartphone size={14} /> {isRemoteWebRtc ? "Remote WebRTC (Primary)" : "In-App WebRTC / WebCodecs"}
          </button>
        </div>

        <div className="grid-4">
          <div>
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 4 }}>Resolution (Short Edge)</div>
            <select
              className="input"
              value={maxSize}
              onChange={(e) => setMaxSize(Number(e.target.value))}
            >
              <option value={540}>540p (Lowest Latency)</option>
              <option value={720}>720p (720×1600 · Recommended)</option>
              <option value={1080}>1080p (1080×2400 · Native Full HD)</option>
            </select>
          </div>
          <div>
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 4 }}>Frame Rate Target</div>
            <select className="input" value={maxFps} onChange={(e) => setMaxFps(Number(e.target.value))}>
              <option value={30}>30 FPS (Balanced)</option>
              <option value={60}>60 FPS (Smooth Motion)</option>
            </select>
          </div>
          <div>
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 4 }}>Video Bitrate</div>
            <select
              className="input"
              value={bitRateMbps}
              onChange={(e) => setBitRateMbps(Number(e.target.value))}
            >
              <option value={2}>2 Mbps (Cellular)</option>
              <option value={4}>4 Mbps (Low Latency)</option>
              <option value={8}>8 Mbps (USB Crisp Recommended)</option>
              <option value={12}>12 Mbps (Max Detail)</option>
            </select>
          </div>
          {engine !== "embedded" ? (
            <div>
              <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 4 }}>Input Backend</div>
              <select
                className="input"
                value={inputMode}
                onChange={(e) => setInputMode(e.target.value as "auto" | "uhid" | "sdk" | "disabled")}
              >
                <option value="auto">Auto (UHID / SDK)</option>
                <option value="uhid">UHID Kernel HID (MIUI Safe)</option>
                <option value="sdk">SDK Touch (Needs MIUI Toggle)</option>
                <option value="disabled">View Only</option>
              </select>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", justifyContent: "flex-end", gap: 6 }}>
              <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
                <input
                  type="checkbox"
                  checked={forwardAudio}
                  onChange={(e) => setForwardAudio(e.target.checked)}
                />
                {forwardAudio ? <Volume2 size={14} /> : <VolumeX size={14} />} Forward Audio
              </label>
            </div>
          )}
        </div>

        {engine !== "embedded" && (
          <div style={{ display: "flex", gap: 14, marginTop: 10, flexWrap: "wrap" }}>
            <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
              <input
                type="checkbox"
                checked={forwardAudio}
                onChange={(e) => setForwardAudio(e.target.checked)}
              />
              {forwardAudio ? <Volume2 size={14} /> : <VolumeX size={14} />} Forward Device Audio
            </label>
            <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
              <input
                type="checkbox"
                checked={stayAwake}
                onChange={(e) => setStayAwake(e.target.checked)}
              />
              Keep Screen Awake
            </label>
            <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
              <input
                type="checkbox"
                checked={turnScreenOff}
                onChange={(e) => setTurnScreenOff(e.target.checked)}
              />
              Turn Phone Display Off
            </label>
            <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
              <input
                type="checkbox"
                checked={alwaysOnTop}
                onChange={(e) => setAlwaysOnTop(e.target.checked)}
              />
              Always on Top
            </label>
            <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
              <input
                type="checkbox"
                checked={fullscreenWindow}
                onChange={(e) => setFullscreenWindow(e.target.checked)}
              />
              Fullscreen
            </label>
          </div>
        )}

        {engine === "local_wifi" && (
          <div style={{ marginTop: 12, display: "flex", gap: 8 }}>
            <input
              className="input"
              placeholder="Android LAN IP for scrcpy --tcpip (e.g. 192.168.0.101:5555)"
              value={wifiHost}
              onChange={(e) => setWifiHost(e.target.value)}
            />
          </div>
        )}

        <div style={{ display: "flex", gap: 10, marginTop: 14, alignItems: "center", flexWrap: "wrap" }}>
          {engine === "embedded" ? (
            <>
              {!mirrorRunning ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!connected}
                  onClick={() =>
                    onStartRemoteMirror({
                      maxSize,
                      maxFps,
                      bitRateBps: bitRateMbps * 1_000_000,
                      forwardAudio,
                      streamMode: isUsingWebRtc ? "webrtc" : "auto",
                    })
                  }
                >
                  <Play size={14} /> Start Embedded Mirror
                </button>
              ) : (
                <button type="button" className="btn btn-danger" onClick={onStopRemoteMirror}>
                  <Square size={14} /> Stop Mirror
                </button>
              )}
              {mirrorRunning && (
                <>
                  <button type="button" className="btn" onClick={toggleStageFullscreen}>
                    {isStageFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                    {isStageFullscreen ? "Exit Fullscreen" : "Fullscreen"}
                  </button>
                  <button type="button" className="btn" onClick={onRequestKeyframe}>
                    <RefreshCw size={14} /> Resync Frame
                  </button>
                </>
              )}
              <span style={{ marginLeft: "auto", fontSize: 12, color: "var(--text-muted)" }}>
                {!connected
                  ? "Connect & authenticate on Home first"
                  : mirrorRunning
                    ? `Streaming via ${streamMode || transportMode}`
                    : "For remote cross-network WebRTC or fallback View"}
              </span>
            </>
          ) : (
            <>
              {!scrcpyStatus?.running ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={
                    !scrcpyStatus?.scrcpyAvailable ||
                    (engine === "local_usb" && !readyAdb)
                  }
                  onClick={startPrimaryNativeMirror}
                >
                  <Play size={14} /> Start High-FPS Phone Mirror
                </button>
              ) : (
                <button type="button" className="btn btn-danger" onClick={onStopScrcpy}>
                  <Square size={14} /> Stop Mirror (PID {scrcpyStatus.pid})
                </button>
              )}
              <span style={{ marginLeft: "auto", fontSize: 11, color: "var(--text-muted)" }}>
                Engine: {scrcpyStatus?.scrcpyAvailable ? scrcpyStatus.scrcpyPath : "scrcpy not found"}
              </span>
            </>
          )}
        </div>
      </div>

          {engine !== "embedded" ? (
        <div className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <span style={{ fontWeight: 600, fontSize: 14 }}>
              Live Hardware Mirror Telemetry{" "}
              {scrcpyStatus?.videoStreamActive
                ? "· STREAMING"
                : scrcpyStatus?.running
                  ? "· CONNECTING"
                  : ""}
            </span>
            <span
              className={`pill ${
                scrcpyStatus?.videoStreamActive
                  ? "ok"
                  : scrcpyStatus?.lastError && !scrcpyStatus?.running
                    ? "danger"
                    : "warn"
              }`}
              style={{ fontSize: 11 }}
            >
              {scrcpyStatus?.videoStreamActive
                ? "Video Stream Active"
                : scrcpyStatus?.running
                  ? "Process Running (Awaiting Frames)"
                  : scrcpyStatus?.sessionState === "error"
                    ? "Exited with Error"
                    : "Stopped"}
            </span>
          </div>

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 6,
              marginBottom: 10,
            }}
          >
            <span className={`pill ${scrcpyStatus?.adbConnected || Boolean(readyAdb) ? "ok" : "warn"}`} style={{ fontSize: 11 }}>
              ADB USB: {scrcpyStatus?.adbConnected || Boolean(readyAdb) ? "Connected" : "Offline"}
            </span>
            <span className={`pill ${pairedCount > 0 ? "ok" : "warn"}`} style={{ fontSize: 11 }}>
              Device: {pairedCount > 0 ? `Paired (${pairedCount})` : "Unpaired"}
            </span>
            <span className={`pill ${connected ? "ok" : "warn"}`} style={{ fontSize: 11 }}>
              BridgeOS Auth: {connected ? `Authenticated (${transportMode})` : "Disconnected"}
            </span>
            <span className={`pill ${scrcpyStatus?.running ? "ok" : "warn"}`} style={{ fontSize: 11 }}>
              scrcpy Process: {scrcpyStatus?.running ? `PID ${scrcpyStatus.pid ?? "N/A"}` : "Stopped"}
            </span>
            <span className={`pill ${scrcpyStatus?.videoStreamActive ? "ok" : "warn"}`} style={{ fontSize: 11 }}>
              Video Stream: {scrcpyStatus?.videoStreamActive ? "Active" : scrcpyStatus?.running ? "Negotiating" : "Inactive"}
            </span>
            <span className={`pill ${scrcpyStatus?.inputActive ? "ok" : "warn"}`} style={{ fontSize: 11 }}>
              Remote Input: {scrcpyStatus?.inputActive ? "Active" : "Inactive"}
            </span>
          </div>

          <div
            className="mono"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
              gap: 8,
              fontSize: 11,
              padding: "10px 12px",
              borderRadius: 8,
              background: "var(--bg-elevated)",
              marginBottom: 12,
              color: "var(--text-secondary)",
            }}
          >
            <div>Resolution: <strong>{formatTelemetryMetric(scrcpyStatus?.resolution)}</strong></div>
            <div>Live FPS: <strong>{formatTelemetryMetric(scrcpyStatus?.fps, "FPS")}</strong></div>
            <div>Frames Skipped: <strong>{formatTelemetryMetric(scrcpyStatus?.framesSkipped)}</strong></div>
            <div>Frames Streamed: <strong>{scrcpyStatus?.videoStreamActive ? scrcpyStatus.framesReceived : "N/A"}</strong></div>
            <div>Mac CPU: <strong>{formatTelemetryMetric(scrcpyStatus?.cpuPercent, "%")}</strong></div>
            <div>Mac RAM: <strong>{formatTelemetryMetric(scrcpyStatus?.memoryMb, "MB")}</strong></div>
            <div>Decoder: <strong>{formatTelemetryMetric(scrcpyStatus?.decoderInfo)}</strong></div>
          </div>

          {scrcpyStatus?.stayAwakeWarning && (
            <div style={{ color: "var(--amber)", fontSize: 12, marginBottom: 8 }}>
              <strong>Notice:</strong> {scrcpyStatus.stayAwakeWarning}
            </div>
          )}

          {scrcpyStatus?.inputMode && (
            <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 10 }}>
              <strong>Input Active:</strong> {scrcpyStatus.inputMode}. In UHID mode, click the phone display to type,
              click, drag & scroll smoothly at kernel HID speed; press <strong>Left Cmd / Option</strong> on Mac to
              release cursor back to macOS.
            </div>
          )}

          {connected && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
              <button
                type="button"
                className="btn"
                onClick={() => onSendRemoteInput({ kind: "nav", button: "back" })}
              >
                <ArrowLeft size={14} /> Back
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => onSendRemoteInput({ kind: "nav", button: "home" })}
              >
                <Home size={14} /> Home
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => onSendRemoteInput({ kind: "nav", button: "recents" })}
              >
                <Layers size={14} /> Recents
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => onSendRemoteInput({ kind: "nav", button: "notifications" })}
              >
                <Bell size={14} /> Notifications
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => onSendRemoteInput({ kind: "nav", button: "power" })}
              >
                <Power size={14} /> Power
              </button>
            </div>
          )}

          {scrcpyStatus?.lastError && (
            <div style={{ color: "var(--red)", fontSize: 12, marginBottom: 8 }}>
              {scrcpyStatus.lastError}
            </div>
          )}
          <pre
            className="mono"
            style={{
              margin: 0,
              fontSize: 11,
              background: "var(--bg-elevated)",
              padding: 12,
              borderRadius: 8,
              maxHeight: 220,
              overflowY: "auto",
            }}
          >
            {scrcpyStatus?.lastLogs?.length
              ? scrcpyStatus.lastLogs.join("\n")
              : "Click Start High-FPS Phone Mirror to open hardware-decoded 60 FPS Metal mirroring docked alongside BridgeOS."}
          </pre>
        </div>
      ) : (
        <div className="card">
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 8,
              fontSize: 12,
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            <span style={{ fontWeight: 600 }}>
              Embedded WebRTC / WebCodecs Display {encoderName ? `(${encoderName})` : ""}
            </span>
            <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
              {isViewportFocused && mirrorRunning && (
                <span className="pill ok" style={{ fontSize: 11 }}>
                  <Keyboard size={12} /> Keyboard Capture Active · Esc = Back
                </span>
              )}
              <span className={`pill ${accessibilityEnabled ? "ok" : "warn"}`} style={{ fontSize: 11 }}>
                {accessibilityEnabled ? "Remote Control ✓" : "View-Only"}
              </span>
            </span>
          </div>

          <div
            className="mono"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(135px, 1fr))",
              gap: 6,
              fontSize: 11,
              padding: "8px 10px",
              borderRadius: 8,
              background: "var(--bg-elevated)",
              marginBottom: 10,
              color: "var(--text-secondary)",
            }}
          >
            <div>Res: <strong>{activeW}×{activeH}</strong></div>
            <div>Cap/Enc: <strong>{captureFps}/{encoderFps} FPS</strong></div>
            <div>Recv/Dec/Ren: <strong>{receivedFps}/{decodedFps}/{renderedFps} FPS</strong></div>
            <div>Latency: <strong>{activeLatency} ms</strong></div>
            <div>Bitrate: <strong>{activeBitrateMbps} Mbps</strong></div>
            <div>Drops/Queue: <strong>{droppedTotal} / {queueDepth}</strong></div>
          </div>

          {(mirrorStatusNote || decodedMetrics?.lastDiagnostic) && (
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 8 }}>
              {mirrorStatusNote}
              {decodedMetrics?.lastDiagnostic
                ? ` · Decoder [${decodedMetrics.codec || "avc"}]: ${decodedMetrics.lastDiagnostic}${
                    decodedMetrics.recoveryCount > 0 ? ` (recoveries: ${decodedMetrics.recoveryCount})` : ""
                  }`
                : ""}
            </div>
          )}

          <div
            ref={stageRef}
            tabIndex={0}
            onFocus={() => setIsViewportFocused(true)}
            onBlur={() => setIsViewportFocused(false)}
            onKeyDown={handleStageKeyDown}
            style={{
              background: "#090b10",
              borderRadius: 12,
              padding: isStageFullscreen ? 16 : 12,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 10,
              outline: "none",
              overscrollBehavior: "contain",
            }}
          >
            <div
              ref={viewportBoxRef}
              style={{
                width: "100%",
                height: isStageFullscreen ? "82vh" : "min(58vh, 580px)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <div
                style={{
                  width: fitted.width,
                  height: fitted.height,
                  position: "relative",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 12,
                  overflow: "hidden",
                  boxShadow: "0 12px 36px rgba(0,0,0,0.45)",
                  border: isViewportFocused
                    ? "2px solid var(--accent)"
                    : "1px solid rgba(255,255,255,0.14)",
                  background: "#000",
                }}
              >
                {isUsingWebRtc ? (
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    style={{
                      width: "100%",
                      height: "100%",
                      objectFit: "fill",
                      cursor: accessibilityEnabled ? "crosshair" : "default",
                      display: remoteStream ? "block" : "none",
                    }}
                    onMouseDown={(e) => {
                      stageRef.current?.focus();
                      pointerDownRef.current = true;
                      sendPointer("down", e.clientX, e.clientY, e.currentTarget);
                    }}
                    onMouseMove={(e) => {
                      if (!pointerDownRef.current) return;
                      const now = performance.now();
                      if (now - lastMoveSentRef.current < 40) return;
                      lastMoveSentRef.current = now;
                      sendPointer("move", e.clientX, e.clientY, e.currentTarget);
                    }}
                    onMouseUp={(e) => {
                      if (!pointerDownRef.current) return;
                      pointerDownRef.current = false;
                      sendPointer("up", e.clientX, e.clientY, e.currentTarget);
                    }}
                    onMouseLeave={(e) => {
                      if (!pointerDownRef.current) return;
                      pointerDownRef.current = false;
                      sendPointer("up", e.clientX, e.clientY, e.currentTarget);
                    }}
                    onWheel={handleWheel}
                  />
                ) : (
                  <canvas
                    ref={handleCanvasRef}
                    style={{
                      width: "100%",
                      height: "100%",
                      cursor: accessibilityEnabled ? "crosshair" : "default",
                      display: mirrorRunning || hasH264Frame ? "block" : "none",
                    }}
                    onMouseDown={(e) => {
                      stageRef.current?.focus();
                      pointerDownRef.current = true;
                      sendPointer("down", e.clientX, e.clientY, e.currentTarget);
                    }}
                    onMouseMove={(e) => {
                      if (!pointerDownRef.current) return;
                      const now = performance.now();
                      if (now - lastMoveSentRef.current < 40) return;
                      lastMoveSentRef.current = now;
                      sendPointer("move", e.clientX, e.clientY, e.currentTarget);
                    }}
                    onMouseUp={(e) => {
                      if (!pointerDownRef.current) return;
                      pointerDownRef.current = false;
                      sendPointer("up", e.clientX, e.clientY, e.currentTarget);
                    }}
                    onMouseLeave={(e) => {
                      if (!pointerDownRef.current) return;
                      pointerDownRef.current = false;
                      sendPointer("up", e.clientX, e.clientY, e.currentTarget);
                    }}
                    onWheel={handleWheel}
                  />
                )}

                {!remoteStream && !(mirrorRunning && hasH264Frame) && (
                  <div style={{ color: "#94a3b8", fontSize: 13, padding: 24, textAlign: "center", lineHeight: 1.5 }}>
                    {mirrorRunning
                      ? "Hardware MediaProjection active — decoding first self-contained H.264 keyframe..."
                      : "Click Start Embedded Mirror above for remote WebRTC or in-app MediaProjection viewing."}
                  </div>
                )}
              </div>
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
              <button
                type="button"
                className="btn"
                disabled={!connected}
                onClick={() => onSendRemoteInput({ kind: "nav", button: "back" })}
              >
                <ArrowLeft size={14} /> Back
              </button>
              <button
                type="button"
                className="btn"
                disabled={!connected}
                onClick={() => onSendRemoteInput({ kind: "nav", button: "home" })}
              >
                <Home size={14} /> Home
              </button>
              <button
                type="button"
                className="btn"
                disabled={!connected}
                onClick={() => onSendRemoteInput({ kind: "nav", button: "recents" })}
              >
                <Layers size={14} /> Recents
              </button>
              <button
                type="button"
                className="btn"
                disabled={!connected}
                onClick={() => onSendRemoteInput({ kind: "nav", button: "notifications" })}
              >
                <Bell size={14} /> Shade
              </button>
              <button
                type="button"
                className="btn"
                disabled={!connected}
                onClick={() => onSendRemoteInput({ kind: "nav", button: "power" })}
              >
                <Power size={14} /> Power
              </button>
              {isStageFullscreen && (
                <button type="button" className="btn btn-danger" onClick={toggleStageFullscreen}>
                  <Minimize2 size={14} /> Exit Fullscreen
                </button>
              )}
            </div>
          </div>

          <div style={{ display: "flex", gap: 8, marginTop: 12, alignItems: "center" }}>
            <input
              className="input"
              placeholder="Click phone screen above to type live from Mac keyboard, or type/paste text here..."
              value={keyDraft}
              onChange={(e) => setKeyDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && keyDraft && connected) {
                  e.preventDefault();
                  onSendRemoteInput({
                    kind: "key",
                    action: "press",
                    keyCode: 0,
                    text: keyDraft,
                    metaState: 0,
                  });
                  setKeyDraft("");
                }
              }}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={!connected || !keyDraft}
              onClick={() => {
                onSendRemoteInput({
                  kind: "key",
                  action: "press",
                  keyCode: 0,
                  text: keyDraft,
                  metaState: 0,
                });
                setKeyDraft("");
              }}
            >
              Send Text
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
