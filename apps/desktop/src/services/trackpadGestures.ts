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
  phase: "down" | "move" | "longpress" | "release" | "gesture_release";
}

export type GestureStateKind =
  | "IDLE"
  | "ONE_FINGER_PENDING"
  | "ONE_FINGER_TAP"
  | "ONE_FINGER_DRAG"
  | "TWO_FINGER_SCROLL"
  | "TWO_FINGER_SWIPE"
  | "TWO_FINGER_PINCH"
  | "GESTURE_END";

export interface WheelScrollGestureState {
  phase: "idle" | "active" | "cooldown";
  fingerX: number;
  fingerY: number;
  prevMag: number;
  peakMag: number;
  lastEndedAt: number;
}

export interface TouchOutputCommand {
  kind: "single" | "multi";
  action?: "down" | "move" | "up";
  normX?: number;
  normY?: number;
  active1?: boolean;
  normX1?: number;
  normY1?: number;
  active2?: boolean;
  normX2?: number;
  normY2?: number;
}

export interface ArbitratorResult {
  commands: TouchOutputCommand[];
  dots: VisualTouchDot[] | null;
  fadeDots: VisualTouchDot[] | null;
  suppressedTap: boolean;
  startLongPressTimer?: boolean;
  cancelLongPressTimer?: boolean;
  scheduleScrollEndMs?: number;
  schedulePinchEndMs?: number;
}

export const MIN_DRAG_THRESHOLD_NORM = 0.008;
/** Minimum normalized travel (~3x Android 22px touchSlop on 2400px display) so a lifted scroll never classifies as a tap. */
export const MIN_ANDROID_TOUCH_SLOP_ESCAPE_NORM = 0.032;
/** Minimum cumulative trackpad wheel pixels before committing UHID touch-down, suppressing sub-slop micro-touch noise. */
export const MIN_TWO_FINGER_COMMIT_PX = 3.5;
/** Post two-finger release cooldown during which accidental Tap-to-Click / lingering-finger taps are blocked. */
export const TWO_FINGER_TAP_SUPPRESSION_MS = 280;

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
  threshold = MIN_DRAG_THRESHOLD_NORM,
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

export function buildTwoFingerScrollDots(
  fingerX: number,
  fingerY: number,
  kind: "TWO_FINGER_SCROLL" | "TWO_FINGER_SWIPE",
  phase: VisualTouchDot["phase"],
): VisualTouchDot[] {
  if (kind === "TWO_FINGER_SWIPE") {
    return [
      { id: 1, normX: clamp01(fingerX), normY: Math.max(0.04, fingerY - 0.032), phase },
      { id: 2, normX: clamp01(fingerX), normY: Math.min(0.96, fingerY + 0.032), phase },
    ];
  }
  return [
    { id: 1, normX: Math.max(0.04, fingerX - 0.042), normY: clamp01(fingerY), phase },
    { id: 2, normX: Math.min(0.96, fingerX + 0.042), normY: clamp01(fingerY), phase },
  ];
}

function emptyResult(suppressedTap = false): ArbitratorResult {
  return { commands: [], dots: null, fadeDots: null, suppressedTap };
}

/**
 * Computes a guaranteed slop-escaping endpoint >= `minDist` away from `(downX, downY)`
 * so Android ViewConfiguration never interprets a tiny aborted drag/scroll as a tap.
 */
function ensureSlopEscapePoint(
  downX: number,
  downY: number,
  curX: number,
  curY: number,
  dirX: number,
  dirY: number,
  minDist = MIN_ANDROID_TOUCH_SLOP_ESCAPE_NORM,
): { x: number; y: number; moved: boolean } {
  const dx = curX - downX;
  const dy = curY - downY;
  const curDist = Math.hypot(dx, dy);
  if (curDist >= minDist) {
    return { x: curX, y: curY, moved: false };
  }
  const vecX = curDist > 0.002 ? dx : -dirX;
  const vecY = curDist > 0.002 ? dy : -dirY;
  const vecLen = Math.hypot(vecX, vecY);
  const ux = vecLen > 1e-6 ? vecX / vecLen : 0;
  const uy = vecLen > 1e-6 ? vecY / vecLen : -1;
  // Flip direction if clamping against [0.04, 0.96] would trap travel < minDist
  let targetX = Math.min(0.96, Math.max(0.04, downX + ux * minDist));
  let targetY = Math.min(0.96, Math.max(0.04, downY + uy * minDist));
  if (Math.hypot(targetX - downX, targetY - downY) < minDist * 0.85) {
    targetX = Math.min(0.96, Math.max(0.04, downX - ux * minDist));
    targetY = Math.min(0.96, Math.max(0.04, downY - uy * minDist));
  }
  return { x: targetX, y: targetY, moved: true };
}

