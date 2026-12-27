import { useEffect, useState } from "react";
import QRCode from "qrcode";
import {
  BatteryCharging,
  Check,
  Copy,
  Globe,
  HardDrive,
  Laptop,
  QrCode,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  Usb,
  Wifi,
  X,
} from "lucide-react";
import type {
  AuditLogEntry,
  DeviceIdentity,
  DeviceTelemetry,
  PairedDeviceRecord,
  RemoteIceDiagnostics,
  TransportMode,
} from "@bridgeos/shared-types";
import type {
  AdbDeviceInfo,
  DiscoveredLanDevice,
  PairingQrOffer,
  SessionAuthState,
} from "../services/bridgeClient";

interface HomePageProps {
  identity: DeviceIdentity | null;
  telemetry: DeviceTelemetry | null;
  transportMode: TransportMode;
  authState: SessionAuthState;
  authFailureCode?: string;
  activePeerId?: string;
  transportEndpoint?: string;
  transportError?: string;
  adbDevices: AdbDeviceInfo[];
  lanDevices: DiscoveredLanDevice[];
  pairedDevices: PairedDeviceRecord[];
  remotePeerOnline: Record<string, boolean>;
  remoteIceDiag: RemoteIceDiagnostics | null;
  auditLogs: AuditLogEntry[];
  pairingOffer: PairingQrOffer | null;
  signalingUrl: string;
  onRefreshDiscovery: () => void;
  onGenerateQr: () => void;
  onSendUsbPairOffer: () => void;
  onConnectUsb: (serial: string) => void;
  onConnectLan: (host: string, port: number) => void;
  onConnectRemote: (deviceId: string) => void;
  onDisconnect: () => void;
}

