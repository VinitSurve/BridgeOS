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
import {
  TrackpadGestureArbitrator,
  clientToNormalizedCoords,
  type ArbitratorResult,
  type VisualTouchDot,
} from "../services/trackpadGestures";
import {
  desktopApi,
  formatTelemetryMetric,
  type AdbDeviceInfo,
  type ScrcpyInputEvent,
  type ScrcpyStatus,
} from "../services/bridgeClient";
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

function parseResolutionDims(res?: string | null): { w: number; h: number } | null {
  if (!res) return null;
  const parts = res.split("x").map((s) => Number(s.trim()));
  if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[0]! > 0 && parts[1]! > 0) {
    return { w: parts[0]!, h: parts[1]! };
  }
  return null;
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
  const [forwardAudio, setForwardAudio] = useState(false);
  const [turnScreenOff, setTurnScreenOff] = useState(false);
  const [interactionMode, setInteractionMode] = useState<"touch" | "mouse" | "disabled">("touch");
  const [isStageFullscreen, setIsStageFullscreen] = useState(false);
  const [isViewportFocused, setIsViewportFocused] = useState(false);
  const [stayAwake, setStayAwake] = useState(true);
  const [wifiHost, setWifiHost] = useState("");
  const [keyDraft, setKeyDraft] = useState("");
  const [showLogs, setShowLogs] = useState(false);
  const [visualTouches, setVisualTouches] = useState<VisualTouchDot[]>([]);
  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({ w: 720, h: 560 });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const viewportBoxRef = useRef<HTMLDivElement | null>(null);
  const displayBoxRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onAttachCanvasRef = useRef(onAttachCanvas);
  onAttachCanvasRef.current = onAttachCanvas;
  const lastCursorNormRef = useRef<{ normX: number; normY: number }>({ normX: 0.5, normY: 0.5 });
  const arbitratorRef = useRef<TrackpadGestureArbitrator>(new TrackpadGestureArbitrator());
  const ipcChainRef = useRef<Promise<void>>(Promise.resolve());
  const lastMoveIpcMsRef = useRef(0);
  const pinchWheelSpreadRef = useRef(0.14);
  const longPressTimerRef = useRef<number | null>(null);
  const scrollEndTimerRef = useRef<number | null>(null);
  const pinchEndTimerRef = useRef<number | null>(null);
  const releaseFadeTimerRef = useRef<number | null>(null);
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

  const handleCanvasRef = useCallback((node: HTMLCanvasElement | null) => {
    if (canvasRef.current !== node) {
      canvasRef.current = node;
      onAttachCanvasRef.current(node);
    }
  }, []);

  useEffect(() => {
    return () => {
      canvasRef.current = null;
      onAttachCanvasRef.current(null);
    };
  }, []);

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

  const scrcpyActive = Boolean(scrcpyStatus?.running);
  const usingScrcpyTransport = engine !== "embedded" || scrcpyActive;
  const isUsingWebRtc = Boolean(remoteStream) || (engine === "embedded" && isRemoteWebRtc && !scrcpyActive);
  const hasPresentedFrame = Boolean(
    remoteStream || (decodedMetrics?.hasFirstFrame && decodedMetrics.framesRendered > 0),
  );
  const activeStreamRunning = scrcpyActive || mirrorRunning;
  const canSendInput =
    interactionMode !== "disabled" &&
    ((scrcpyActive && Boolean(scrcpyStatus?.inputActive)) ||
      (mirrorRunning && connected && accessibilityEnabled));

  const showTouchDots = useCallback((dots: VisualTouchDot[]) => {
    if (releaseFadeTimerRef.current !== null) {
      clearTimeout(releaseFadeTimerRef.current);
      releaseFadeTimerRef.current = null;
    }
    setVisualTouches(dots);
  }, []);

  const fadeOutTouchDots = useCallback((dots: VisualTouchDot[]) => {
    setVisualTouches(
      dots.map((d) => ({
        ...d,
        phase: d.phase === "gesture_release" ? "gesture_release" : "release",
      })),
    );
    if (releaseFadeTimerRef.current !== null) {
      clearTimeout(releaseFadeTimerRef.current);
    }
    releaseFadeTimerRef.current = window.setTimeout(() => {
      setVisualTouches([]);
      releaseFadeTimerRef.current = null;
    }, 160);
  }, []);

  const sendSingleTouch = useCallback(
    (action: "down" | "move" | "up", normX: number, normY: number) => {
      if (!canSendInput) return;
      if (scrcpyActive) {
        desktopApi.sendScrcpyInput({ kind: "touch", action, normX, normY }).catch(() => {});
      } else {
        onSendRemoteInput({ kind: "pointer", action, normX, normY, pointerId: 0 });
      }
    },
    [canSendInput, onSendRemoteInput, scrcpyActive],
  );

  const applyArbitratorResult = useCallback(
    (res: ArbitratorResult) => {
      if (res.cancelLongPressTimer && longPressTimerRef.current !== null) {
        clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }

      const scrcpyEvents: ScrcpyInputEvent[] = [];
      for (const cmd of res.commands) {
        if (cmd.kind === "single" && cmd.action && cmd.normX !== undefined && cmd.normY !== undefined) {
          if (scrcpyActive) {
            scrcpyEvents.push({
              kind: "touch",
              action: cmd.action,
              normX: cmd.normX,
              normY: cmd.normY,
            });
          } else {
            sendSingleTouch(cmd.action, cmd.normX, cmd.normY);
          }
        } else if (cmd.kind === "multi" && scrcpyActive) {
          scrcpyEvents.push({
            kind: "multi_touch",
            active1: Boolean(cmd.active1),
            normX1: cmd.normX1 ?? 0.5,
            normY1: cmd.normY1 ?? 0.5,
            active2: Boolean(cmd.active2),
            normX2: cmd.normX2 ?? 0.5,
            normY2: cmd.normY2 ?? 0.5,
          });
        }
      }

      const firstEvent = scrcpyEvents[0];
      if (firstEvent && canSendInput && scrcpyActive) {
        const isPureMove =
          scrcpyEvents.length === 1 &&
          res.dots?.[0]?.phase !== "down" &&
          ((firstEvent.kind === "touch" && firstEvent.action === "move") ||
            (firstEvent.kind === "multi_touch" && (firstEvent.active1 || firstEvent.active2)));
        const now = performance.now();
        if (isPureMove && now - lastMoveIpcMsRef.current < 8) {
          // Skip intermediate high-frequency move IPC while arbitrator state stays exact for release
        } else {
          if (isPureMove) {
            lastMoveIpcMsRef.current = now;
          }
          const payload: ScrcpyInputEvent =
            scrcpyEvents.length === 1
              ? firstEvent
              : { kind: "batch", events: scrcpyEvents };
          ipcChainRef.current = ipcChainRef.current
            .then(() => desktopApi.sendScrcpyInput(payload))
            .catch(() => {});
        }
      }

      if (res.dots) {
        showTouchDots(res.dots);
      } else if (res.fadeDots) {
        fadeOutTouchDots(res.fadeDots);
      }

      if (res.startLongPressTimer) {
        if (longPressTimerRef.current !== null) clearTimeout(longPressTimerRef.current);
        const startPt = res.dots?.[0];
        if (startPt) {
          longPressTimerRef.current = window.setTimeout(() => {
            if (arbitratorRef.current.state === "ONE_FINGER_PENDING") {
              showTouchDots([{ id: 0, normX: startPt.normX, normY: startPt.normY, phase: "longpress" }]);
            }
          }, 420);
        }
      }

      if (res.scheduleScrollEndMs !== undefined) {
        if (scrollEndTimerRef.current !== null) clearTimeout(scrollEndTimerRef.current);
        scrollEndTimerRef.current = window.setTimeout(() => {
          scrollEndTimerRef.current = null;
          applyArbitratorResult(arbitratorRef.current.onWheelEnd(performance.now()));
        }, res.scheduleScrollEndMs);
      }

      if (res.schedulePinchEndMs !== undefined) {
        if (pinchEndTimerRef.current !== null) clearTimeout(pinchEndTimerRef.current);
        pinchEndTimerRef.current = window.setTimeout(() => {
          pinchEndTimerRef.current = null;
          applyArbitratorResult(arbitratorRef.current.onPinchEnd(performance.now()));
        }, res.schedulePinchEndMs);
      }
    },
    [fadeOutTouchDots, scrcpyActive, sendSingleTouch, showTouchDots],
  );

  // Guaranteed release handler so no touch ever stays stuck if window blurs or pointer leaves
  const forceReleaseAllTouches = useCallback(() => {
    if (scrollEndTimerRef.current !== null) {
      clearTimeout(scrollEndTimerRef.current);
      scrollEndTimerRef.current = null;
    }
    if (pinchEndTimerRef.current !== null) {
      clearTimeout(pinchEndTimerRef.current);
      pinchEndTimerRef.current = null;
    }
    applyArbitratorResult(arbitratorRef.current.resetHard(performance.now()));
  }, [applyArbitratorResult]);

  useEffect(() => {
    const onBlur = () => forceReleaseAllTouches();
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("blur", onBlur);
      forceReleaseAllTouches();
    };
  }, [forceReleaseAllTouches]);

  // Native non-passive wheel & WKWebView gesture handlers routed cleanly through TrackpadGestureArbitrator
  useEffect(() => {
    const box = displayBoxRef.current;
    if (!box) return;

    const onWheelNative = (e: WheelEvent) => {
      if (!activeStreamRunning || !canSendInput) return;
      e.preventDefault();

      const now = performance.now();
      const rect = box.getBoundingClientRect();
      const cursor = clientToNormalizedCoords(e.clientX, e.clientY, rect);
      lastCursorNormRef.current = cursor;

      // Trackpad Pinch-to-Zoom arrives as ctrlKey + wheel in Chromium/WKWebView
      if (e.ctrlKey && scrcpyActive && interactionMode === "touch") {
        if (arbitratorRef.current.state !== "TWO_FINGER_PINCH") {
          pinchWheelSpreadRef.current = e.deltaY < 0 ? 0.06 : 0.28;
        }
        pinchWheelSpreadRef.current = Math.min(
          0.36,
          Math.max(0.035, pinchWheelSpreadRef.current - e.deltaY * 0.0022),
        );
        applyArbitratorResult(
          arbitratorRef.current.onPinchUpdate(
            cursor.normX,
            cursor.normY,
            pinchWheelSpreadRef.current,
            now,
          ),
        );
        return;
      }

      // Conventional Mouse / UHID wheel mode
      if (scrcpyActive && interactionMode === "mouse") {
        const steps = Math.max(-24, Math.min(24, Math.round(-e.deltaY / 24)));
        if (steps !== 0) {
          desktopApi.sendScrcpyInput({ kind: "wheel", deltaY: steps }).catch(() => {});
        }
        return;
      }

      // Trackpad / Touch Mode: two-finger trackpad scroll & swipe via UHID Multi-Touch digitizer
      if (scrcpyActive && interactionMode === "touch") {
        applyArbitratorResult(
          arbitratorRef.current.onWheelScroll(
            e.deltaX,
            e.deltaY,
            cursor.normX,
            cursor.normY,
            rect.width,
            rect.height,
            now,
          ),
        );
        return;
      }

      // Remote WebRTC / Accessibility fallback scroll coalescing
      const acc = wheelAccumRef.current;
      acc.dx += e.deltaX;
      acc.dy += e.deltaY;
      acc.normX = cursor.normX;
      acc.normY = cursor.normY;
      showTouchDots([{ id: 0, normX: cursor.normX, normY: cursor.normY, phase: "move" }]);
      if (acc.timer === null) {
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
          fadeOutTouchDots([{ id: 0, normX: acc.normX, normY: acc.normY, phase: "gesture_release" }]);
        }, 210);
      }
    };

    type WebKitGestureEvent = Event & { scale?: number; clientX?: number; clientY?: number };

    const onWebKitGestureStart = (raw: Event) => {
      raw.preventDefault();
      if (!activeStreamRunning || !canSendInput || !scrcpyActive || interactionMode !== "touch") return;
      const e = raw as WebKitGestureEvent;
      const rect = box.getBoundingClientRect();
      const cursor =
        typeof e.clientX === "number" && typeof e.clientY === "number"
          ? clientToNormalizedCoords(e.clientX, e.clientY, rect)
          : lastCursorNormRef.current;
      applyArbitratorResult(
        arbitratorRef.current.onPinchUpdate(cursor.normX, cursor.normY, 0.14, performance.now()),
      );
    };

    const onWebKitGestureChange = (raw: Event) => {
      raw.preventDefault();
      if (!activeStreamRunning || !canSendInput || !scrcpyActive || interactionMode !== "touch") return;
      const e = raw as WebKitGestureEvent;
      const rect = box.getBoundingClientRect();
      const cursor =
        typeof e.clientX === "number" && typeof e.clientY === "number"
          ? clientToNormalizedCoords(e.clientX, e.clientY, rect)
          : lastCursorNormRef.current;
      applyArbitratorResult(
        arbitratorRef.current.onPinchUpdate(
          cursor.normX,
          cursor.normY,
          0.14 * (e.scale ?? 1),
          performance.now(),
        ),
      );
    };

    const onWebKitGestureEnd = (raw: Event) => {
      raw.preventDefault();
      if (pinchEndTimerRef.current !== null) {
        clearTimeout(pinchEndTimerRef.current);
        pinchEndTimerRef.current = null;
      }
      applyArbitratorResult(arbitratorRef.current.onPinchEnd(performance.now()));
    };

    box.addEventListener("wheel", onWheelNative, { passive: false });
    box.addEventListener("gesturestart", onWebKitGestureStart, { passive: false });
    box.addEventListener("gesturechange", onWebKitGestureChange, { passive: false });
    box.addEventListener("gestureend", onWebKitGestureEnd, { passive: false });
    return () => {
      box.removeEventListener("wheel", onWheelNative);
      box.removeEventListener("gesturestart", onWebKitGestureStart);
      box.removeEventListener("gesturechange", onWebKitGestureChange);
      box.removeEventListener("gestureend", onWebKitGestureEnd);
    };
  }, [
    activeStreamRunning,
    applyArbitratorResult,
    canSendInput,
    fadeOutTouchDots,
    interactionMode,
    onSendRemoteInput,
    scrcpyActive,
    showTouchDots,
  ]);

  const handleBoxPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!activeStreamRunning || !canSendInput) return;
    stageRef.current?.focus({ preventScroll: true });
    const now = performance.now();
    if (e.button === 2) {
      e.preventDefault();
      if (!arbitratorRef.current.isTapSuppressed(now)) {
        sendNav("back");
      }
      return;
    }
    if (e.button !== 0) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const { normX, normY } = clientToNormalizedCoords(e.clientX, e.clientY, rect);
    lastCursorNormRef.current = { normX, normY };
    const res = arbitratorRef.current.onPointerDown(normX, normY, now);
    if (!res.suppressedTap) {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore if capture unsupported
      }
    }
    applyArbitratorResult(res);
  };

  const handleBoxPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const { normX, normY } = clientToNormalizedCoords(e.clientX, e.clientY, rect);
    lastCursorNormRef.current = { normX, normY };
    if (!canSendInput) return;
    applyArbitratorResult(arbitratorRef.current.onPointerMove(normX, normY, performance.now()));
  };

  const handleBoxPointerUpOrCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const { normX, normY } = clientToNormalizedCoords(e.clientX, e.clientY, rect);
    applyArbitratorResult(
      arbitratorRef.current.onPointerUp(normX, normY, e.type === "pointercancel", performance.now()),
    );
  };

  const handleStageKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!activeStreamRunning) return;
    if (scrcpyActive) {
      if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta") return;
      e.preventDefault();
      desktopApi
        .sendScrcpyInput({
          kind: "key",
          code: e.code,
          key: e.key,
          shift: e.shiftKey,
          ctrl: e.ctrlKey,
          alt: e.altKey,
          meta: e.metaKey,
        })
        .catch(() => {});
      return;
    }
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

  const sendNav = (button: "home" | "back" | "recents" | "notifications" | "power") => {
    if (scrcpyActive) {
      desktopApi.sendScrcpyInput({ kind: "nav", button }).catch(() => {});
    } else {
      onSendRemoteInput({ kind: "nav", button });
    }
  };

  const sendTextDraft = (text: string) => {
    if (!text) return;
    if (scrcpyActive) {
      desktopApi.sendScrcpyInput({ kind: "text", text }).catch(() => {});
    } else if (connected) {
      onSendRemoteInput({ kind: "key", action: "press", keyCode: 0, text, metaState: 0 });
    }
  };

  const scrcpyResDims = parseResolutionDims(scrcpyStatus?.resolution);
  const activeW =
    (decodedMetrics && decodedMetrics.width > 0 ? decodedMetrics.width : null) ??
    scrcpyResDims?.w ??
    remoteDiagnostics.width ??
    720;
  const activeH =
    (decodedMetrics && decodedMetrics.height > 0 ? decodedMetrics.height : null) ??
    scrcpyResDims?.h ??
    remoteDiagnostics.height ??
    1600;
  const fitted = fitAspectBox(boxSize.w, boxSize.h, activeW, activeH);

  const readyAdb =
    adbDevices.find((d) => d.state === "device" && !d.serial.startsWith("adb-")) ??
    adbDevices.find((d) => d.state === "device");

  const startScrcpyEmbedded = () => {
    onStartScrcpy({
      ...(engine === "local_usb" && readyAdb?.serial ? { serial: readyAdb.serial } : {}),
      ...(engine === "local_wifi" && wifiHost.trim() ? { tcpipHost: wifiHost.trim() } : {}),
      maxSize,
      maxFps,
      bitRateBps: bitRateMbps * 1_000_000,
      forwardAudio,
      fullscreen: false,
      stayAwake,
      turnScreenOff,
      inputMode: interactionMode === "disabled" ? "disabled" : "auto",
    });
  };

  const receivedFramesCount =
    scrcpyActive ? scrcpyStatus?.framesReceived ?? 0 : decodedMetrics?.framesReceived ?? 0;
  const decodedFramesCount = decodedMetrics?.framesDecoded ?? 0;
  const renderedFramesCount = decodedMetrics?.framesRendered ?? 0;
  const sourceFps = scrcpyActive
    ? scrcpyStatus?.fps
    : androidMirrorStats?.encoderFps ?? remoteDiagnostics.fps;
  const decodedFps = decodedMetrics?.fps;
  const renderedFps = decodedMetrics?.renderedFps;
  const bitrateMbpsStr =
    decodedMetrics && decodedMetrics.bitrateBps > 0
      ? (decodedMetrics.bitrateBps / 1_000_000).toFixed(1)
      : scrcpyStatus?.throughputKbps != null
        ? (scrcpyStatus.throughputKbps / 1000).toFixed(1)
        : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* Apple iPhone Mirroring Controls Card */}
      <div className="card" style={{ padding: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, flexWrap: "wrap", gap: 10 }}>
          <div className="segmented">
            <button
              type="button"
              className={`segmented-btn ${engine === "local_usb" ? "active" : ""}`}
              onClick={() => setEngine("local_usb")}
            >
              USB Mirror (VideoToolbox)
            </button>
            <button
              type="button"
              className={`segmented-btn ${engine === "local_wifi" ? "active" : ""}`}
              onClick={() => setEngine("local_wifi")}
            >
              Local Wi-Fi
            </button>
            <button
              type="button"
              className={`segmented-btn ${engine === "embedded" ? "active" : ""}`}
              onClick={() => setEngine("embedded")}
            >
              {isRemoteWebRtc ? "Remote WebRTC (Primary)" : "Remote WebRTC"}
            </button>
          </div>
          <span
            className={`pill ${
              hasPresentedFrame
                ? "ok"
                : activeStreamRunning
                  ? "warn"
                  : scrcpyStatus?.lastError
                    ? "danger"
                    : "warn"
            }`}
            style={{ fontSize: 11 }}
          >
            {hasPresentedFrame
              ? `Mirror Live · ${activeW}×${activeH} @ ${formatTelemetryMetric(renderedFps, "FPS")}`
              : activeStreamRunning
                ? "Connecting & Decoding First Frame…"
                : scrcpyStatus?.lastError
                  ? "Stopped with Error"
                  : "Not Mirroring"}
          </span>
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
              <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 4 }}>Input Mode</div>
              <select
                className="input"
                value={interactionMode}
                onChange={(e) => {
                  const next = e.target.value as "touch" | "mouse" | "disabled";
                  forceReleaseAllTouches();
                  setInteractionMode(next);
                }}
              >
                <option value="touch">Trackpad / Touch Mode (Multi-Touch)</option>
                <option value="mouse">Mouse / UHID Wheel Mode</option>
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
          <div style={{ display: "flex", gap: 16, marginTop: 10, flexWrap: "wrap" }}>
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
              Power Off Phone Display on Stop
            </label>
          </div>
        )}

        {engine === "local_wifi" && (
          <div style={{ marginTop: 10 }}>
            <input
              className="input"
              placeholder="Android LAN IP:Port for wireless ADB (e.g. 192.168.0.101:5555)"
              value={wifiHost}
              onChange={(e) => setWifiHost(e.target.value)}
            />
          </div>
        )}

        <div style={{ display: "flex", gap: 8, marginTop: 12, alignItems: "center", flexWrap: "wrap" }}>
          {engine !== "embedded" ? (
            !scrcpyActive ? (
              <button
                type="button"
                className="btn btn-primary"
                disabled={!scrcpyStatus?.scrcpyAvailable || (engine === "local_usb" && !readyAdb)}
                onClick={startScrcpyEmbedded}
              >
                <Play size={13} /> Start Embedded Mirror
              </button>
            ) : (
              <button type="button" className="btn btn-danger" onClick={onStopScrcpy}>
                <Square size={13} /> Stop Mirror (PID {scrcpyStatus?.pid ?? "N/A"})
              </button>
            )
          ) : !mirrorRunning ? (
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
              <Play size={13} /> Start Remote Mirror
            </button>
          ) : (
            <button type="button" className="btn btn-danger" onClick={onStopRemoteMirror}>
              <Square size={13} /> Stop Mirror
            </button>
          )}

          {activeStreamRunning && (
            <>
              <button type="button" className="btn" onClick={toggleStageFullscreen}>
                {isStageFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                {isStageFullscreen ? "Exit Fullscreen" : "Fullscreen"}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  if (scrcpyActive) {
                    desktopApi.requestScrcpyKeyframe().catch(() => {});
                  } else {
                    onRequestKeyframe();
                  }
                }}
              >
                <RefreshCw size={13} /> Resync Frame
              </button>
            </>
          )}
        </div>
      </div>

      {/* EMBEDDED iPHONE-MIRRORING STYLE PHONE STAGE (Frozen Video/Trackpad Engine Preserved) */}
      <div className="card" style={{ padding: 14 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 8,
            flexWrap: "wrap",
            gap: 8,
            fontSize: 12,
          }}
        >
          <span style={{ fontWeight: 600 }}>
            Live Phone Display{" "}
            {usingScrcpyTransport
              ? "(scrcpy-server 5.2 → VideoToolbox Embedded)"
              : encoderName
                ? `(${encoderName})`
                : "(WebRTC / MediaProjection)"}
          </span>
          <span style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            {hasPresentedFrame && (
              <span className="pill ok" style={{ fontSize: 11 }}>
                Src {formatTelemetryMetric(sourceFps, "FPS")} · Render {formatTelemetryMetric(renderedFps, "FPS")} · {bitrateMbpsStr ?? "0.0"} Mbps
              </span>
            )}
            {isViewportFocused && activeStreamRunning && (
              <span className="pill ok" style={{ fontSize: 11 }}>
                <Keyboard size={12} /> Keyboard Active
              </span>
            )}
            <span className={`pill ${canSendInput ? "ok" : "warn"}`} style={{ fontSize: 11 }}>
              {scrcpyActive && scrcpyStatus?.inputActive
                ? interactionMode === "touch"
                  ? scrcpyStatus?.multitouchSupported
                    ? "Trackpad / Touch · Multi-Touch ✓"
                    : "Trackpad / Touch · Single-Point ✓"
                  : interactionMode === "mouse"
                    ? "Mouse / UHID Wheel Mode ✓"
                    : "View Only"
                : canSendInput
                  ? "Accessibility Touch (Single-Finger)"
                  : "Input Inactive"}
            </span>
          </span>
        </div>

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
              height: isStageFullscreen ? "82vh" : "min(54vh, 520px)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <div
              ref={displayBoxRef}
              onPointerDown={handleBoxPointerDown}
              onPointerMove={handleBoxPointerMove}
              onPointerUp={handleBoxPointerUpOrCancel}
              onPointerCancel={handleBoxPointerUpOrCancel}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onContextMenu={(e) => e.preventDefault()}
              style={{
                width: fitted.width,
                height: fitted.height,
                position: "relative",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 12,
                overflow: "hidden",
                isolation: "isolate",
                boxShadow: "0 12px 36px rgba(0,0,0,0.45)",
                border: isViewportFocused
                  ? "2px solid var(--accent)"
                  : "1px solid rgba(255,255,255,0.14)",
                background: "#000",
                touchAction: "none",
                cursor: canSendInput ? (interactionMode === "touch" ? "pointer" : "crosshair") : "default",
                userSelect: "none",
              }}
            >
              {isUsingWebRtc ? (
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  style={{
                    position: "relative",
                    zIndex: 1,
                    width: "100%",
                    height: "100%",
                    objectFit: "fill",
                    pointerEvents: "none",
                    display: remoteStream ? "block" : "none",
                  }}
                />
              ) : (
                <canvas
                  ref={handleCanvasRef}
                  style={{
                    position: "relative",
                    zIndex: 1,
                    width: "100%",
                    height: "100%",
                    pointerEvents: "none",
                    display: hasPresentedFrame ? "block" : "none",
                  }}
                />
              )}

              {/* Translucent Visual Touch & Multi-Touch Indicator aligned strictly to mapped Android coords */}
              {visualTouches.map((dot) => {
                const isTapRelease = dot.phase === "release";
                const isGestureRelease = dot.phase === "gesture_release";
                const isRelease = isTapRelease || isGestureRelease;
                const isLongPress = dot.phase === "longpress";
                const scale = isTapRelease
                  ? 1.45
                  : isGestureRelease
                    ? 0.85
                    : isLongPress
                      ? 1.32
                      : dot.phase === "down"
                        ? 0.94
                        : 1.08;
                return (
                  <div
                    key={dot.id}
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      zIndex: 40,
                      left: `${dot.normX * 100}%`,
                      top: `${dot.normY * 100}%`,
                      width: 34,
                      height: 34,
                      borderRadius: "50%",
                      pointerEvents: "none",
                      willChange: "transform, opacity",
                      transform: `translate3d(-50%, -50%, 0) scale(${scale})`,
                      opacity: isRelease ? 0 : 1,
                      background: isLongPress
                        ? "rgba(245, 158, 11, 0.44)"
                        : "rgba(59, 130, 246, 0.40)",
                      border: isLongPress
                        ? "2.5px solid rgba(251, 191, 36, 0.98)"
                        : "2.5px solid rgba(255, 255, 255, 0.96)",
                      boxShadow: "0 0 0 2px rgba(15, 23, 42, 0.55), 0 4px 14px rgba(0,0,0,0.45)",
                      transition: "transform 110ms ease-out, opacity 160ms ease-out",
                    }}
                  >
                    <div
                      style={{
                        position: "absolute",
                        left: "50%",
                        top: "50%",
                        width: 8,
                        height: 8,
                        borderRadius: "50%",
                        transform: "translate(-50%, -50%)",
                        background: "#ffffff",
                        boxShadow: "0 0 4px rgba(0,0,0,0.5)",
                      }}
                    />
                  </div>
                );
              })}

              {!hasPresentedFrame && (
                <div style={{ color: "#94a3b8", fontSize: 13, padding: 24, textAlign: "center", lineHeight: 1.55 }}>
                  {activeStreamRunning
                    ? "Stream started — waiting for H.264 SPS/PPS & first presented VideoFrame..."
                    : readyAdb
                      ? `Ready to mirror ${readyAdb.model ?? readyAdb.serial} directly inside BridgeOS. Click Start Embedded Mirror above.`
                      : "Connect your Android phone via USB ADB (or pair on Home for WebRTC) and click Start Embedded Mirror."}
                </div>
              )}
            </div>
          </div>

          <div
            style={{
              display: "inline-flex",
              gap: 6,
              flexWrap: "wrap",
              justifyContent: "center",
              padding: "6px 10px",
              borderRadius: 999,
              background: "rgba(255,255,255,0.08)",
              border: "1px solid rgba(255,255,255,0.12)",
              backdropFilter: "blur(12px)",
            }}
          >
            <button type="button" className="btn" style={{ borderRadius: 999 }} disabled={!canSendInput} onClick={() => sendNav("back")}>
              <ArrowLeft size={13} /> Back
            </button>
            <button type="button" className="btn" style={{ borderRadius: 999 }} disabled={!canSendInput} onClick={() => sendNav("home")}>
              <Home size={13} /> Home
            </button>
            <button type="button" className="btn" style={{ borderRadius: 999 }} disabled={!canSendInput} onClick={() => sendNav("recents")}>
              <Layers size={13} /> Recents
            </button>
            <button type="button" className="btn" style={{ borderRadius: 999 }} disabled={!canSendInput} onClick={() => sendNav("notifications")}>
              <Bell size={13} /> Shade
            </button>
            <button type="button" className="btn" style={{ borderRadius: 999 }} disabled={!canSendInput} onClick={() => sendNav("power")}>
              <Power size={13} /> Power
            </button>
            {isStageFullscreen && (
              <button type="button" className="btn btn-danger" style={{ borderRadius: 999 }} onClick={toggleStageFullscreen}>
                <Minimize2 size={13} /> Exit Fullscreen
              </button>
            )}
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, marginTop: 10, alignItems: "center" }}>
          <input
            className="input"
            placeholder="Click phone screen above to tap/drag/scroll/type directly, or paste text here..."
            value={keyDraft}
            onChange={(e) => setKeyDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && keyDraft && canSendInput) {
                e.preventDefault();
                sendTextDraft(keyDraft);
                setKeyDraft("");
              }
            }}
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canSendInput || !keyDraft}
            onClick={() => {
              sendTextDraft(keyDraft);
              setKeyDraft("");
            }}
          >
            Send Text
          </button>
        </div>
      </div>

      {/* TRUTHFUL PIPELINE STATE & TELEMETRY */}
      <div className="card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
          <span style={{ fontWeight: 600, fontSize: 13 }}>Pipeline Health & Telemetry</span>
          <button
            type="button"
            className="btn"
            style={{ fontSize: 11, padding: "4px 10px" }}
            onClick={() => setShowLogs((v) => !v)}
          >
            {showLogs ? "Hide Logs" : "Show Logs"}
          </button>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
          <span className={`pill ${scrcpyStatus?.adbConnected || Boolean(readyAdb) ? "ok" : "warn"}`} style={{ fontSize: 11 }}>
            Device: {scrcpyStatus?.adbConnected || Boolean(readyAdb) ? "Connected" : "Offline"}
          </span>
          <span className={`pill ${pairedCount > 0 ? "ok" : "warn"}`} style={{ fontSize: 11 }}>
            Paired: {pairedCount > 0 ? `Yes (${pairedCount})` : "No"}
          </span>
          <span className={`pill ${scrcpyActive ? "ok" : "warn"}`} style={{ fontSize: 11 }}>
            scrcpy Process: {scrcpyActive ? `PID ${scrcpyStatus?.pid ?? "N/A"}` : "Stopped"}
          </span>
          <span className={`pill ${receivedFramesCount > 0 ? "ok" : "warn"}`} style={{ fontSize: 11 }}>
            Received: {receivedFramesCount} pkts
          </span>
          <span className={`pill ${decodedFramesCount > 0 ? "ok" : "warn"}`} style={{ fontSize: 11 }}>
            Decoded: {decodedFramesCount} frames
          </span>
          <span className={`pill ${hasPresentedFrame ? "ok" : "warn"}`} style={{ fontSize: 11 }}>
            Presented: {renderedFramesCount} frames
          </span>
          <span className={`pill ${canSendInput ? "ok" : "warn"}`} style={{ fontSize: 11 }}>
            Remote Input: {canSendInput ? "Available" : "Inactive"}
          </span>
        </div>

        <div
          className="mono"
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
            gap: 8,
            fontSize: 11,
            padding: "8px 10px",
            borderRadius: 8,
            background: "var(--bg-elevated)",
            color: "var(--text-secondary)",
          }}
        >
          <div>Resolution: <strong>{hasPresentedFrame || scrcpyStatus?.resolution ? `${activeW}×${activeH}` : "N/A"}</strong></div>
          <div>Source / Enc: <strong>{formatTelemetryMetric(sourceFps, "FPS")}</strong></div>
          <div>Dec / Render: <strong>{decodedMetrics ? `${decodedFps ?? 0}/${renderedFps ?? 0} FPS` : "N/A"}</strong></div>
          <div>Bitrate: <strong>{bitrateMbpsStr ? `${bitrateMbpsStr} Mbps` : "N/A"}</strong></div>
          <div>Skipped / Drop: <strong>{(scrcpyStatus?.framesSkipped ?? 0) + (decodedMetrics?.framesDropped ?? 0)}</strong></div>
          <div>Queue / Decode: <strong>{decodedMetrics ? `${decodedMetrics.queueDepth} / ${decodedMetrics.decodeTimeMs} ms` : "N/A"}</strong></div>
          <div>Mac CPU / RAM: <strong>{scrcpyStatus?.cpuPercent != null ? `${scrcpyStatus.cpuPercent}% · ${formatTelemetryMetric(scrcpyStatus.memoryMb, "MB")}` : "N/A"}</strong></div>
          <div>Codec: <strong>{formatTelemetryMetric(decodedMetrics?.codec || scrcpyStatus?.decoderInfo)}</strong></div>
        </div>

        {scrcpyStatus?.stayAwakeWarning && (
          <div style={{ color: "var(--amber)", fontSize: 12, marginTop: 8 }}>
            <strong>Notice:</strong> {scrcpyStatus.stayAwakeWarning}
          </div>
        )}
        {(scrcpyStatus?.lastError || mirrorStatusNote || decodedMetrics?.lastDiagnostic) && (
          <div style={{ fontSize: 11, color: scrcpyStatus?.lastError ? "var(--red)" : "var(--text-muted)", marginTop: 8 }}>
            {scrcpyStatus?.lastError || mirrorStatusNote || decodedMetrics?.lastDiagnostic}
          </div>
        )}
        {showLogs && (
          <pre
            className="mono"
            style={{
              margin: "10px 0 0 0",
              fontSize: 11,
              background: "var(--bg-elevated)",
              padding: 10,
              borderRadius: 8,
              maxHeight: 180,
              overflowY: "auto",
            }}
          >
            {scrcpyStatus?.lastLogs?.length ? scrcpyStatus.lastLogs.join("\n") : "No session logs yet."}
          </pre>
        )}
      </div>
    </div>
  );
}