/**
 * Unified trackpad & pointer gesture arbitration state machine.
 * Guarantees that two-finger scrolls, swipes, pinches, and post-gesture
 * momentum / lingering-finger releases can NEVER leak or fall back into an Android tap.
 */
export class TrackpadGestureArbitrator {
  public state: GestureStateKind = "IDLE";

  private tapSuppressed = false;
  private tapSuppressionUntilMs = 0;

  // One-finger pointer tracking
  private oneDownX = 0.5;
  private oneDownY = 0.5;
  private oneCurX = 0.5;
  private oneCurY = 0.5;
  private oneTouchDownSent = false;
  private lastOneMoveSentMs = 0;

  // Two-finger scroll/swipe tracking
  private preCommitDx = 0;
  private preCommitDy = 0;
  private twoKind: "TWO_FINGER_SCROLL" | "TWO_FINGER_SWIPE" = "TWO_FINGER_SCROLL";
  private scrollDownX = 0.5;
  private scrollDownY = 0.5;
  private fingerX = 0.5;
  private fingerY = 0.5;
  private pendingReanchor = false;
  private scrollTouchDownSent = false;
  private lastScrollDirX = 0;
  private lastScrollDirY = 0;
  private lastWheelTickMs = 0;
  private hasCompletedWheelGesture = false;
  private prevMomentumMag = 0;
  private lastMomentumSignX = 0;
  private lastMomentumSignY = 0;

  // Two-finger pinch tracking
  private pinchCx = 0.5;
  private pinchCy = 0.5;
  private pinchSpread = 0.14;
  private pinchEndMs = 0;

  public resetHard(nowMs = 0): ArbitratorResult {
    const res = emptyResult();
    if (this.oneTouchDownSent) {
      res.commands.push({ kind: "single", action: "up", normX: this.oneCurX, normY: this.oneCurY });
      res.fadeDots = [{ id: 0, normX: this.oneCurX, normY: this.oneCurY, phase: "release" }];
      this.oneTouchDownSent = false;
    }
    if (this.scrollTouchDownSent) {
      const esc = ensureSlopEscapePoint(
        this.scrollDownX,
        this.scrollDownY,
        this.fingerX,
        this.fingerY,
        this.lastScrollDirX,
        this.lastScrollDirY,
      );
      if (esc.moved) {
        res.commands.push({ kind: "single", action: "move", normX: esc.x, normY: esc.y });
      }
      res.commands.push({ kind: "single", action: "up", normX: esc.x, normY: esc.y });
      res.fadeDots = buildTwoFingerScrollDots(esc.x, esc.y, this.twoKind, "gesture_release");
      this.scrollTouchDownSent = false;
    }
    if (this.state === "TWO_FINGER_PINCH") {
      const pts = computePinchPoints(this.pinchCx, this.pinchCy, this.pinchSpread);
      res.commands.push({
        kind: "multi",
        active1: false,
        normX1: pts.x1,
        normY1: pts.y1,
        active2: false,
        normX2: pts.x2,
        normY2: pts.y2,
      });
      res.fadeDots = [
        { id: 1, normX: pts.x1, normY: pts.y1, phase: "gesture_release" },
        { id: 2, normX: pts.x2, normY: pts.y2, phase: "gesture_release" },
      ];
      this.pinchEndMs = nowMs;
    }
    this.preCommitDx = 0;
    this.preCommitDy = 0;
    this.pendingReanchor = false;
    this.hasCompletedWheelGesture = false;
    this.tapSuppressed = false;
    this.state = "IDLE";
    res.cancelLongPressTimer = true;
    return res;
  }

  public isTapSuppressed(nowMs: number): boolean {
    return (
      this.tapSuppressed ||
      nowMs < this.tapSuppressionUntilMs ||
      this.state === "TWO_FINGER_SCROLL" ||
      this.state === "TWO_FINGER_SWIPE" ||
      this.state === "TWO_FINGER_PINCH"
    );
  }

