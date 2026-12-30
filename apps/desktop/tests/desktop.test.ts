import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_BRIDGE_SETTINGS,
  DEFAULT_SIGNALING_URL,
  assembleDataChannelFrame,
  computeSignalingRoomId,
  formatTelemetryMetric,
  isAuthenticatedSession,
  sanitizeRemotePath,
  sha256Hex,
  splitDataChannelFrames,
} from "../src/services/bridgeClient";
import {
  buildAvccDescription,
  extractAnnexBNalUnits,
  parseH264Packet,
  toAvccSample,
} from "../src/services/h264Decoder";
import { fitAspectBox } from "../src/pages/MirrorPage";
import { mergeContactBatch, type ContactSyncAccumulator } from "../src/services/contactSync";
import {
  MIN_ANDROID_TOUCH_SLOP_ESCAPE_NORM,
  TrackpadGestureArbitrator,
  clientToNormalizedCoords,
  computePinchPoints,
  computeScrollAnchor,
  computeTouchScrollStep,
  isTrailingMomentumTick,
  shouldEmitDragMove,
  type WheelScrollGestureState,
} from "../src/services/trackpadGestures";

describe("@bridgeos/desktop", () => {
  it("uses zero-cost defaults with deployed free-tier Cloudflare signaling URL and no pre-billed TURN", () => {
    expect(DEFAULT_BRIDGE_SETTINGS.signalingUrl).toBe(DEFAULT_SIGNALING_URL);
    expect(DEFAULT_BRIDGE_SETTINGS.customTurnUrls).toBe("");
    expect(DEFAULT_BRIDGE_SETTINGS.clipboardSyncEnabled).toBe(true);
    expect(DEFAULT_BRIDGE_SETTINGS.autoReconnect).toBe(true);
  });

  it("computes deterministic 32-char signaling room IDs within Cloudflare DO bounds", async () => {
    const r1 = await computeSignalingRoomId("mac-1234-uuid", "android-5678-uuid");
    const r2 = await computeSignalingRoomId("android-5678-uuid", "mac-1234-uuid");
    expect(r1).toBe(r2);
    expect(r1).toMatch(/^[a-f0-9]{32}$/);
  });

  it("re-exports path sanitization and SHA-256 verification helpers", async () => {
    expect(sanitizeRemotePath("/DCIM/../secret").ok).toBe(false);
    expect(sanitizeRemotePath("/Download/report.pdf")).toEqual({
      ok: true,
      normalized: "/Download/report.pdf",
    });
    expect(await sha256Hex("BridgeOS-File")).toHaveLength(64);
  });

  it("never treats unauthenticated or failed USB/LAN transports as connected", () => {
    expect(isAuthenticatedSession("usb", "unauthenticated")).toBe(false);
    expect(isAuthenticatedSession("usb", "authenticating")).toBe(false);
    expect(isAuthenticatedSession("usb", "error")).toBe(false);
    expect(isAuthenticatedSession("lan", "error")).toBe(false);
    expect(isAuthenticatedSession("disconnected", "authenticated")).toBe(false);
    expect(isAuthenticatedSession("usb", "authenticated")).toBe(true);
    expect(isAuthenticatedSession("lan", "authenticated")).toBe(true);
    expect(isAuthenticatedSession("webrtc_direct", "authenticated")).toBe(true);
  });

  it("parses BridgeOS H.264 binary frames and builds valid avcC descriptions", () => {
    // 16-byte header ('BR', v=1, flags=keyframe(2)|config(1), pts=1000us, 720x1600) + Annex-B SPS/PPS
    const payload = new Uint8Array([
      0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0x00, 0x1f, // SPS
      0x00, 0x00, 0x00, 0x01, 0x68, 0xce, 0x3c, 0x80, // PPS
      0x00, 0x00, 0x01, 0x65, 0x88, 0x84,             // IDR (3-byte start code)
    ]);
    const pkt = new Uint8Array(16 + payload.byteLength);
    const dv = new DataView(pkt.buffer);
    pkt[0] = 0x42; // B
    pkt[1] = 0x52; // R
    pkt[2] = 0x01; // version
    pkt[3] = 0x03; // config + keyframe
    dv.setUint32(4, 0, false);
    dv.setUint32(8, 1000, false);
    dv.setUint16(12, 720, false);
    dv.setUint16(14, 1600, false);
    pkt.set(payload, 16);

    const parsed = parseH264Packet(pkt);
    expect(parsed).not.toBeNull();
    expect(parsed?.width).toBe(720);
    expect(parsed?.height).toBe(1600);
    expect(parsed?.ptsUs).toBe(1000);
    expect(parsed?.isCodecConfig).toBe(true);
    expect(parsed?.isKeyFrame).toBe(true);

    const nals = extractAnnexBNalUnits(parsed!.payload);
    expect(nals).toHaveLength(3);
    const [sps, pps, idr] = nals;
    if (!sps || !pps || !idr) throw new Error("Expected 3 NAL units");
    expect((sps[0] ?? 0) & 0x1f).toBe(7); // SPS
    expect((pps[0] ?? 0) & 0x1f).toBe(8); // PPS
    expect((idr[0] ?? 0) & 0x1f).toBe(5); // IDR

    const { codec, description } = buildAvccDescription(sps, pps);
    expect(codec).toBe("avc1.42001f");
    expect(description[0]).toBe(1);
    expect(description[5]).toBe(0xe1);

    const avccSample = toAvccSample([idr]);
    const sampleDv = new DataView(avccSample.buffer);
    expect(sampleDv.getUint32(0, false)).toBe(idr.byteLength);
  });

  it("fits portrait and landscape aspect ratios accurately inside any resized window", () => {
    const portraitWideWin = fitAspectBox(900, 580, 720, 1600);
    expect(portraitWideWin).toEqual({ width: 261, height: 580 });

    const portraitNarrowWin = fitAspectBox(200, 580, 720, 1600);
    expect(portraitNarrowWin).toEqual({ width: 200, height: 444 });

    const landscapeWin = fitAspectBox(800, 580, 1600, 720);
    expect(landscapeWin).toEqual({ width: 800, height: 360 });
  });

  it("formats missing or null scrcpy telemetry metrics as N/A instead of null FPS", () => {
    expect(formatTelemetryMetric(null, "FPS")).toBe("N/A");
    expect(formatTelemetryMetric(undefined, "FPS")).toBe("N/A");
    expect(formatTelemetryMetric(Number.NaN, "FPS")).toBe("N/A");
    expect(formatTelemetryMetric("")).toBe("N/A");
    expect(formatTelemetryMetric(0, "FPS")).toBe("0 FPS");
    expect(formatTelemetryMetric(60, "FPS")).toBe("60 FPS");
    expect(formatTelemetryMetric("720x1600")).toBe("720x1600");
    expect(formatTelemetryMetric(2.4, "%")).toBe("2.4 %");
  });

  it("maps resized and letterboxed display coordinates accurately with edge clamping", () => {
    const rect = { left: 120, top: 80, width: 260, height: 580 };
    expect(clientToNormalizedCoords(250, 370, rect)).toEqual({
      normX: 0.5,
      normY: 0.5,
    });
    expect(clientToNormalizedCoords(40, 20, rect)).toEqual({
      normX: 0,
      normY: 0,
    });
    expect(clientToNormalizedCoords(600, 900, rect)).toEqual({
      normX: 1,
      normY: 1,
    });
  });

  it("preserves long-press stillness below tremor threshold and enters continuous drag past 0.008", () => {
    expect(shouldEmitDragMove(0.5, 0.5, 0.503, 0.504, false)).toBe(false);
    expect(shouldEmitDragMove(0.5, 0.5, 0.509, 0.5, false)).toBe(true);
    expect(shouldEmitDragMove(0.5, 0.5, 0.501, 0.501, true)).toBe(true);
  });

  it("filters decaying macOS trackpad momentum ticks within cooldown while accepting new swipes", () => {
    const cooldownState: WheelScrollGestureState = {
      phase: "cooldown",
      fingerX: 0.5,
      fingerY: 0.5,
      prevMag: 6,
      peakMag: 24,
      lastEndedAt: 1000,
    };
    expect(isTrailingMomentumTick(cooldownState, 0, 5, 1080)).toBe(true);
    expect(isTrailingMomentumTick(cooldownState, 0, 22, 1080)).toBe(false);
    expect(isTrailingMomentumTick(cooldownState, 0, 5, 1300)).toBe(false);
    expect(
      isTrailingMomentumTick({ ...cooldownState, phase: "idle" }, 0, 5, 1080),
    ).toBe(false);
  });

  it("computes Natural Scrolling finger steps, top-edge shade pull-downs, and safe margin re-anchoring", () => {
    expect(computeScrollAnchor(0.5, 0.08, 0, -12)).toEqual({ x: 0.5, y: 0.015 });
    expect(computeScrollAnchor(0.02, 0.5, 0, 12)).toEqual({ x: 0.12, y: 0.5 });

    // Positive deltaY moves virtual finger UP (smaller Y) so content scrolls down naturally
    const stepUp = computeTouchScrollStep(0.5, 0.5, 0, 50, 260, 500, 1.0);
    expect(stepUp.nextX).toBe(0.5);
    expect(stepUp.nextY).toBeCloseTo(0.4, 5);
    expect(stepUp.needsReanchor).toBe(false);

    // Reaching top margin requests re-anchor rather than sticking
    const edgeStep = computeTouchScrollStep(0.5, 0.06, 0, 40, 260, 500, 1.0);
    expect(edgeStep.nextY).toBe(0.04);
    expect(edgeStep.needsReanchor).toBe(true);
  });

  it("keeps symmetric two-finger pinch coordinates within safe Android digitizer bounds", () => {
    const tightPinch = computePinchPoints(0.5, 0.5, 0.1);
    expect(tightPinch.x1).toBeCloseTo(0.428, 5);
    expect(tightPinch.y1).toBeCloseTo(0.428, 5);
    expect(tightPinch.x2).toBeCloseTo(0.572, 5);
    expect(tightPinch.y2).toBeCloseTo(0.572, 5);

    const cornerPinch = computePinchPoints(0.01, 0.99, 0.5);
    expect(cornerPinch.x1).toBeGreaterThanOrEqual(0.04);
    expect(cornerPinch.y1).toBeGreaterThanOrEqual(0.04);
    expect(cornerPinch.x2).toBeLessThanOrEqual(0.96);
    expect(cornerPinch.y2).toBeLessThanOrEqual(0.96);
  });

  it("arbitrates single-finger tap and drag cleanly without regressions", () => {
    const arb = new TrackpadGestureArbitrator();
    const down = arb.onPointerDown(0.45, 0.6, 100);
    expect(arb.state).toBe("ONE_FINGER_PENDING");
    expect(down.commands).toEqual([{ kind: "single", action: "down", normX: 0.45, normY: 0.6 }]);

    const up = arb.onPointerUp(0.451, 0.601, false, 150);
    expect(up.suppressedTap).toBe(false);
    expect(up.commands).toEqual([{ kind: "single", action: "up", normX: 0.45, normY: 0.6 }]);
    expect(up.fadeDots?.[0]?.phase).toBe("release");
    expect(arb.state).toBe("IDLE");

    const d2 = arb.onPointerDown(0.5, 0.5, 500);
    expect(d2.commands[0]?.action).toBe("down");
    const m2 = arb.onPointerMove(0.5, 0.62, 530);
    expect(arb.state).toBe("ONE_FINGER_DRAG");
    expect(m2.commands).toEqual([{ kind: "single", action: "move", normX: 0.5, normY: 0.62 }]);
    const u2 = arb.onPointerUp(0.5, 0.62, false, 580);
    expect(u2.commands).toEqual([{ kind: "single", action: "up", normX: 0.5, normY: 0.62 }]);
  });

  it("prevents short two-finger scroll/swipe and post-gesture tap-to-click from ever generating an Android tap", () => {
    const arb = new TrackpadGestureArbitrator();
    // Sub-threshold noise (< 3.5px) must not emit UHID down at all
    const noise = arb.onWheelScroll(0, 1.5, 0.5, 0.5, 220, 480, 1000);
    expect(noise.commands).toEqual([]);
    expect(noise.dots?.length).toBe(2);

    // Small 4px vertical scroll commits, then ends -> must escape touchSlop before UP!
    const s1 = arb.onWheelScroll(0, 4.0, 0.5, 0.5, 220, 480, 1016);
    expect(arb.state).toBe("TWO_FINGER_SCROLL");
    expect(s1.commands[0]).toEqual({ kind: "single", action: "down", normX: 0.5, normY: 0.5 });
    expect(s1.dots?.length).toBe(2);

    const end = arb.onWheelEnd(1110);
    expect(arb.state).toBe("GESTURE_END");
    expect(end.fadeDots?.every((d) => d.phase === "gesture_release")).toBe(true);
    const upCmd = end.commands.find((c) => c.action === "up");
    expect(upCmd).toBeDefined();
    expect(Math.hypot((upCmd!.normX ?? 0.5) - 0.5, (upCmd!.normY ?? 0.5) - 0.5)).toBeGreaterThanOrEqual(
      MIN_ANDROID_TOUCH_SLOP_ESCAPE_NORM - 0.001,
    );

    // Accidental tap-to-click pointerdown/pointerup within 280ms cooldown MUST be suppressed
    const postTapDown = arb.onPointerDown(0.5, 0.5, 1200);
    expect(postTapDown.suppressedTap).toBe(true);
    expect(postTapDown.commands).toEqual([]);
    const postTapUp = arb.onPointerUp(0.5, 0.5, false, 1215);
    expect(postTapUp.commands).toEqual([]);

    // Once cooldown expires (> 280ms), intentional single-finger tap works again
    const realDown = arb.onPointerDown(0.5, 0.5, 1450);
    expect(realDown.suppressedTap).toBe(false);
    expect(realDown.commands).toEqual([{ kind: "single", action: "down", normX: 0.5, normY: 0.5 }]);
    expect(arb.onPointerUp(0.5, 0.5, false, 1500).commands[0]?.action).toBe("up");

    // Pre-commit noise followed by onWheelEnd clears buffered state cleanly so later taps work after cooldown
    const arbNoise = new TrackpadGestureArbitrator();
    arbNoise.onWheelScroll(0, 1.2, 0.5, 0.5, 220, 480, 100);
    const noiseEnd = arbNoise.onWheelEnd(200);
    expect(noiseEnd.commands).toEqual([]);
    expect(arbNoise.onPointerDown(0.5, 0.5, 300).commands).toEqual([]);
    expect(arbNoise.onPointerDown(0.5, 0.5, 600).commands[0]?.action).toBe("down");
  });

  it("never emits an unmoved re-anchor touch-down at scroll margin and blocks long momentum coast", () => {
    const arb = new TrackpadGestureArbitrator();
    // Scroll down near top margin: tick 1 moves 0.24 -> ~0.084, tick 2 hits 0.04 edge and triggers re-anchor lift
    arb.onWheelScroll(0, 60, 0.5, 0.24, 220, 480, 2000);
    const edge = arb.onWheelScroll(0, 80, 0.5, 0.5, 220, 480, 2016);
    const actions = edge.commands.map((c) => c.action);
    expect(actions[actions.length - 1]).toBe("up");
    expect(actions.filter((a) => a === "down").length).toBe(0);

    // Lifting fingers immediately after margin lift sends zero additional DOWN/UP
    const end = arb.onWheelEnd(2110);
    expect(end.commands).toEqual([]);

    // Continuous decaying momentum ticks lasting > 400ms stay blocked without ghost taps
    for (let t = 2130, dy = 14; t <= 2650; t += 40, dy = Math.max(1, dy * 0.8)) {
      const m = arb.onWheelScroll(0, dy, 0.5, 0.5, 220, 480, t);
      expect(m.commands).toEqual([]);
    }
  });

  it("suppresses pending pointerdown tap when two-finger swipe or pinch interrupts", () => {
    const arb = new TrackpadGestureArbitrator();
    arb.onPointerDown(0.5, 0.5, 3000);
    expect(arb.state).toBe("ONE_FINGER_PENDING");

    // Two-finger horizontal swipe begins before pointerup -> absorbs contact cleanly into swipe
    const sw = arb.onWheelScroll(-40, 0, 0.5, 0.5, 220, 480, 3012);
    expect(arb.state).toBe("TWO_FINGER_SWIPE");
    expect(sw.dots?.length).toBe(2);

    // Late pointerup from the interrupted click MUST NOT tap
    const lateUp = arb.onPointerUp(0.5, 0.5, false, 3030);
    expect(lateUp.suppressedTap).toBe(true);
    expect(lateUp.commands).toEqual([]);

    const swEnd = arb.onWheelEnd(3130);
    expect(swEnd.commands.some((c) => c.action === "up")).toBe(true);

    // Pinch cleanly transitions and releases both slots with zero post-pinch tap
    const p1 = arb.onPinchUpdate(0.5, 0.5, 0.14, 3500);
    expect(arb.state).toBe("TWO_FINGER_PINCH");
    expect(p1.commands[0]?.kind).toBe("multi");
    expect(p1.dots?.length).toBe(2);
    const pEnd = arb.onPinchEnd(3600);
    expect(pEnd.commands[0]).toMatchObject({ kind: "multi", active1: false, active2: false });
    expect(arb.onPointerDown(0.5, 0.5, 3680).commands).toEqual([]);
  });

  it("splits and reassembles large WebRTC DataChannel payloads cleanly below SCTP limits", () => {
    const small = JSON.stringify({ type: "calls.status_req", payload: {} });
    expect(splitDataChannelFrames(small)).toEqual([small]);

    const large = JSON.stringify({
      type: "files.transfer_chunk",
      payload: { dataB64: "B".repeat(95_000) },
    });
    const frames = splitDataChannelFrames(large, 56 * 1024, 40_000);
    expect(frames.length).toBeGreaterThan(2);
    for (const f of frames) {
      expect(new TextEncoder().encode(f).byteLength).toBeLessThanOrEqual(56 * 1024);
    }

    const buckets = new Map<string, { total: number; createdAt: number; parts: Map<number, string> }>();
    let assembled: string | null = null;
    for (const f of frames.slice().reverse()) {
      assembled = assembleDataChannelFrame(f, buckets);
    }
    expect(assembled).toBe(large);
    expect(buckets.size).toBe(0);
  });

  it("keeps Remote Cloud and connection cards stacked cleanly without device-name overlap", () => {
    const homeTsx = readFileSync(resolve(__dirname, "../src/pages/HomePage.tsx"), "utf8");
    const appCss = readFileSync(resolve(__dirname, "../src/styles/app.css"), "utf8");
    const infoPlist = readFileSync(resolve(__dirname, "../src-tauri/Info.plist"), "utf8");

    expect(homeTsx).toContain("connection-grid");
    expect(homeTsx).toContain("connection-card");
    expect(homeTsx).toContain("connection-device-box");
    expect(homeTsx).toContain("connection-device-name");
    expect(homeTsx).toContain("Connect Remote");

    expect(appCss).toContain(".connection-grid");
    expect(appCss).toContain(".connection-card");
    expect(appCss).toContain("overflow-wrap: anywhere");
    expect(appCss).toContain("@media (max-width: 1060px)");

    expect(infoPlist).toContain("NSBluetoothAlwaysUsageDescription");
  });

  it("accumulates 558 contacts across out-of-order and duplicate batches without dropping records", () => {
    const allContacts = Array.from({ length: 558 }, (_, i) => ({
      id: `cid-${i + 1}`,
      displayName: i === 550 ? "No Phone Contact" : `Contact ${i + 1}`,
      phoneNumbers: i === 550 ? [] : [{ number: `+91980000${String(i).padStart(4, "0")}`, typeLabel: "Mobile" }],
      emails: i % 3 === 0 ? [`user${i}@example.com`] : [],
      sourceLabel: i < 411 ? "Google (survevinit5006@gmail.com)" : "airtel +918828179604",
      starred: i < 5,
    }));

    const batches = Array.from({ length: 7 }, (_, batchIndex) => ({
      syncId: "sync-558",
      batchIndex,
      totalBatches: 7,
      totalContacts: 558,
      totalRawContacts: 1014,
      isComplete: batchIndex === 6,
      contacts: allContacts.slice(batchIndex * 80, (batchIndex + 1) * 80),
      ...(batchIndex === 0
        ? {
            accounts: [
              { sourceLabel: "Google (survevinit5006@gmail.com)", accountType: "com.google", accountName: "survevinit5006@gmail.com", count: 411 },
              { sourceLabel: "airtel +918828179604", accountType: "com.sim", accountName: "airtel +918828179604", count: 147 },
            ],
          }
        : {}),
    }));

    // Deliver batch 1 before batch 0, plus duplicate batch 1, then batches 2..6
    const deliveryOrder = [batches[1]!, batches[0]!, batches[1]!, batches[2]!, batches[3]!, batches[4]!, batches[5]!, batches[6]!];
    let acc: ContactSyncAccumulator | null = null;
    let latestContacts: unknown[] | null = null;
    let latestState = "idle";

    for (const payload of deliveryOrder) {
      const res = mergeContactBatch(acc, payload);
      acc = res.accumulator;
      latestContacts = res.contacts;
      latestState = res.status.state;
    }

    expect(latestState).toBe("complete");
    expect(latestContacts).toHaveLength(558);
    expect(acc?.batchesSeen.size).toBe(7);

    // Permission denied surfaces error state clearly
    const errRes = mergeContactBatch(acc, {
      syncId: "sync-err",
      permissionDenied: true,
      error: "READ_CONTACTS permission is not granted on Android.",
    });
    expect(errRes.status.state).toBe("error");
    expect(errRes.status.error).toContain("READ_CONTACTS");
  });
});
