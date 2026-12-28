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
import {
  DisclosureSection,
  GroupedList,
  GroupedRow,
  PageHeader,
  SectionHeading,
  SheetModal,
} from "../components/ui/AppleUI";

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

function friendlyTransportName(mode: TransportMode): string {
  switch (mode) {
    case "usb":
      return "Connected over USB";
    case "lan":
      return "Connected on Local Wi-Fi";
    case "webrtc_direct":
      return "Connected via Remote P2P";
    case "webrtc_turn":
      return "Connected via TURN Relay";
    default:
      return "Ready to connect your phone";
  }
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
    <>
      <PageHeader
        title="Home"
        subtitle="Seamless continuity across your Mac and Android device"
        action={
          <div style={{ display: "flex", gap: 10 }}>
            <button type="button" className="btn" onClick={onRefreshDiscovery}>
              <RefreshCw size={15} /> Refresh
            </button>
            <button type="button" className="btn btn-primary" onClick={onGenerateQr}>
              <QrCode size={15} /> Pair New Device
            </button>
          </div>
        }
      />

      {/* Primary Hero Device Card */}
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 16,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <div
              style={{
                width: 58,
                height: 58,
                borderRadius: 15,
                background: isAuthenticated
                  ? "linear-gradient(155deg, rgba(0, 122, 255, 0.18), rgba(40, 205, 65, 0.16))"
                  : "var(--bg-elevated)",
                border: "1px solid var(--apple-sep)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <Smartphone size={28} color={isAuthenticated ? "var(--apple-blue)" : "var(--text-muted)"} />
            </div>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <span style={{ fontWeight: 700, fontSize: 22, letterSpacing: "-0.022em" }}>
                  {activePeer?.deviceName ?? "No Paired Phone"}
                </span>
                {isAuthenticated && <span className="pill ok">Connected</span>}
              </div>
              <div style={{ fontSize: 15, color: "var(--apple-label-2)", marginTop: 3 }}>
                {transportMode === "disconnected"
                  ? "Choose USB, Local Wi-Fi, or Remote Cloud below to connect."
                  : isAuthenticated
                    ? friendlyTransportName(transportMode)
                    : authState === "authenticating"
                      ? "Verifying device identity…"
                      : `Authentication incomplete${authFailureCode ? ` (${authFailureCode})` : ""}`}
              </div>
            </div>
          </div>

          <div style={{ display: "flex", gap: 10 }}>
            {qrDataUrl && pairingOffer && !qrSheetOpen && (
              <button type="button" className="btn" onClick={() => setQrSheetOpen(true)}>
                <QrCode size={15} /> Show QR Code
              </button>
            )}
            {transportMode !== "disconnected" && (
              <button type="button" className="btn btn-lg" onClick={onDisconnect}>
                Disconnect
              </button>
            )}
          </div>
        </div>

        {transportError && (
          <div
            style={{
              padding: "12px 16px",
              borderRadius: 12,
              background: "var(--apple-red-tint)",
              border: "1px solid rgba(255, 59, 48, 0.25)",
              color: "var(--apple-red)",
              fontSize: 14.5,
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <span>{transportError}</span>
            {transportMode !== "disconnected" && authFailureCode === "DEVICE_NOT_REGISTERED" && (
              <button type="button" className="btn btn-primary" onClick={onSendUsbPairOffer}>
                Pair via USB
              </button>
            )}
          </div>
        )}

        {telemetry ? (
          <div className="grid-3">
            <div
              style={{
                padding: "16px 18px",
                borderRadius: 12,
                background: "var(--bg-elevated)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 14, fontWeight: 600, color: "var(--apple-label-2)" }}>
                <BatteryCharging size={17} color="var(--apple-green)" /> Battery
              </div>
              <div className="tabular" style={{ fontSize: 28, fontWeight: 700, marginTop: 6, letterSpacing: "-0.025em" }}>
                {telemetry.batteryPercent}%{telemetry.isCharging ? " ⚡" : ""}
              </div>
              <div style={{ fontSize: 13.5, color: "var(--apple-label-2)", marginTop: 3 }}>
                {telemetry.isCharging ? "Charging" : "On battery"}
              </div>
            </div>

            <div
              style={{
                padding: "16px 18px",
                borderRadius: 12,
                background: "var(--bg-elevated)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 14, fontWeight: 600, color: "var(--apple-label-2)" }}>
                <HardDrive size={17} color="var(--apple-blue)" /> Storage
              </div>
              <div className="tabular" style={{ fontSize: 28, fontWeight: 700, marginTop: 6, letterSpacing: "-0.025em" }}>
                {storagePct}% used
              </div>
              <div style={{ height: 5, borderRadius: 99, background: "var(--apple-fill)", marginTop: 8, overflow: "hidden" }}>
                <div
                  style={{
                    width: `${Math.min(100, storagePct)}%`,
                    height: "100%",
                    borderRadius: 99,
                    background: storagePct > 88 ? "var(--apple-orange)" : "var(--apple-blue)",
                  }}
                />
              </div>
              <div className="tabular" style={{ fontSize: 13.5, color: "var(--apple-label-2)", marginTop: 6 }}>
                {(telemetry.storageFreeBytes / 1024 ** 3).toFixed(1)} GB available
              </div>
            </div>

            <div
              style={{
                padding: "16px 18px",
                borderRadius: 12,
                background: "var(--bg-elevated)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 14, fontWeight: 600, color: "var(--apple-label-2)" }}>
                <Wifi size={17} color="var(--apple-teal)" /> Network
              </div>
              <div
                style={{
                  fontSize: 21,
                  fontWeight: 700,
                  marginTop: 8,
                  letterSpacing: "-0.018em",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
                title={telemetry.wifiSsid || telemetry.networkType.toUpperCase()}
              >
                {telemetry.wifiSsid || telemetry.networkType.toUpperCase()}
              </div>
              <div className="tabular" style={{ fontSize: 13.5, color: "var(--apple-label-2)", marginTop: 5 }}>
                {telemetry.rttMs !== undefined
                  ? `${telemetry.rttMs} ms latency`
                  : telemetry.ipAddress ?? "Active connection"}
              </div>
            </div>
          </div>
        ) : (
          <div
            style={{
              padding: "22px 18px",
              borderRadius: 12,
              background: "var(--bg-elevated)",
              fontSize: 15,
              color: "var(--apple-label-2)",
            }}
          >
            Battery, storage, and network status will appear once your phone connects.
          </div>
        )}
      </div>

      {/* Calm Grouped Connection Options */}
      <div>
        <SectionHeading
          title="Connection Options"
          subtitle="Connect over cable, local Wi-Fi, or across different networks"
        />
        <div className="connection-grid">
          {/* USB Cable */}
          <div className="card connection-card">
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span className="apple-icon-badge" style={{ background: "var(--apple-blue)" }}>
                <Usb size={18} />
              </span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 16 }}>USB Cable</div>
                <div style={{ fontSize: 13.5, color: "var(--apple-label-2)" }}>Fastest · Direct link</div>
              </div>
            </div>
            {(() => {
              const physicalUsb = adbDevices.filter(
                (d) => !d.serial.includes("_adb-tls-") && !/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(d.serial),
              );
              return physicalUsb.length === 0 ? (
                <div
                  style={{
                    fontSize: 14.5,
                    color: "var(--apple-label-2)",
                    lineHeight: 1.45,
                    padding: "14px 16px",
                    borderRadius: 12,
                    background: "var(--bg-elevated)",
                    marginTop: "auto",
                  }}
                >
                  Plug in your phone with a USB cable to connect automatically.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: "auto" }}>
                  {physicalUsb.map((d) => (
                    <div key={d.serial} className="connection-device-box" style={{ marginTop: 0 }}>
                      <div className="connection-device-meta">
                        <span className="connection-device-name">{d.model ?? "Android Device"}</span>
                        <span className={`pill ${d.state === "device" ? "ok" : "warn"}`}>
                          {d.state === "device" ? "Ready" : d.state}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn btn-primary"
                        style={{ width: "100%" }}
                        disabled={d.state !== "device"}
                        onClick={() => onConnectUsb(d.serial)}
                      >
                        Connect USB
                      </button>
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>

          {/* Local Wi-Fi */}
          <div className="card connection-card">
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span className="apple-icon-badge" style={{ background: "var(--apple-green)" }}>
                <Wifi size={18} />
              </span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 16 }}>Local Wi-Fi</div>
                <div style={{ fontSize: 13.5, color: "var(--apple-label-2)" }}>Same network discovery</div>
              </div>
            </div>
            {lanDevices.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {lanDevices.map((d) => (
                  <div key={d.deviceId} className="connection-device-box" style={{ marginTop: 0 }}>
                    <div className="connection-device-meta">
                      <span className="connection-device-name">{d.deviceName}</span>
                      <span className="pill ok">{d.host}</span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ width: "100%" }}
                      onClick={() => onConnectLan(d.host, d.port)}
                    >
                      Connect LAN
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div
              className="connection-device-box"
              style={{ gap: 10 }}
            >
              <div style={{ fontSize: 13.5, color: "var(--apple-label-2)", fontWeight: 500 }}>
                Join by Phone IP
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="input"
                  placeholder="Phone IP address"
                  value={manualHost}
                  onChange={(e) => setManualHost(e.target.value)}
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
          </div>

          {/* Remote Cloud */}
          <div className="card connection-card">
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span className="apple-icon-badge" style={{ background: "var(--apple-indigo)" }}>
                <Globe size={18} />
              </span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 16 }}>Remote Cloud</div>
                <div style={{ fontSize: 13.5, color: "var(--apple-label-2)" }}>Mobile data & off-network</div>
              </div>
            </div>
            {!signalingUrl ? (
              <div
                style={{
                  fontSize: 14.5,
                  color: "var(--apple-label-2)",
                  padding: "14px 16px",
                  borderRadius: 12,
                  background: "var(--bg-elevated)",
                  marginTop: "auto",
                }}
              >
                Configure remote signaling in Settings to connect off-network.
              </div>
            ) : pairedDevices.filter((p) => !p.revoked).length === 0 ? (
              <div
                style={{
                  fontSize: 14.5,
                  color: "var(--apple-label-2)",
                  padding: "14px 16px",
                  borderRadius: 12,
                  background: "var(--bg-elevated)",
                  marginTop: "auto",
                }}
              >
                Pair your phone once to enable remote access across networks.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: "auto" }}>
                {pairedDevices
                  .filter((p) => !p.revoked)
                  .map((p) => {
                    const online = Boolean(remotePeerOnline[p.deviceId]);
                    return (
                      <div key={p.deviceId} className="connection-device-box" style={{ marginTop: 0 }}>
                        <div className="connection-device-meta">
                          <span className="connection-device-name">{p.deviceName}</span>
                          <span className={`pill ${online ? "ok" : ""}`}>
                            {online ? "Available Remotely" : "Waiting on Phone"}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="btn btn-primary"
                          style={{ width: "100%" }}
                          onClick={() => onConnectRemote(p.deviceId)}
                        >
                          Connect Remote
                        </button>
                      </div>
                    );
                  })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Collapsible Secondary Diagnostics & Security Activity */}
      <DisclosureSection
        title="Connection Diagnostics & Activity"
        subtitle={`${auditLogs.length} security and session events · ${identity?.deviceName ?? "Mac"}`}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <GroupedList style={{ background: "var(--bg-elevated)", boxShadow: "none" }}>
            <GroupedRow>
              <span style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14.5, color: "var(--apple-label-2)" }}>
                <Laptop size={16} color="var(--apple-blue)" /> Mac Identity
              </span>
              <span style={{ fontSize: 14.5, fontWeight: 600 }}>{identity?.deviceName ?? "Loading…"}</span>
            </GroupedRow>
            <GroupedRow>
              <span style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14.5, color: "var(--apple-label-2)" }}>
                <ShieldCheck size={16} color="var(--apple-green)" /> Fingerprint
              </span>
              <span className="mono" style={{ fontSize: 13 }}>{identity?.fingerprint ?? "—"}</span>
            </GroupedRow>
            {transportEndpoint && (
              <GroupedRow>
                <span style={{ fontSize: 14.5, color: "var(--apple-label-2)" }}>Active Endpoint</span>
                <span className="mono" style={{ fontSize: 13 }}>{transportEndpoint}</span>
              </GroupedRow>
            )}
            {remoteIceDiag && (
              <GroupedRow>
                <span style={{ fontSize: 14.5, color: "var(--apple-label-2)" }}>WebRTC ICE Path</span>
                <span className="mono" style={{ fontSize: 13 }}>
                  {remoteIceDiag.iceConnectionState} · DC {remoteIceDiag.dataChannelState}
                  {remoteIceDiag.candidateType ? ` · ${remoteIceDiag.candidateType}` : ""}
                  {remoteIceDiag.turnConfigured ? " · Custom TURN" : " · Free STUN"}
                </span>
              </GroupedRow>
            )}
          </GroupedList>

          <div>
            <div style={{ fontSize: 14.5, fontWeight: 600, marginBottom: 8 }}>Recent Activity</div>
            {auditLogs.length === 0 ? (
              <div style={{ fontSize: 14, color: "var(--apple-label-2)" }}>No continuity activity yet.</div>
            ) : (
              <GroupedList style={{ background: "var(--bg-elevated)", boxShadow: "none" }}>
                {auditLogs.slice(0, 6).map((log) => (
                  <GroupedRow key={log.id}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                      <span className="pill accent mono">{log.eventType}</span>
                      <span style={{ fontSize: 14, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {log.summary}
                      </span>
                    </div>
                    <span className="tabular" style={{ fontSize: 13, color: "var(--apple-label-2)", flexShrink: 0 }}>
                      {new Date(log.timestamp).toLocaleTimeString()}
                    </span>
                  </GroupedRow>
                ))}
              </GroupedList>
            )}
          </div>
        </div>
      </DisclosureSection>

      {/* Native QR Pairing Sheet */}
      <SheetModal
        open={Boolean(qrSheetOpen && qrDataUrl && pairingOffer)}
        onClose={() => setQrSheetOpen(false)}
        title={`Pair Android with ${identity?.deviceName ?? "Mac"}`}
        subtitle="Scan with BridgeOS on your Android phone to establish mutual cryptographic trust"
        width={580}
      >
        {qrDataUrl && pairingOffer && (
          <div style={{ display: "flex", gap: 22, alignItems: "center", flexWrap: "wrap" }}>
            <img
              src={qrDataUrl}
              alt="BridgeOS Pairing QR Code"
              style={{
                width: 236,
                height: 236,
                borderRadius: 16,
                background: "#ffffff",
                padding: 12,
                border: "1px solid var(--apple-sep)",
                flexShrink: 0,
              }}
            />
            <div style={{ flex: 1, minWidth: 230, fontSize: 14.5, lineHeight: 1.55, color: "var(--apple-label-2)" }}>
              <div><strong>1.</strong> Open <strong>BridgeOS</strong> on Android and tap <em>Scan Mac QR</em>.</div>
              <div><strong>2.</strong> Confirm this Mac fingerprint matches:</div>
              <div
                className="mono"
                style={{
                  fontSize: 13,
                  margin: "8px 0 10px",
                  padding: "8px 10px",
                  borderRadius: 9,
                  background: "var(--bg-elevated)",
                  color: "var(--apple-blue)",
                  wordBreak: "break-all",
                }}
              >
                {identity?.fingerprint ?? "—"}
              </div>
              <div style={{ fontSize: 13, marginBottom: 14 }}>
                Expires at {new Date(pairingOffer.expiresAt).toLocaleTimeString()}
              </div>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    navigator.clipboard?.writeText(JSON.stringify(pairingOffer)).then(() => setQrCopied(true));
                  }}
                >
                  {qrCopied ? <Check size={15} /> : <Copy size={15} />}
                  {qrCopied ? "Copied QR JSON ✓" : "Copy QR JSON"}
                </button>
                {transportMode !== "disconnected" && (
                  <button type="button" className="btn btn-primary" onClick={onSendUsbPairOffer}>
                    <Send size={15} /> Send to Phone
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </SheetModal>
    </>
  );
}