  public onPointerDown(normX: number, normY: number, nowMs: number): ArbitratorResult {
    if (this.isTapSuppressed(nowMs)) {
      // Suppress accidental tap-to-click or lingering finger touchdown during/after 2-finger gesture
      return emptyResult(true);
    }
    if (this.state === "ONE_FINGER_PENDING" || this.state === "ONE_FINGER_DRAG") {
      // Duplicate pointerdown before clean pointerup
      return emptyResult(false);
    }

    this.state = "ONE_FINGER_PENDING";
    this.tapSuppressed = false;
    this.oneDownX = normX;
    this.oneDownY = normY;
    this.oneCurX = normX;
    this.oneCurY = normY;
    this.oneTouchDownSent = true;
    this.lastOneMoveSentMs = 0;

    return {
      commands: [{ kind: "single", action: "down", normX, normY }],
      dots: [{ id: 0, normX, normY, phase: "down" }],
      fadeDots: null,
      suppressedTap: false,
      startLongPressTimer: true,
    };
  }

  public onPointerMove(normX: number, normY: number, nowMs: number): ArbitratorResult {
    if (this.state !== "ONE_FINGER_PENDING" && this.state !== "ONE_FINGER_DRAG") {
      return emptyResult(false);
    }
    if (this.isTapSuppressed(nowMs)) {
      return emptyResult(true);
    }

    this.oneCurX = normX;
    this.oneCurY = normY;
    const alreadyDragged = this.state === "ONE_FINGER_DRAG";
    if (!shouldEmitDragMove(this.oneDownX, this.oneDownY, normX, normY, alreadyDragged)) {
      return emptyResult(false);
    }

    const enteringDrag = !alreadyDragged;
    this.state = "ONE_FINGER_DRAG";
    if (!enteringDrag && nowMs - this.lastOneMoveSentMs < 8) {
      return {
        commands: [],
        dots: null,
        fadeDots: null,
        suppressedTap: false,
        cancelLongPressTimer: enteringDrag,
      };
    }
    this.lastOneMoveSentMs = nowMs;

    return {
      commands: [{ kind: "single", action: "move", normX, normY }],
      dots: [{ id: 0, normX, normY, phase: "move" }],
      fadeDots: null,
      suppressedTap: false,
      cancelLongPressTimer: enteringDrag,
    };
  }

  public onPointerUp(normX: number, normY: number, isCancel: boolean, nowMs: number): ArbitratorResult {
    if (this.tapSuppressed) {
      // Permanently suppressed for this gesture: never fall back to tap
      if (this.oneTouchDownSent) {
        const esc = ensureSlopEscapePoint(this.oneDownX, this.oneDownY, this.oneCurX, this.oneCurY, 0, 1);
        const cmds: TouchOutputCommand[] = [];
        if (esc.moved) {
          cmds.push({ kind: "single", action: "move", normX: esc.x, normY: esc.y });
        }
        cmds.push({ kind: "single", action: "up", normX: esc.x, normY: esc.y });
        this.oneTouchDownSent = false;
        this.state = "IDLE";
        return { commands: cmds, dots: null, fadeDots: null, suppressedTap: true, cancelLongPressTimer: true };
      }
      return emptyResult(true);
    }

    if (this.state !== "ONE_FINGER_PENDING" && this.state !== "ONE_FINGER_DRAG") {
      return emptyResult(true);
    }

    const wasDrag = this.state === "ONE_FINGER_DRAG";
    const endX = wasDrag ? normX : this.oneDownX;
    const endY = wasDrag ? normY : this.oneDownY;
    this.oneTouchDownSent = false;

    const cmds: TouchOutputCommand[] = [];
    if (!wasDrag && isCancel) {
      // Cancelled pending touch must escape touchSlop so it never registers as a tap
      const esc = ensureSlopEscapePoint(this.oneDownX, this.oneDownY, endX, endY, 0, 1);
      if (esc.moved) {
        cmds.push({ kind: "single", action: "move", normX: esc.x, normY: esc.y });
      }
      cmds.push({ kind: "single", action: "up", normX: esc.x, normY: esc.y });
      this.state = "GESTURE_END";
      this.state = "IDLE";
      return {
        commands: cmds,
        dots: null,
        fadeDots: [{ id: 0, normX: esc.x, normY: esc.y, phase: "gesture_release" }],
        suppressedTap: true,
        cancelLongPressTimer: true,
      };
    }

    this.state = wasDrag ? "GESTURE_END" : "ONE_FINGER_TAP";
    this.state = "IDLE";
    cmds.push({ kind: "single", action: "up", normX: endX, normY: endY });
    return {
      commands: cmds,
      dots: null,
      fadeDots: [{ id: 0, normX: endX, normY: endY, phase: "release" }],
      suppressedTap: false,
      cancelLongPressTimer: true,
    };
  }

