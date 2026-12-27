export interface NormalizedRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface VisualTouchDot {
  id: number;
  normX: number;
  normY: number;
  phase: "down" | "move" | "longpress" | "release";
}

export interface WheelScrollGestureState {
  phase: "idle" | "active" | "cooldown";
  fingerX: number;
  fingerY: number;
  prevMag: number;
  peakMag: number;
  lastEndedAt: number;
}

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0.5;
  return Math.min(1, Math.max(0, v));
}

export function clientToNormalizedCoords(
  clientX: number,
  clientY: number,
  rect: NormalizedRect,
): { normX: number; normY: number } {
  const safeW = Math.max(1, rect.width);
  const safeH = Math.max(1, rect.height);
  return {
    normX: clamp01((clientX - rect.left) / safeW),
    normY: clamp01((clientY - rect.top) / safeH),
  };
}

/**
 * Prevents tiny Force-Touch finger tremor from cancelling an Android long press.
 * Once moved past `threshold` (~0.008 normalized = ~4-5px), moves stream continuously.
 */
export function shouldEmitDragMove(
  startX: number,
  startY: number,
  curX: number,
  curY: number,
  alreadyDragged: boolean,
  threshold = 0.008,
): boolean {
  if (alreadyDragged) return true;
  return Math.hypot(curX - startX, curY - startY) >= threshold;
}

/**
 * Detects post-release macOS trackpad momentum inertia so a swipe release triggers
 * a clean Android fling instead of starting a stale second ghost scroll.
 */
export function isTrailingMomentumTick(
  state: WheelScrollGestureState,
  deltaX: number,
  deltaY: number,
  nowMs: number,
): boolean {
  if (state.phase !== "cooldown") return false;
  if (nowMs - state.lastEndedAt > 240) return false;
  const mag = Math.hypot(deltaX, deltaY);
  // Active new two-finger swipe has significant impulse or exceeds decaying tail
  if (mag >= 18) return false;
  return mag <= Math.max(14, state.prevMag * 1.15);
}

/**
 * Anchors a virtual finger safely inside the viewport when starting a two-finger
 * trackpad scroll/swipe, including top-edge shade pull-downs when cursor is near top.
 */
export function computeScrollAnchor(
  cursorX: number,
  cursorY: number,
  deltaX: number,
  deltaY: number,
): { x: number; y: number } {
  const nearTopPullDown = cursorY < 0.14 && deltaY < 0 && Math.abs(deltaY) >= Math.abs(deltaX);
  if (nearTopPullDown) {
    return { x: Math.min(0.88, Math.max(0.12, cursorX)), y: 0.015 };
  }
  return {
    x: Math.min(0.88, Math.max(0.12, cursorX)),
    y: Math.min(0.88, Math.max(0.12, cursorY)),
  };
}

/**
 * Converts a two-finger trackpad wheel delta (Natural Scrolling: +deltaY slides content up -> finger moves up)
 * into normalized touchscreen movement, signaling when finger hits safe margin and needs re-anchoring.
 */
export function computeTouchScrollStep(
  fingerX: number,
  fingerY: number,
  deltaX: number,
  deltaY: number,
  rectWidth: number,
  rectHeight: number,
  sensitivity = 1.2,
): { nextX: number; nextY: number; needsReanchor: boolean } {
  const safeW = Math.max(120, rectWidth);
  const safeH = Math.max(160, rectHeight);
  const stepX = (-deltaX / safeW) * sensitivity;
  const stepY = (-deltaY / safeH) * sensitivity;

  const rawX = fingerX + stepX;
  const rawY = fingerY + stepY;
  const nextX = Math.min(0.96, Math.max(0.04, rawX));
  const nextY = Math.min(0.96, Math.max(0.04, rawY));
  const needsReanchor =
    (rawY < 0.04 && stepY < 0) ||
    (rawY > 0.96 && stepY > 0) ||
    (rawX < 0.04 && stepX < 0) ||
    (rawX > 0.96 && stepX > 0);

  return { nextX, nextY, needsReanchor };
}

/**
 * Computes symmetric 2-finger pinch coordinates around (centerX, centerY)
 * clamped inside [0.04, 0.96] so both contacts stay inside Android's digitizer bounds.
 */
export function computePinchPoints(
  centerX: number,
  centerY: number,
  spread: number,
): { x1: number; y1: number; x2: number; y2: number } {
  const cx = Math.min(0.85, Math.max(0.15, centerX));
  const cy = Math.min(0.85, Math.max(0.15, centerY));
  const s = Math.min(0.36, Math.max(0.035, spread));
  const x1 = Math.min(0.96, Math.max(0.04, cx - s * 0.72));
  const y1 = Math.min(0.96, Math.max(0.04, cy - s * 0.72));
  const x2 = Math.min(0.96, Math.max(0.04, cx + s * 0.72));
  const y2 = Math.min(0.96, Math.max(0.04, cy + s * 0.72));
  return { x1, y1, x2, y2 };
}