export function HomePage({
  identity,
  telemetry,
  transportMode,
  authState,
  authFailureCode,
  activePeerId,
  transportEndpoint,
  transportError,
  adbDevices,
  lanDevices,
  pairedDevices,
  remotePeerOnline,
  remoteIceDiag,
  auditLogs,
  pairingOffer,
  signalingUrl,
  onRefreshDiscovery,
  onGenerateQr,
  onSendUsbPairOffer,
  onConnectUsb,
  onConnectLan,
  onConnectRemote,
  onDisconnect,
}: HomePageProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [qrCopied, setQrCopied] = useState<boolean>(false);
  const [qrSheetOpen, setQrSheetOpen] = useState<boolean>(false);
  const [manualHost, setManualHost] = useState<string>("");
  const [manualPort, setManualPort] = useState<string>("28183");

  useEffect(() => {
    if (!pairingOffer) {
      setQrDataUrl("");
      setQrCopied(false);
      return;
    }
    QRCode.toDataURL(JSON.stringify(pairingOffer), {
      width: 512,
      margin: 3,
      errorCorrectionLevel: "M",
    })
      .then((url) => {
        setQrDataUrl(url);
        setQrSheetOpen(true);
      })
      .catch(() => setQrDataUrl(""));
  }, [pairingOffer]);

  const storagePct =
    telemetry && telemetry.storageTotalBytes > 0
      ? Math.round((telemetry.storageUsedBytes / telemetry.storageTotalBytes) * 100)
      : 0;

  const activePeer =
    pairedDevices.find((d) => !d.revoked && d.deviceId === activePeerId) ??
    pairedDevices.find((d) => !d.revoked);
  const isAuthenticated = transportMode !== "disconnected" && authState === "authenticated";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {/* Continuity Device Hero + Pairing Split */}
      <div className="grid-2" style={{ alignItems: "stretch" }}>
        <div
          className="card"
          style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 14 }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 12,
                  background: isAuthenticated
                    ? "linear-gradient(145deg, rgba(0, 122, 255, 0.16), rgba(40, 205, 65, 0.14))"
                    : "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <Smartphone size={22} color={isAuthenticated ? "var(--apple-blue)" : "var(--text-muted)"} />
              </div>
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontWeight: 600, fontSize: 16, letterSpacing: "-0.02em" }}>
                    {activePeer?.deviceName ?? "No Paired Phone Connected"}
                  </span>
                  {isAuthenticated && (
                    <span className="pill ok" style={{ fontSize: 10, padding: "1px 7px" }}>
                      Continuity Ready
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 2 }}>
                  {transportMode === "disconnected"
                    ? "Ready to connect over USB, Local Wi-Fi, or Remote Cloudflare WebRTC"
                    : isAuthenticated
                      ? `Authenticated via ${transportMode.toUpperCase()}${transportEndpoint ? ` · ${transportEndpoint}` : ""}`
                      : authState === "authenticating"
                        ? `Transport open (${transportMode.toUpperCase()}) · Verifying identity…`
                        : `Transport open (${transportMode.toUpperCase()}) · Not authenticated${authFailureCode ? ` (${authFailureCode})` : ""}`}
                </div>
              </div>
            </div>
            {transportMode !== "disconnected" && (
              <button type="button" className="btn" onClick={onDisconnect}>
                Disconnect
              </button>
            )}
          </div>

          {transportError && (
            <div
              style={{
                padding: "9px 12px",
                borderRadius: 10,
                background: "var(--apple-red-tint)",
                border: "1px solid rgba(255, 59, 48, 0.28)",
                color: "var(--apple-red)",
                fontSize: 12,
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 10,
              }}
            >
              <span>{transportError}</span>
              {transportMode !== "disconnected" && authFailureCode === "DEVICE_NOT_REGISTERED" && (
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ flexShrink: 0 }}
                  onClick={onSendUsbPairOffer}
                >
                  Pair via USB
                </button>
              )}
            </div>
          )}

          {telemetry ? (
            <div className="grid-3">
              <div
                style={{
                  padding: "11px 12px",
                  borderRadius: 10,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    fontSize: 11,
                    fontWeight: 600,
                    color: "var(--text-secondary)",
                  }}
                >
                  <BatteryCharging size={13} color="var(--apple-green)" /> Battery
                </div>
                <div className="tabular" style={{ fontSize: 21, fontWeight: 700, marginTop: 4, letterSpacing: "-0.02em" }}>
                  {telemetry.batteryPercent}%{telemetry.isCharging ? " ⚡" : ""}
                </div>
                <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                  {telemetry.isCharging ? "Charging" : "On battery"}
                </div>
              </div>

              <div
                style={{
                  padding: "11px 12px",
                  borderRadius: 10,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    fontSize: 11,
                    fontWeight: 600,
                    color: "var(--text-secondary)",
                  }}
                >
                  <HardDrive size={13} color="var(--apple-blue)" /> Storage
                </div>
                <div className="tabular" style={{ fontSize: 21, fontWeight: 700, marginTop: 4, letterSpacing: "-0.02em" }}>
                  {storagePct}% used
                </div>
                <div
                  style={{
                    height: 4,
                    borderRadius: 99,
                    background: "var(--apple-fill)",
                    marginTop: 5,
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      width: `${Math.min(100, storagePct)}%`,
                      height: "100%",
                      borderRadius: 99,
                      background: storagePct > 88 ? "var(--apple-orange)" : "var(--apple-blue)",
                    }}
                  />
                </div>
                <div className="tabular" style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 3 }}>
                  {(telemetry.storageFreeBytes / 1024 ** 3).toFixed(1)} GB free
                </div>
              </div>

              <div
                style={{
                  padding: "11px 12px",
                  borderRadius: 10,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    fontSize: 11,
                    fontWeight: 600,
                    color: "var(--text-secondary)",
                  }}
                >
                  <Wifi size={13} color="var(--apple-teal)" /> Network
                </div>
                <div
                  style={{
                    fontSize: 15,
                    fontWeight: 700,
                    marginTop: 6,
                    letterSpacing: "-0.015em",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}
                  title={telemetry.wifiSsid || telemetry.networkType.toUpperCase()}
                >
                  {telemetry.wifiSsid || telemetry.networkType.toUpperCase()}
                </div>
                <div className="tabular" style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
                  {telemetry.rttMs !== undefined ? `${telemetry.rttMs} ms RTT` : telemetry.ipAddress ?? "—"}
                </div>
              </div>
            </div>
          ) : (
            <div
              style={{
                padding: "18px 14px",
                borderRadius: 10,
                background: "var(--bg-elevated)",
                textAlign: "center",
                fontSize: 12,
                color: "var(--text-muted)",
              }}
            >
              Live battery, storage, and network status will appear once your Android device authenticates.
            </div>
          )}
        </div>

        {/* Pair New Device Card */}
        <div
          className="card"
          style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 12 }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <div
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 9,
                  background: "var(--apple-blue-tint)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <QrCode size={18} color="var(--apple-blue)" />
              </div>
              <div>
                <div style={{ fontWeight: 600, fontSize: 14 }}>Pair New Android Device</div>
                <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  ECDSA P-256 · End-to-end device trust
                </div>
              </div>
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              {qrDataUrl && pairingOffer && !qrSheetOpen && (
                <button type="button" className="btn" onClick={() => setQrSheetOpen(true)}>
                  Show QR
                </button>
              )}
              <button type="button" className="btn btn-primary" onClick={onGenerateQr}>
                Generate QR Offer
              </button>
            </div>
          </div>

          <div
            className="apple-group"
            style={{ background: "var(--bg-elevated)" }}
          >
            <div className="apple-row" style={{ minHeight: 38, padding: "7px 12px" }}>
              <span style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, color: "var(--text-secondary)" }}>
                <Laptop size={14} color="var(--apple-blue)" />
                Mac Identity
              </span>
              <span style={{ fontSize: 12, fontWeight: 600 }}>{identity?.deviceName ?? "Loading…"}</span>
            </div>
            <div className="apple-row" style={{ minHeight: 38, padding: "7px 12px" }}>
              <span style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, color: "var(--text-secondary)" }}>
                <ShieldCheck size={14} color="var(--apple-green)" />
                Key Fingerprint
              </span>
              <span className="mono" style={{ fontSize: 11, color: "var(--text-primary)" }}>
                {identity?.fingerprint ? `${identity.fingerprint.slice(0, 23)}…` : "—"}
              </span>
            </div>
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, color: "var(--text-muted)" }}>
            <span>
              {pairingOffer
                ? `Active offer expires at ${new Date(pairingOffer.expiresAt).toLocaleTimeString()}`
                : "Generate a single-use cryptographic QR offer to authorize your phone."}
            </span>
            {transportMode !== "disconnected" && pairingOffer && (
              <button type="button" className="btn" onClick={onSendUsbPairOffer}>
                <Send size={12} /> Send to Phone
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Discovery & Connection Transports */}
      <div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
          <div className="apple-section-title" style={{ marginBottom: 0 }}>
            Connection Transports
          </div>
          <button type="button" className="btn" onClick={onRefreshDiscovery}>
            <RefreshCw size={12} /> Refresh
          </button>
        </div>

        <div className="grid-3">
          {/* USB */}
          <div className="card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600, fontSize: 13 }}>
              <span
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 6,
                  background: "var(--apple-blue)",
                  color: "#fff",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Usb size={13} />
              </span>
              USB Cable (ADB)
            </div>
            {adbDevices.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.45 }}>
                No USB Android devices detected. Connect a USB cable with USB Debugging enabled.
              </div>
            ) : (
              <div className="apple-group" style={{ background: "var(--bg-elevated)" }}>
                {adbDevices.map((d) => (
                  <div key={d.serial} className="apple-row" style={{ padding: "8px 10px" }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: 12 }}>{d.model ?? d.serial}</div>
                      <div className="mono" style={{ fontSize: 10.5, color: "var(--text-muted)" }}>
                        {d.serial.slice(0, 18)} · {d.state}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={d.state !== "device"}
                      onClick={() => onConnectUsb(d.serial)}
                    >
                      Connect USB
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Local Wi-Fi */}
          <div className="card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600, fontSize: 13 }}>
              <span
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 6,
                  background: "var(--apple-green)",
                  color: "#fff",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Wifi size={13} />
              </span>
              Local Wi-Fi (LAN)
            </div>
            {lanDevices.length > 0 && (
              <div className="apple-group" style={{ background: "var(--bg-elevated)" }}>
                {lanDevices.map((d) => (
                  <div key={d.deviceId} className="apple-row" style={{ padding: "8px 10px" }}>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 12 }}>{d.deviceName}</div>
                      <div className="mono" style={{ fontSize: 10.5, color: "var(--text-muted)" }}>
                        {d.host}:{d.port}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => onConnectLan(d.host, d.port)}
                    >
                      Connect LAN
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div style={{ display: "flex", gap: 6, marginTop: "auto" }}>
              <input
                className="input"
                placeholder="Phone IP (e.g. 192.168.0.101)"
                value={manualHost}
                onChange={(e) => setManualHost(e.target.value)}
              />
              <input
                className="input tabular"
                style={{ width: 68 }}
                value={manualPort}
                onChange={(e) => setManualPort(e.target.value)}
              />
              <button
                type="button"
                className="btn"
                disabled={!manualHost.trim()}
                onClick={() => onConnectLan(manualHost.trim(), Number(manualPort) || 28183)}
              >
                Join
              </button>
            </div>
          </div>

          {/* Remote Cloudflare WebRTC */}
          <div className="card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600, fontSize: 13 }}>
              <span
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 6,
                  background: "var(--apple-indigo)",
                  color: "#fff",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Globe size={13} />
              </span>
              Remote WebRTC
            </div>
            {!signalingUrl ? (
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                Configure your Cloudflare Worker URL in <strong>Settings</strong> for cross-network access.
              </div>
            ) : pairedDevices.filter((p) => !p.revoked).length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                Pair a device locally first to authorize cross-network WebRTC sessions.
              </div>
            ) : (
              <div className="apple-group" style={{ background: "var(--bg-elevated)" }}>
                {pairedDevices
                  .filter((p) => !p.revoked)
                  .map((p) => {
                    const online = Boolean(remotePeerOnline[p.deviceId]);
                    return (
                      <div key={p.deviceId} className="apple-row" style={{ padding: "8px 10px" }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 600, fontSize: 12, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <span>{p.deviceName}</span>
                            <span className={`pill ${online ? "ok" : ""}`} style={{ fontSize: 10, padding: "1px 6px" }}>
                              {online ? "Online on Cloudflare" : "Waiting on Phone"}
                            </span>
                          </div>
                          <div className="mono" style={{ fontSize: 10.5, color: "var(--text-muted)" }}>
                            {p.fingerprint.slice(0, 17)}…
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => onConnectRemote(p.deviceId)}
                        >
                          Connect Remote
                        </button>
                      </div>
                    );
                  })}
              </div>
            )}
            {remoteIceDiag && (
              <div className="mono" style={{ fontSize: 10.5, color: "var(--text-muted)", marginTop: "auto" }}>
                ICE: {remoteIceDiag.iceConnectionState} · DC: {remoteIceDiag.dataChannelState}
                {remoteIceDiag.candidateType
                  ? ` · ${remoteIceDiag.candidateType} (${remoteIceDiag.transportProtocol ?? "udp"})`
                  : ""}
                {` · ${remoteIceDiag.turnConfigured ? "TURN active" : "Free STUN"}`}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Security & Continuity Activity */}
      <div>
        <div className="apple-section-title">Recent Security & Continuity Activity</div>
        <div className="apple-group">
          {auditLogs.length === 0 ? (
            <div className="apple-row" style={{ color: "var(--text-muted)", fontSize: 12 }}>
              No continuity activity recorded yet.
            </div>
          ) : (
            auditLogs.slice(0, 6).map((log) => (
              <div key={log.id} className="apple-row" style={{ minHeight: 38, padding: "7px 14px", fontSize: 12 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                  <span className="pill accent mono" style={{ fontSize: 10, padding: "1px 7px" }}>
                    {log.eventType}
                  </span>
                  <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {log.summary}
                  </span>
                </div>
                <span className="tabular" style={{ fontSize: 11, color: "var(--text-muted)", flexShrink: 0 }}>
                  {new Date(log.timestamp).toLocaleTimeString()}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Native macOS QR Pairing Sheet */}
      {qrSheetOpen && qrDataUrl && pairingOffer && (
        <div className="sheet-backdrop" onClick={() => setQrSheetOpen(false)}>
          <div className="sheet-panel" onClick={(e) => e.stopPropagation()} style={{ width: "min(540px, 92vw)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <div>
                <div style={{ fontWeight: 700, fontSize: 16, letterSpacing: "-0.02em" }}>
                  Pair Android with {identity?.deviceName ?? "Mac"}
                </div>
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  Scan with BridgeOS Android camera to exchange authenticated keys
                </div>
              </div>
              <button type="button" className="btn" onClick={() => setQrSheetOpen(false)} aria-label="Close">
                <X size={14} /> Done
              </button>
            </div>

            <div style={{ display: "flex", gap: 18, alignItems: "center", flexWrap: "wrap" }}>
              <img
                src={qrDataUrl}
                alt="BridgeOS Pairing QR Code"
                style={{
                  width: 224,
                  height: 224,
                  borderRadius: 14,
                  background: "#ffffff",
                  padding: 10,
                  border: "1px solid var(--border-subtle)",
                  flexShrink: 0,
                }}
              />
              <div style={{ flex: 1, minWidth: 210, fontSize: 12.5, lineHeight: 1.55, color: "var(--text-secondary)" }}>
                <div><strong>1.</strong> Open <strong>BridgeOS</strong> on your phone and tap <em>Scan Mac QR</em>.</div>
                <div><strong>2.</strong> Confirm this Mac fingerprint matches:</div>
                <div
                  className="mono"
                  style={{
                    fontSize: 11,
                    marginTop: 6,
                    marginBottom: 8,
                    padding: "6px 8px",
                    borderRadius: 8,
                    background: "var(--bg-elevated)",
                    color: "var(--apple-blue)",
                    wordBreak: "break-all",
                  }}
                >
                  {identity?.fingerprint ?? "—"}
                </div>
                <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  Endpoints: {pairingOffer.lanEndpoints.map((e) => `${e.host}:${e.port}`).join(", ") || "USB only"}
                </div>
                <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 12 }}>
                  Expires {new Date(pairingOffer.expiresAt).toLocaleTimeString()}
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      navigator.clipboard?.writeText(JSON.stringify(pairingOffer)).then(() => setQrCopied(true));
                    }}
                  >
                    {qrCopied ? <Check size={13} /> : <Copy size={13} />}
                    {qrCopied ? "Copied QR JSON ✓" : "Copy QR JSON"}
                  </button>
                  {transportMode !== "disconnected" && (
                    <button type="button" className="btn btn-primary" onClick={onSendUsbPairOffer}>
                      <Send size={13} /> Send to Phone
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