  private isMomentumTail(deltaX: number, deltaY: number, nowMs: number): boolean {
    if (this.state !== "GESTURE_END" || !this.hasCompletedWheelGesture) return false;
    const dt = nowMs - this.lastWheelTickMs;
    if (dt > 220) return false;
    const mag = Math.hypot(deltaX, deltaY);
    if (mag < 0.2) return true;
    const sameSign =
      deltaX * this.lastMomentumSignX + deltaY * this.lastMomentumSignY >= 0 ||
      (this.lastMomentumSignX === 0 && this.lastMomentumSignY === 0);
    // Sharp acceleration (> 1.45x previous decaying tick AND >= 10px) signals a genuine new 2-finger swipe
    if (sameSign && mag <= Math.max(22, this.prevMomentumMag * 1.35)) {
      this.prevMomentumMag = mag;
      this.lastWheelTickMs = nowMs;
      return true;
    }
    return false;
  }

  public onWheelScroll(
    deltaX: number,
    deltaY: number,
    cursorX: number,
    cursorY: number,
    rectWidth: number,
    rectHeight: number,
    nowMs: number,
  ): ArbitratorResult {
    // Any wheel activity immediately locks out tap handling
    this.tapSuppressed = true;
    this.tapSuppressionUntilMs = Math.max(this.tapSuppressionUntilMs, nowMs + TWO_FINGER_TAP_SUPPRESSION_MS);

    // Ignore stray wheel ticks during or right after a 2-finger pinch
    if (this.state === "TWO_FINGER_PINCH" || nowMs - this.pinchEndMs < 180) {
      return { ...emptyResult(true), cancelLongPressTimer: true };
    }

    if (this.isMomentumTail(deltaX, deltaY, nowMs)) {
      return emptyResult(true);
    }

    const mag = Math.hypot(deltaX, deltaY);
    if (mag < 0.4) {
      return emptyResult(true);
    }

    // If pointerdown happened just before wheel started, absorb it into scroll (never tap!)
    const absorbedPendingOneFinger =
      (this.state === "ONE_FINGER_PENDING" || this.state === "ONE_FINGER_DRAG") &&
      this.oneTouchDownSent;

    const cmds: TouchOutputCommand[] = [];
    let dots: VisualTouchDot[] | null = null;

    if (absorbedPendingOneFinger) {
      this.oneTouchDownSent = false;
      this.scrollTouchDownSent = true;
      this.scrollDownX = this.oneDownX;
      this.scrollDownY = this.oneDownY;
      this.fingerX = this.oneCurX;
      this.fingerY = this.oneCurY;
      this.pendingReanchor = false;
      this.twoKind =
        Math.abs(deltaX) > Math.abs(deltaY) * 1.15 ? "TWO_FINGER_SWIPE" : "TWO_FINGER_SCROLL";
      this.state = this.twoKind;
    } else if (this.state !== "TWO_FINGER_SCROLL" && this.state !== "TWO_FINGER_SWIPE") {
      // Accumulate small pre-commit deltas so resting 2-finger micro-jitters never inject a sub-slop UHID down
      this.preCommitDx += deltaX;
      this.preCommitDy += deltaY;
      this.lastWheelTickMs = nowMs;
      if (Math.hypot(this.preCommitDx, this.preCommitDy) < MIN_TWO_FINGER_COMMIT_PX) {
        return {
          commands: [],
          dots: buildTwoFingerScrollDots(cursorX, cursorY, "TWO_FINGER_SCROLL", "down"),
          fadeDots: null,
          suppressedTap: true,
          cancelLongPressTimer: true,
          scheduleScrollEndMs: 95,
        };
      }

      const effDx = this.preCommitDx;
      const effDy = this.preCommitDy;
      this.preCommitDx = 0;
      this.preCommitDy = 0;
      this.hasCompletedWheelGesture = false;
      deltaX = effDx;
      deltaY = effDy;

      this.twoKind =
        Math.abs(deltaX) > Math.abs(deltaY) * 1.15 ? "TWO_FINGER_SWIPE" : "TWO_FINGER_SCROLL";
      this.state = this.twoKind;
      const anchor = computeScrollAnchor(cursorX, cursorY, deltaX, deltaY);
      this.scrollDownX = anchor.x;
      this.scrollDownY = anchor.y;
      this.fingerX = anchor.x;
      this.fingerY = anchor.y;
      this.pendingReanchor = false;
      this.scrollTouchDownSent = true;
      cmds.push({ kind: "single", action: "down", normX: this.fingerX, normY: this.fingerY });
    }

    if (this.pendingReanchor) {
      const reAnchor = computeScrollAnchor(cursorX, cursorY, deltaX, deltaY);
      this.scrollDownX = reAnchor.x;
      this.scrollDownY = reAnchor.y;
      this.fingerX = reAnchor.x;
      this.fingerY = reAnchor.y;
      this.pendingReanchor = false;
      this.scrollTouchDownSent = true;
      cmds.push({ kind: "single", action: "down", normX: this.fingerX, normY: this.fingerY });
    }

    const step = computeTouchScrollStep(
      this.fingerX,
      this.fingerY,
      deltaX,
      deltaY,
      rectWidth,
      rectHeight,
      1.25,
    );
    this.lastScrollDirX = deltaX;
    this.lastScrollDirY = deltaY;
    this.lastWheelTickMs = nowMs;
    this.prevMomentumMag = mag;
    this.lastMomentumSignX = deltaX;
    this.lastMomentumSignY = deltaY;

    if (step.needsReanchor) {
      // Lift cleanly at safe margin — NEVER send a fresh DOWN until actual subsequent movement arrives!
      const esc = ensureSlopEscapePoint(
        this.scrollDownX,
        this.scrollDownY,
        step.nextX,
        step.nextY,
        deltaX,
        deltaY,
      );
      cmds.push({ kind: "single", action: "move", normX: esc.x, normY: esc.y });
      cmds.push({ kind: "single", action: "up", normX: esc.x, normY: esc.y });
      this.scrollTouchDownSent = false;
      this.pendingReanchor = true;
      this.fingerX = esc.x;
      this.fingerY = esc.y;
    } else {
      this.fingerX = step.nextX;
      this.fingerY = step.nextY;
      cmds.push({ kind: "single", action: "move", normX: this.fingerX, normY: this.fingerY });
    }

    dots = buildTwoFingerScrollDots(this.fingerX, this.fingerY, this.twoKind, "move");
    return {
      commands: cmds,
      dots,
      fadeDots: null,
      suppressedTap: true,
      cancelLongPressTimer: true,
      scheduleScrollEndMs: 95,
    };
  }

