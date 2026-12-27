import { describe, expect, it } from "vitest";
import {
  DEFAULT_BRIDGE_SETTINGS,
  DEFAULT_SIGNALING_URL,
  computeSignalingRoomId,
  formatTelemetryMetric,
  isAuthenticatedSession,
  sanitizeRemotePath,
  sha256Hex,
} from "../src/services/bridgeClient";
import {
  buildAvccDescription,
  extractAnnexBNalUnits,
  parseH264Packet,
  toAvccSample,
} from "../src/services/h264Decoder";
import { fitAspectBox } from "../src/pages/MirrorPage";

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
});
