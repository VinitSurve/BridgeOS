import { useEffect, useState } from "react";
import QRCode from "qrcode";
import {
  BatteryCharging,
  HardDrive,
  Laptop,
  QrCode,
  RefreshCw,
  Smartphone,
  Usb,
  Wifi,
  Globe,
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
      .then(setQrDataUrl)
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
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="grid-2">
        <div className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <Smartphone size={20} color="var(--accent)" />
              <div>
                <div style={{ fontWeight: 600, fontSize: 15 }}>
                  {activePeer?.deviceName ?? "No Paired Phone Connected"}
                </div>
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  {transportMode === "disconnected"
                    ? "Connect via USB, Local Wi-Fi, or Remote Cloudflare WebRTC"
                    : isAuthenticated
                      ? `Authenticated via ${transportMode.toUpperCase()} ${transportEndpoint ? `(${transportEndpoint})` : ""}`
                      : authState === "authenticating"
                        ? `Transport open (${transportMode.toUpperCase()}) · Verifying cryptographic identity...`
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
                marginTop: 12,
                padding: "8px 10px",
                borderRadius: 8,
                background: "rgba(239,68,68,0.12)",
                color: "var(--red)",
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
            <div className="grid-3" style={{ marginTop: 16 }}>
              <div className="card" style={{ padding: 12, background: "var(--bg-elevated)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-muted)" }}>
                  <BatteryCharging size={14} /> Battery
                </div>
                <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>
                  {telemetry.batteryPercent}% {telemetry.isCharging ? "⚡" : ""}
                </div>
              </div>
              <div className="card" style={{ padding: 12, background: "var(--bg-elevated)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-muted)" }}>
                  <HardDrive size={14} /> Storage
                </div>
                <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{storagePct}% used</div>
                <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  {(telemetry.storageFreeBytes / (1024 ** 3)).toFixed(1)} GB free
                </div>
              </div>
              <div className="card" style={{ padding: 12, background: "var(--bg-elevated)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-muted)" }}>
                  <Wifi size={14} /> Network
                </div>
                <div style={{ fontSize: 15, fontWeight: 700, marginTop: 4 }}>
                  {telemetry.wifiSsid || telemetry.networkType.toUpperCase()}
                </div>
                <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  {telemetry.rttMs !== undefined ? `${telemetry.rttMs} ms RTT` : telemetry.ipAddress ?? "—"}
                </div>
              </div>
            </div>
          ) : (
            <div className="empty-state" style={{ padding: "24px 12px" }}>
              Live phone telemetry appears here once authenticated over USB, LAN, or WebRTC.
            </div>
          )}
        </div>

        <div className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <QrCode size={18} color="var(--accent)" />
              <span style={{ fontWeight: 600, fontSize: 15 }}>Pair New Android Device</span>
            </div>
            <button type="button" className="btn btn-primary" onClick={onGenerateQr}>
              Generate QR Offer
            </button>
          </div>
          {qrDataUrl && pairingOffer ? (
            <div style={{ display: "flex", gap: 16, alignItems: "center", marginTop: 14 }}>
              <img
                src={qrDataUrl}
                alt="BridgeOS Pairing QR Code"
                style={{
                  width: 256,
                  height: 256,
                  borderRadius: 10,
                  background: "#fff",
                  padding: 8,
                  flexShrink: 0,
                }}
              />
              <div style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.55 }}>
                <div><strong>1.</strong> Open BridgeOS on Android → <em>Scan Mac QR</em>.</div>
                <div><strong>2.</strong> Scan this signed ECDSA P-256 QR offer.</div>
                <div><strong>3.</strong> Verify key fingerprint:</div>
                <div className="mono" style={{ fontSize: 11, marginTop: 4, color: "var(--accent)" }}>
                  {identity?.fingerprint ?? "—"}
                </div>
                <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
                  Endpoints: {pairingOffer.lanEndpoints.map((e) => `${e.host}:${e.port}`).join(", ") || "USB only"}
                </div>
                <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                  Expires {new Date(pairingOffer.expiresAt).toLocaleTimeString()}
                </div>
                <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      navigator.clipboard?.writeText(JSON.stringify(pairingOffer)).then(() => setQrCopied(true));
                    }}
                  >
                    {qrCopied ? "Copied QR JSON ✓" : "Copy QR JSON"}
                  </button>
                  {transportMode !== "disconnected" && (
                    <button type="button" className="btn btn-primary" onClick={onSendUsbPairOffer}>
                      Send to Phone
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div style={{ marginTop: 14, fontSize: 13, color: "var(--text-muted)", lineHeight: 1.5 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
                <Laptop size={15} />
                <span>
                  Mac Identity: <strong>{identity?.deviceName ?? "Loading..."}</strong>
                </span>
              </div>
              <div className="mono" style={{ fontSize: 11 }}>
                Fingerprint: {identity?.fingerprint ?? "—"}
              </div>
              <div style={{ marginTop: 8 }}>
                Click <strong>Generate QR Offer</strong> to create a short-lived, cryptographically signed pairing token.
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <span style={{ fontWeight: 600, fontSize: 15 }}>Device Discovery & Connection Transports</span>
          <button type="button" className="btn" onClick={onRefreshDiscovery}>
            <RefreshCw size={14} /> Refresh
          </button>
        </div>

        <div className="grid-3">
          <div className="card" style={{ background: "var(--bg-elevated)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, fontSize: 13 }}>
              <Usb size={15} color="var(--accent)" /> USB Devices (ADB Tunnel)
            </div>
            {adbDevices.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 10 }}>
                No USB Android devices detected. Enable USB Debugging and connect cable.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
                {adbDevices.map((d) => (
                  <div
                    key={d.serial}
                    style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}
                  >
                    <div>
                      <div style={{ fontWeight: 600 }}>{d.model ?? d.serial}</div>
                      <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                        {d.serial} · {d.state}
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

          <div className="card" style={{ background: "var(--bg-elevated)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, fontSize: 13 }}>
              <Wifi size={15} color="var(--accent)" /> Local Wi-Fi (LAN)
            </div>
            {lanDevices.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 10 }}>
                {lanDevices.map((d) => (
                  <div
                    key={d.deviceId}
                    style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}
                  >
                    <div>
                      <div style={{ fontWeight: 600 }}>{d.deviceName}</div>
                      <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)" }}>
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
            <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
              <input
                className="input"
                placeholder="Phone IP (e.g. 192.168.0.100)"
                value={manualHost}
                onChange={(e) => setManualHost(e.target.value)}
              />
              <input
                className="input"
                style={{ width: 76 }}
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

          <div className="card" style={{ background: "var(--bg-elevated)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, fontSize: 13 }}>
              <Globe size={15} color="var(--accent)" /> Remote (Cloudflare + WebRTC)
            </div>
            {!signalingUrl ? (
              <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 10 }}>
                Configure your Cloudflare Worker signaling URL in <strong>Settings</strong> for cross-network access.
              </div>
            ) : pairedDevices.filter((p) => !p.revoked).length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 10 }}>
                Pair a device locally first to authorize remote WebRTC sessions.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
                {pairedDevices
                  .filter((p) => !p.revoked)
                  .map((p) => {
                    const online = Boolean(remotePeerOnline[p.deviceId]);
                    return (
                      <div
                        key={p.deviceId}
                        style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, gap: 8 }}
                      >
                        <div>
                          <div style={{ fontWeight: 600, display: "flex", alignItems: "center", gap: 6 }}>
                            {p.deviceName}
                            <span className={`pill ${online ? "ok" : ""}`} style={{ fontSize: 10, padding: "1px 6px" }}>
                              {online ? "Online on Cloudflare" : "Waiting on Phone"}
                            </span>
                          </div>
                          <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                            {p.fingerprint.slice(0, 17)}...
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
                {remoteIceDiag && (
                  <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
                    ICE: {remoteIceDiag.iceConnectionState} · DC: {remoteIceDiag.dataChannelState}
                    {remoteIceDiag.candidateType ? ` · Candidate: ${remoteIceDiag.candidateType} (${remoteIceDiag.transportProtocol ?? "udp"})` : ""}
                    {` · TURN: ${remoteIceDiag.turnConfigured ? "Configured" : "Free STUN only"}`}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="card">
        <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 10 }}>Recent Security & Connection Activity</div>
        {auditLogs.length === 0 ? (
          <div style={{ fontSize: 13, color: "var(--text-muted)" }}>No activity recorded yet.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {auditLogs.slice(0, 6).map((log) => (
              <div
                key={log.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  fontSize: 12,
                  padding: "6px 0",
                  borderBottom: "1px solid var(--border-subtle)",
                }}
              >
                <span>
                  <span className="mono" style={{ color: "var(--accent)", marginRight: 8 }}>
                    [{log.eventType}]
                  </span>
                  {log.summary}
                </span>
                <span style={{ color: "var(--text-muted)" }}>
                  {new Date(log.timestamp).toLocaleTimeString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