  public onWheelEnd(nowMs: number): ArbitratorResult {
    this.preCommitDx = 0;
    this.preCommitDy = 0;
    this.pendingReanchor = false;
    this.tapSuppressionUntilMs = Math.max(this.tapSuppressionUntilMs, nowMs + TWO_FINGER_TAP_SUPPRESSION_MS);

    if (this.state !== "TWO_FINGER_SCROLL" && this.state !== "TWO_FINGER_SWIPE") {
      this.tapSuppressed = false;
      if (this.state === "GESTURE_END") {
        return {
          commands: [],
          dots: null,
          fadeDots: buildTwoFingerScrollDots(this.fingerX, this.fingerY, this.twoKind, "gesture_release"),
          suppressedTap: true,
        };
      }
      return {
        commands: [],
        dots: null,
        fadeDots: buildTwoFingerScrollDots(this.fingerX, this.fingerY, this.twoKind, "gesture_release"),
        suppressedTap: true,
      };
    }

    const cmds: TouchOutputCommand[] = [];
    if (this.scrollTouchDownSent) {
      // Critical invariant: guarantee travel >= MIN_ANDROID_TOUCH_SLOP_ESCAPE_NORM before UP so Android never sees a tap
      const esc = ensureSlopEscapePoint(
        this.scrollDownX,
        this.scrollDownY,
        this.fingerX,
        this.fingerY,
        this.lastScrollDirX,
        this.lastScrollDirY,
      );
      if (esc.moved) {
        cmds.push({ kind: "single", action: "move", normX: esc.x, normY: esc.y });
      }
      cmds.push({ kind: "single", action: "up", normX: esc.x, normY: esc.y });
      this.fingerX = esc.x;
      this.fingerY = esc.y;
      this.scrollTouchDownSent = false;
    }

    this.lastWheelTickMs = nowMs;
    this.hasCompletedWheelGesture = true;
    this.state = "GESTURE_END";
    this.tapSuppressed = false;

    return {
      commands: cmds,
      dots: null,
      fadeDots: buildTwoFingerScrollDots(this.fingerX, this.fingerY, this.twoKind, "gesture_release"),
      suppressedTap: true,
    };
  }

