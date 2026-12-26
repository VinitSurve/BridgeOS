import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Home,
  Layers,
  Maximize2,
  Play,
  Square,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { MirrorDiagnostics } from "@bridgeos/shared-types";
import type { RemoteInputEvent } from "@bridgeos/protocol";
import type { ScrcpyStatus } from "../services/bridgeClient";
import type { AdbDeviceInfo } from "../services/bridgeClient";

interface MirrorPageProps {
  connected: boolean;
  adbDevices: AdbDeviceInfo[];
  scrcpyStatus: ScrcpyStatus | null;
  remoteStream: MediaStream | null;
  remoteDiagnostics: Partial<MirrorDiagnostics>;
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
  onStartRemoteMirror: (opts: { maxSize: number; maxFps: number; bitRateBps: number; forwardAudio: boolean }) => void;
  onStopRemoteMirror: () => void;
  onSendRemoteInput: (event: RemoteInputEvent) => void;
}

export function MirrorPage({
  connected,
  adbDevices,
  scrcpyStatus,
  remoteStream,
  remoteDiagnostics,
  onStartScrcpy,
  onStopScrcpy,
  onStartRemoteMirror,
  onStopRemoteMirror,
  onSendRemoteInput,
}: MirrorPageProps) {
  const [engine, setEngine] = useState<"local_usb" | "local_wifi" | "webrtc_remote">("local_usb");
  const [maxSize, setMaxSize] = useState(1280);
  const [maxFps, setMaxFps] = useState(60);
  const [bitRateMbps, setBitRateMbps] = useState(8);
  const [forwardAudio, setForwardAudio] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [stayAwake, setStayAwake] = useState(true);
  const [wifiHost, setWifiHost] = useState("");
  const [keyDraft, setKeyDraft] = useState("");

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pointerDownRef = useRef(false);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.srcObject = remoteStream;
    }
  }, [remoteStream]);

  const computeNormCoords = (e: React.MouseEvent<HTMLVideoElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const normX = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const normY = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
    return { normX, normY };
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="card">
        <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
          <button
            type="button"
            className={`btn ${engine === "local_usb" ? "btn-primary" : ""}`}
            onClick={() => setEngine("local_usb")}
          >
            Local USB (scrcpy)
          </button>
          <button
            type="button"
            className={`btn ${engine === "local_wifi" ? "btn-primary" : ""}`}
            onClick={() => setEngine("local_wifi")}
          >
            Local Wi-Fi (scrcpy)
          </button>
          <button
            type="button"
            className={`btn ${engine === "webrtc_remote" ? "btn-primary" : ""}`}
            onClick={() => setEngine("webrtc_remote")}
          >
            Remote WebRTC (MediaProjection)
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
              <option value={720}>720p (Low Latency)</option>
              <option value={1080}>1080p (Balanced)</option>
              <option value={1280}>1280p</option>
              <option value={1920}>Native / 1920p</option>
            </select>
          </div>
          <div>
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 4 }}>Frame Rate</div>
            <select className="input" value={maxFps} onChange={(e) => setMaxFps(Number(e.target.value))}>
              <option value={30}>30 FPS</option>
              <option value={60}>60 FPS</option>
              <option value={90}>90 FPS</option>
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
              <option value={8}>8 Mbps (LAN)</option>
              <option value={16}>16 Mbps (USB High)</option>
            </select>
          </div>
          <div style={{ display: "flex", flexDirection: "column", justifyContent: "flex-end", gap: 6 }}>
            <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
              <input
                type="checkbox"
                checked={forwardAudio}
                onChange={(e) => setForwardAudio(e.target.checked)}
              />
              {forwardAudio ? <Volume2 size={14} /> : <VolumeX size={14} />} Forward Device Audio
            </label>
            {engine !== "webrtc_remote" && (
              <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
                <input
                  type="checkbox"
                  checked={fullscreen}
                  onChange={(e) => setFullscreen(e.target.checked)}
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
              placeholder="Android LAN IP for scrcpy --tcpip (e.g. 192.168.0.100:5555)"
              value={wifiHost}
              onChange={(e) => setWifiHost(e.target.value)}
            />
          </div>
        )}

        <div style={{ display: "flex", gap: 10, marginTop: 14, alignItems: "center" }}>
          {engine !== "webrtc_remote" ? (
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
                      fullscreen,
                      stayAwake,
                    })
                  }
                >
                  <Play size={14} /> Start Local scrcpy Mirror
                </button>
              ) : (
                <button type="button" className="btn btn-danger" onClick={onStopScrcpy}>
                  <Square size={14} /> Stop Mirror (PID {scrcpyStatus.pid})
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
          ) : (
            <>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!connected}
                onClick={() =>
                  onStartRemoteMirror({
                    maxSize: Math.min(maxSize, 1280),
                    maxFps: Math.min(maxFps, 30),
                    bitRateBps: bitRateMbps * 1_000_000,
                    forwardAudio,
                  })
                }
              >
                <Play size={14} /> Request Remote Screen Capture
              </button>
              <button type="button" className="btn btn-danger" disabled={!connected} onClick={onStopRemoteMirror}>
                <Square size={14} /> Stop Remote Stream
              </button>
            </>
          )}
        </div>
      </div>

      {engine !== "webrtc_remote" ? (
        <div className="card">
          <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 8 }}>Local Mirror Diagnostics</div>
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
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 10, fontSize: 12 }}>
            <span style={{ fontWeight: 600 }}>Remote WebRTC Display & Input</span>
            <span className="mono" style={{ color: "var(--text-muted)" }}>
              {remoteDiagnostics.width ?? 0}×{remoteDiagnostics.height ?? 0} ·{" "}
              {remoteDiagnostics.fps ?? 0} FPS · {remoteDiagnostics.latencyMs ?? 0} ms RTT
            </span>
          </div>

          <div
            style={{
              background: "#000",
              borderRadius: 12,
              minHeight: 360,
              display: "grid",
              placeItems: "center",
              overflow: "hidden",
            }}
          >
            {remoteStream ? (
              <video
                ref={videoRef}
                autoPlay
                playsInline
                style={{ maxHeight: 540, maxWidth: "100%", cursor: "crosshair" }}
                onMouseDown={(e) => {
                  pointerDownRef.current = true;
                  const { normX, normY } = computeNormCoords(e);
                  onSendRemoteInput({ kind: "pointer", action: "down", normX, normY, pointerId: 0 });
                }}
                onMouseMove={(e) => {
                  if (!pointerDownRef.current) return;
                  const { normX, normY } = computeNormCoords(e);
                  onSendRemoteInput({ kind: "pointer", action: "move", normX, normY, pointerId: 0 });
                }}
                onMouseUp={(e) => {
                  pointerDownRef.current = false;
                  const { normX, normY } = computeNormCoords(e);
                  onSendRemoteInput({ kind: "pointer", action: "up", normX, normY, pointerId: 0 });
                }}
                onWheel={(e) => {
                  const { normX, normY } = computeNormCoords(e);
                  onSendRemoteInput({
                    kind: "scroll",
                    normX,
                    normY,
                    deltaX: Math.max(-500, Math.min(500, e.deltaX)),
                    deltaY: Math.max(-500, Math.min(500, e.deltaY)),
                  });
                }}
              />
            ) : (
              <div style={{ color: "#94a3b8", fontSize: 13, padding: 24, textAlign: "center" }}>
                Remote WebRTC video stream appears here after the Android user approves MediaProjection capture.
              </div>
            )}
          </div>

          <div style={{ display: "flex", gap: 8, marginTop: 12, alignItems: "center" }}>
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
            <input
              className="input"
              placeholder="Send text to Android..."
              value={keyDraft}
              onChange={(e) => setKeyDraft(e.target.value)}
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
              Type
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
