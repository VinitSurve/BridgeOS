import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Bell,
  Home,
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
} from "lucide-react";
import type { MirrorDiagnostics, TransportMode } from "@bridgeos/shared-types";
import type { RemoteInputEvent } from "@bridgeos/protocol";
import type { AdbDeviceInfo, ScrcpyStatus } from "../services/bridgeClient";
import type { H264DecoderMetrics } from "../services/h264Decoder";

interface MirrorPageProps {
  connected: boolean;
  transportMode: TransportMode;
  adbDevices: AdbDeviceInfo[];
  scrcpyStatus: ScrcpyStatus | null;
  remoteStream: MediaStream | null;
  remoteDiagnostics: Partial<MirrorDiagnostics>;
  decodedMetrics: H264DecoderMetrics | null;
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

export function MirrorPage({
  connected,
  transportMode,
  adbDevices,
  scrcpyStatus,
  remoteStream,
  remoteDiagnostics,
  decodedMetrics,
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
  const [engine, setEngine] = useState<"embedded" | "local_usb" | "local_wifi">("embedded");
  const [maxSize, setMaxSize] = useState(1080);
  const [maxFps, setMaxFps] = useState(60);
  const [bitRateMbps, setBitRateMbps] = useState(8);
  const [forwardAudio, setForwardAudio] = useState(false);
  const [fullscreenWindow, setFullscreenWindow] = useState(false);
  const [isStageFullscreen, setIsStageFullscreen] = useState(false);
  const [stayAwake, setStayAwake] = useState(true);
  const [wifiHost, setWifiHost] = useState("");
  const [keyDraft, setKeyDraft] = useState("");

  const stageRef = useRef<HTMLDivElement | null>(null);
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
      acc.timer = window.setTimeout(() => {
        const deltaX = Math.max(-550, Math.min(550, acc.dx * 2.2));
        const deltaY = Math.max(-550, Math.min(550, acc.dy * 2.2));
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
      }, 65);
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
  const activeFps = decodedMetrics?.fps ?? remoteDiagnostics.fps ?? 0;
  const activeBitrateMbps =
    ((decodedMetrics?.bitrateBps ?? remoteDiagnostics.bitrateBps ?? 0) / 1_000_000).toFixed(1);
  const activeLatency = remoteDiagnostics.latencyMs ?? decodedMetrics?.decodeTimeMs ?? 0;
  const isUsingWebRtc = Boolean(remoteStream) || transportMode === "webrtc_direct" || transportMode === "webrtc_turn";
  const hasH264Frame = Boolean(decodedMetrics && decodedMetrics.framesDecoded > 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="card">
        <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
          <button
            type="button"
            className={`btn ${engine === "embedded" ? "btn-primary" : ""}`}
            onClick={() => setEngine("embedded")}
          >
            <MonitorSmartphone size={14} /> Embedded Live Mirror (MediaProjection)
          </button>
          <button
            type="button"
            className={`btn ${engine === "local_usb" ? "btn-primary" : ""}`}
            onClick={() => setEngine("local_usb")}
          >
            External scrcpy (USB)
          </button>
          <button
            type="button"
            className={`btn ${engine === "local_wifi" ? "btn-primary" : ""}`}
            onClick={() => setEngine("local_wifi")}
          >
            External scrcpy (Wi-Fi)
          </button>
        </div>

        <div className="grid-4">
          <div>
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 4 }}>Resolution Cap</div>
            <select
              className="input"
              value={maxSize}
              onChange={(e) => setMaxSize(Number(e.target.value))}
            >
              <option value={720}>720p (Lowest Latency)</option>
              <option value={1080}>1080p (Crisp Balanced)</option>
              <option value={1280}>1280p</option>
              <option value={1920}>1920p (Full HD Max)</option>
            </select>
          </div>
          <div>
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 4 }}>Frame Rate</div>
            <select className="input" value={maxFps} onChange={(e) => setMaxFps(Number(e.target.value))}>
              <option value={30}>30 FPS</option>
              <option value={60}>60 FPS</option>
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
              <option value={4}>4 Mbps</option>
              <option value={8}>8 Mbps (USB / LAN)</option>
              <option value={12}>12 Mbps (High Detail)</option>
            </select>
          </div>
          <div style={{ display: "flex", flexDirection: "column", justifyContent: "flex-end", gap: 6 }}>
            <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
              <input
                type="checkbox"
                checked={forwardAudio}
                onChange={(e) => setForwardAudio(e.target.checked)}
              />
              {forwardAudio ? <Volume2 size={14} /> : <VolumeX size={14} />} Forward Audio
            </label>
            {engine !== "embedded" && (
              <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
                <input
                  type="checkbox"
                  checked={fullscreenWindow}
                  onChange={(e) => setFullscreenWindow(e.target.checked)}
                />
                <Maximize2 size={13} /> Fullscreen
              </label>
            )}
          </div>
        </div>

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
                  <Play size={14} /> Start Live Mirror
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
                    ? `Active via ${streamMode || transportMode}`
                    : "Ready for hardware MediaProjection"}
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
                    (engine === "local_usb" && adbDevices.filter((d) => d.state === "device").length === 0)
                  }
                  onClick={() =>
                    onStartScrcpy({
                      ...(engine === "local_usb" && adbDevices[0]?.serial
                        ? { serial: adbDevices[0].serial }
                        : {}),
                      ...(engine === "local_wifi" && wifiHost.trim()
                        ? { tcpipHost: wifiHost.trim() }
                        : {}),
                      maxSize,
                      maxFps,
                      bitRateBps: bitRateMbps * 1_000_000,
                      forwardAudio,
                      fullscreen: fullscreenWindow,
                      stayAwake,
                    })
                  }
                >
                  <Play size={14} /> Launch scrcpy Window
                </button>
              ) : (
                <button type="button" className="btn btn-danger" onClick={onStopScrcpy}>
                  <Square size={14} /> Stop scrcpy (PID {scrcpyStatus.pid})
                </button>
              )}
              <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
                <input
                  type="checkbox"
                  checked={stayAwake}
                  onChange={(e) => setStayAwake(e.target.checked)}
                />
                Keep screen awake
              </label>
              <span style={{ marginLeft: "auto", fontSize: 11, color: "var(--text-muted)" }}>
                scrcpy: {scrcpyStatus?.scrcpyAvailable ? scrcpyStatus.scrcpyPath : "Not found"}
              </span>
            </>
          )}
        </div>
      </div>

      {engine !== "embedded" ? (
        <div className="card">
          <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 8 }}>External scrcpy Diagnostics</div>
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
              maxHeight: 200,
              overflowY: "auto",
            }}
          >
            {scrcpyStatus?.lastLogs?.length
              ? scrcpyStatus.lastLogs.join("\n")
              : "Start scrcpy USB or Wi-Fi mirroring to view live encoder and latency logs."}
          </pre>
        </div>
      ) : (
        <div className="card">
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 10,
              fontSize: 12,
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            <span style={{ fontWeight: 600 }}>
              Live Android Display & Input {encoderName ? `(${encoderName})` : ""}
            </span>
            <span className="mono" style={{ color: "var(--text-muted)" }}>
              {activeW}×{activeH} · {activeFps} FPS · {activeBitrateMbps} Mbps · {activeLatency} ms RTT ·{" "}
              {accessibilityEnabled ? "Input Control ✓" : "View-Only"}
            </span>
          </div>

          {connected && !accessibilityEnabled && (
            <div
              style={{
                marginBottom: 10,
                padding: "8px 12px",
                borderRadius: 8,
                background: "rgba(245,158,11,0.12)",
                color: "var(--amber)",
                fontSize: 12,
              }}
            >
              <strong>Remote touch/keyboard is view-only until enabled on Android:</strong> Open Android Settings →
              Accessibility → Downloaded apps → <strong>BridgeOS Remote Input</strong> → Turn On. (On MIUI/Android 13
              sideloads, tap <em>App Info (MIUI Restricted)</em> in BridgeOS → ⋮ → Allow restricted settings first.)
            </div>
          )}

          {mirrorStatusNote && (
            <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 8 }}>
              {mirrorStatusNote}
            </div>
          )}

          <div
            ref={stageRef}
            tabIndex={0}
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
              minHeight: 380,
              overscrollBehavior: "contain",
            }}
          >
            <div
              style={{
                position: "relative",
                aspectRatio: `${activeW} / ${activeH}`,
                height: isStageFullscreen ? "84vh" : "min(58vh, 580px)",
                maxWidth: "100%",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 12,
                overflow: "hidden",
                boxShadow: "0 12px 36px rgba(0,0,0,0.45)",
                border: "1px solid rgba(255,255,255,0.12)",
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
                    if (now - lastMoveSentRef.current < 28) return;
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
                    if (now - lastMoveSentRef.current < 28) return;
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
                    ? "Hardware MediaProjection started — waiting for first H.264 keyframe..."
                    : "Click Start Live Mirror above, then tap 'Start now' on Android's screen-capture confirmation prompt."}
                </div>
              )}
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
              placeholder="Click phone screen to type directly on Mac keyboard, or type/paste text here..."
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