  public onPinchUpdate(
    cx: number,
    cy: number,
    spread: number,
    nowMs: number,
  ): ArbitratorResult {
    this.tapSuppressed = true;
    this.tapSuppressionUntilMs = Math.max(this.tapSuppressionUntilMs, nowMs + TWO_FINGER_TAP_SUPPRESSION_MS);
    const cmds: TouchOutputCommand[] = [];

    // Cleanly terminate any leaked single-finger or buffered scroll state without tapping
    if (this.oneTouchDownSent) {
      const esc = ensureSlopEscapePoint(this.oneDownX, this.oneDownY, this.oneCurX, this.oneCurY, 0, 1);
      if (esc.moved) {
        cmds.push({ kind: "single", action: "move", normX: esc.x, normY: esc.y });
      }
      cmds.push({ kind: "single", action: "up", normX: esc.x, normY: esc.y });
      this.oneTouchDownSent = false;
    }
    if (this.scrollTouchDownSent) {
      const esc = ensureSlopEscapePoint(
        this.scrollDownX,
        this.scrollDownY,
        this.fingerX,
        this.fingerY,
        this.lastScrollDirX,
        this.lastScrollDirY,
      );
      if (esc.moved) {
        cmds.push({ kind: "single", action: "move", normX: esc.x, normY: esc.y });
      }
      cmds.push({ kind: "single", action: "up", normX: esc.x, normY: esc.y });
      this.scrollTouchDownSent = false;
    }
    this.preCommitDx = 0;
    this.preCommitDy = 0;
    this.pendingReanchor = false;

    const isStart = this.state !== "TWO_FINGER_PINCH";
    if (isStart) {
      this.pinchCx = cx;
      this.pinchCy = cy;
    }
    this.pinchSpread = Math.min(0.36, Math.max(0.035, spread));
    this.state = "TWO_FINGER_PINCH";
    const pts = computePinchPoints(this.pinchCx, this.pinchCy, this.pinchSpread);
    cmds.push({
      kind: "multi",
      active1: true,
      normX1: pts.x1,
      normY1: pts.y1,
      active2: true,
      normX2: pts.x2,
      normY2: pts.y2,
    });

    const phase: VisualTouchDot["phase"] = isStart ? "down" : "move";
    return {
      commands: cmds,
      dots: [
        { id: 1, normX: pts.x1, normY: pts.y1, phase },
        { id: 2, normX: pts.x2, normY: pts.y2, phase },
      ],
      fadeDots: null,
      suppressedTap: true,
      cancelLongPressTimer: true,
      schedulePinchEndMs: 130,
    };
  }

  public onPinchEnd(nowMs: number): ArbitratorResult {
    this.tapSuppressionUntilMs = Math.max(this.tapSuppressionUntilMs, nowMs + TWO_FINGER_TAP_SUPPRESSION_MS);
    this.pinchEndMs = nowMs;
    if (this.state !== "TWO_FINGER_PINCH") {
      this.tapSuppressed = false;
      return emptyResult(true);
    }

    const pts = computePinchPoints(this.pinchCx, this.pinchCy, this.pinchSpread);
    this.state = "GESTURE_END";
    this.tapSuppressed = false;

    return {
      commands: [
        {
          kind: "multi",
          active1: false,
          normX1: pts.x1,
          normY1: pts.y1,
          active2: false,
          normX2: pts.x2,
          normY2: pts.y2,
        },
      ],
      dots: null,
      fadeDots: [
        { id: 1, normX: pts.x1, normY: pts.y1, phase: "gesture_release" },
        { id: 2, normX: pts.x2, normY: pts.y2, phase: "gesture_release" },
      ],
      suppressedTap: true,
    };
  }
}
