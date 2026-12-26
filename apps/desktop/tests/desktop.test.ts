import { describe, expect, it } from "vitest";
import { DEFAULT_BRIDGE_SETTINGS, sanitizeRemotePath, sha256Hex } from "../src/services/bridgeClient";

describe("@bridgeos/desktop", () => {
  it("uses zero-cost defaults with no pre-billed TURN server", () => {
    expect(DEFAULT_BRIDGE_SETTINGS.customTurnUrls).toBe("");
    expect(DEFAULT_BRIDGE_SETTINGS.clipboardSyncEnabled).toBe(true);
    expect(DEFAULT_BRIDGE_SETTINGS.autoReconnect).toBe(true);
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
