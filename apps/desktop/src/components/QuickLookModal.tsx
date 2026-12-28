import { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  File as FileIcon,
  Film,
  Loader2,
  Maximize2,
  Minimize2,
  Music,
  Pause,
  Play,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type { FileEntry } from "@bridgeos/shared-types";

export interface FilePreviewPayload {
  ok: boolean;
  path?: string;
  name?: string;
  ext?: string;
  mimeType?: string;
  sizeBytes?: number;
  kind?: "image" | "pdf" | "text" | "archive" | "video" | "audio" | "unsupported";
  dataB64?: string;
  text?: string;
  truncated?: boolean;
  entries?: Array<{ name: string; size: number; isDirectory: boolean }>;
  reason?: string;
  error?: string;
}

interface QuickLookModalProps {
  entry: FileEntry;
  preview: FilePreviewPayload | null;
  loading: boolean;
  streamUrl: string | null;
  streamProgress?: { loaded: number; total: number } | null;
  hasPrev: boolean;
  hasNext: boolean;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  onDownload: (entry: FileEntry) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function QuickLookModal({
  entry,
  preview,
  loading,
  streamUrl,
  streamProgress,
  hasPrev,
  hasNext,
  onClose,
  onPrev,
  onNext,
  onDownload,
}: QuickLookModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);

  useEffect(() => {
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setVideoError(null);
  }, [entry.path]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.fullscreenElement) {
          void document.exitFullscreen();
        } else {
          onClose();
        }
        return;
      }
      if (e.key === "ArrowLeft") {
        if (preview?.kind === "video" && videoRef.current) {
          videoRef.current.currentTime = Math.max(0, videoRef.current.currentTime - 5);
        } else if (hasPrev) {
          onPrev();
        }
      } else if (e.key === "ArrowRight") {
        if (preview?.kind === "video" && videoRef.current) {
          videoRef.current.currentTime = Math.min(duration || 0, videoRef.current.currentTime + 5);
        } else if (hasNext) {
          onNext();
        }
      } else if (e.key === " " && preview?.kind === "video" && videoRef.current) {
        e.preventDefault();
        if (videoRef.current.paused) {
          void videoRef.current.play();
        } else {
          videoRef.current.pause();
        }
      } else if ((e.key === "f" || e.key === "F") && preview?.kind === "video" && containerRef.current) {
        e.preventDefault();
        if (document.fullscreenElement) {
          void document.exitFullscreen();
        } else {
          void containerRef.current.requestFullscreen();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [duration, hasNext, hasPrev, onClose, onNext, onPrev, preview?.kind]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const togglePlay = () => {
    if (!videoRef.current) return;
    if (videoRef.current.paused) void videoRef.current.play();
    else videoRef.current.pause();
  };

  const cycleSpeed = () => {
    const speeds = [0.5, 1, 1.25, 1.5, 2];
    const next = speeds[(speeds.indexOf(speed) + 1) % speeds.length] ?? 1;
    setSpeed(next);
    if (videoRef.current) videoRef.current.playbackRate = next;
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 120,
        background: "rgba(0, 0, 0, 0.72)",
        backdropFilter: "blur(18px)",
        display: "flex",
        flexDirection: "column",
        padding: 24,
      }}
      onClick={onClose}
    >
      <div
        ref={containerRef}
        onClick={(e) => e.stopPropagation()}
        style={{
          margin: "auto",
          width: "min(980px, 94vw)",
          maxHeight: "88vh",
          background: "var(--bg-elevated, #1c1c1e)",
          borderRadius: 16,
          boxShadow: "0 24px 64px rgba(0,0,0,0.45), inset 0 0 0 0.5px var(--apple-sep)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {/* Top bar */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "12px 16px",
            borderBottom: "0.5px solid var(--apple-sep)",
            gap: 12,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <button type="button" className="btn" disabled={!hasPrev} onClick={onPrev} title="Previous (Left Arrow)">
              <ChevronLeft size={16} />
            </button>
            <button type="button" className="btn" disabled={!hasNext} onClick={onNext} title="Next (Right Arrow)">
              <ChevronRight size={16} />
            </button>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {entry.name}
              </div>
              <div style={{ fontSize: 12, color: "var(--apple-label-2)" }}>
                {formatBytes(entry.sizeBytes)} {preview?.mimeType ? `· ${preview.mimeType}` : ""}
              </div>
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button type="button" className="btn" onClick={() => onDownload(entry)}>
              <Download size={14} /> Download
            </button>
            <button type="button" className="btn" onClick={onClose} title="Close (ESC)">
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Content */}
        <div
          style={{
            flex: 1,
            minHeight: 340,
            overflow: "auto",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 18,
            background: "var(--bg-base, #000)",
          }}
        >
          {loading ? (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10, color: "var(--apple-label-2)" }}>
              <Loader2 size={28} className="spin" />
              <span>Loading Quick Look preview…</span>
            </div>
          ) : !preview || !preview.ok ? (
            <div style={{ textAlign: "center", color: "var(--apple-label-2)" }}>
              <FileIcon size={40} style={{ marginBottom: 10, opacity: 0.7 }} />
              <div style={{ fontWeight: 600 }}>{preview?.error || "Preview unavailable"}</div>
            </div>
          ) : preview.kind === "image" && preview.dataB64 ? (
            <img
              src={`data:${preview.mimeType === "image/svg+xml" ? "image/svg+xml" : preview.mimeType || "image/jpeg"};base64,${preview.dataB64}`}
              alt={entry.name}
              style={{ maxWidth: "100%", maxHeight: "72vh", objectFit: "contain", borderRadius: 8 }}
            />
          ) : preview.kind === "pdf" && preview.dataB64 ? (
            <iframe
              title={entry.name}
              src={`data:application/pdf;base64,${preview.dataB64}`}
              style={{ width: "100%", height: "72vh", border: "none", borderRadius: 8, background: "#fff" }}
            />
          ) : preview.kind === "text" ? (
            <pre
              style={{
                width: "100%",
                maxHeight: "72vh",
                overflow: "auto",
                margin: 0,
                padding: 16,
                borderRadius: 10,
                background: "var(--bg-elevated)",
                color: "var(--apple-label)",
                fontSize: 13,
                lineHeight: 1.5,
                fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {preview.text}
              {preview.truncated ? "\n\n[Preview truncated at 512 KB — use Download for full file]" : ""}
            </pre>
          ) : preview.kind === "archive" ? (
            <div style={{ width: "100%", maxHeight: "70vh", overflow: "auto", background: "var(--bg-elevated)", borderRadius: 10, padding: 14 }}>
              <div style={{ fontWeight: 600, marginBottom: 10 }}>Archive Contents ({preview.entries?.length ?? 0} items)</div>
              {(preview.entries ?? []).map((item, idx) => (
                <div key={idx} style={{ display: "flex", justifyContent: "space-between", padding: "6px 8px", borderBottom: "0.5px solid var(--apple-sep)", fontSize: 13 }}>
                  <span style={{ fontFamily: "ui-monospace, monospace" }}>{item.name}</span>
                  <span style={{ color: "var(--apple-label-2)" }}>{item.isDirectory ? "Folder" : formatBytes(item.size)}</span>
                </div>
              ))}
            </div>
          ) : preview.kind === "video" ? (
            <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: 10 }}>
              {streamUrl ? (
                <>
                  <video
                    ref={videoRef}
                    src={streamUrl}
                    style={{ width: "100%", maxHeight: "62vh", background: "#000", borderRadius: 10, objectFit: "contain" }}
                    onPlay={() => setPlaying(true)}
                    onPause={() => setPlaying(false)}
                    onTimeUpdate={() => setCurrentTime(videoRef.current?.currentTime ?? 0)}
                    onLoadedMetadata={() => setDuration(videoRef.current?.duration ?? 0)}
                    onError={() => setVideoError("Playback failed: format or codec unsupported by WebView.")}
                    onClick={togglePlay}
                  />
                  {videoError && <div style={{ color: "var(--apple-red)", fontSize: 13, textAlign: "center" }}>{videoError}</div>}
                  <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 12px", borderRadius: 10, background: "var(--bg-elevated)" }}>
                    <button type="button" className="btn" onClick={togglePlay} aria-label={playing ? "Pause" : "Play"}>
                      {playing ? <Pause size={15} /> : <Play size={15} />}
                    </button>
                    <span className="tabular" style={{ fontSize: 12.5, minWidth: 42 }}>{formatTime(currentTime)}</span>
                    <input
                      type="range"
                      min={0}
                      max={duration || 100}
                      step={0.1}
                      value={currentTime}
                      onChange={(e) => {
                        const t = Number(e.target.value);
                        setCurrentTime(t);
                        if (videoRef.current) videoRef.current.currentTime = t;
                      }}
                      style={{ flex: 1 }}
                      aria-label="Seek"
                    />
                    <span className="tabular" style={{ fontSize: 12.5, minWidth: 42 }}>{formatTime(duration)}</span>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        const nextMuted = !muted;
                        setMuted(nextMuted);
                        if (videoRef.current) videoRef.current.muted = nextMuted;
                      }}
                      aria-label={muted ? "Unmute" : "Mute"}
                    >
                      {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={muted ? 0 : volume}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setVolume(v);
                        setMuted(v === 0);
                        if (videoRef.current) {
                          videoRef.current.volume = v;
                          videoRef.current.muted = v === 0;
                        }
                      }}
                      style={{ width: 68 }}
                      aria-label="Volume"
                    />
                    <button type="button" className="btn" onClick={cycleSpeed} title="Playback Speed">
                      {speed}x
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        if (document.fullscreenElement) void document.exitFullscreen();
                        else if (containerRef.current) void containerRef.current.requestFullscreen();
                      }}
                      title="Fullscreen (F)"
                    >
                      {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                    </button>
                  </div>
                </>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10, color: "var(--apple-label-2)", padding: 32 }}>
                  <Film size={32} />
                  <div>
                    Streaming video from Android…
                    {streamProgress && streamProgress.total > 0
                      ? ` ${Math.round((streamProgress.loaded / streamProgress.total) * 100)}%`
                      : ""}
                  </div>
                </div>
              )}
            </div>
          ) : preview.kind === "audio" ? (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 14, padding: 28 }}>
              <Music size={44} style={{ color: "var(--apple-blue)" }} />
              <div style={{ fontWeight: 600 }}>{entry.name}</div>
              {streamUrl ? (
                <audio controls src={streamUrl} style={{ width: 340 }} />
              ) : (
                <div style={{ color: "var(--apple-label-2)", fontSize: 13 }}>Loading audio stream…</div>
              )}
            </div>
          ) : (
            <div style={{ textAlign: "center", color: "var(--apple-label-2)", padding: 24 }}>
              <FileIcon size={44} style={{ marginBottom: 10, opacity: 0.7 }} />
              <div style={{ fontWeight: 600, color: "var(--apple-label)" }}>{entry.name}</div>
              <div style={{ fontSize: 13, marginTop: 4 }}>
                {preview.ext?.toUpperCase() || "FILE"} · {preview.mimeType || "application/octet-stream"} · {formatBytes(entry.sizeBytes)}
              </div>
              <div style={{ fontSize: 13, marginTop: 8 }}>
                {preview.reason || "Inline preview is not supported for this format."}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
