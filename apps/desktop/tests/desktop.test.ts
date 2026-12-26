import { describe, expect, it } from "vitest";
import {
  DEFAULT_BRIDGE_SETTINGS,
  DEFAULT_SIGNALING_URL,
  computeSignalingRoomId,
  sanitizeRemotePath,
  sha256Hex,
} from "../src/services/bridgeClient";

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
});
