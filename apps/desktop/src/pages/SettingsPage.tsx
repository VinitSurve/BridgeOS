import { useState } from "react";
import { ChevronDown, ChevronRight, Globe, KeyRound, Settings2, ShieldCheck, Smartphone, Trash2 } from "lucide-react";
import type { AuditLogEntry, DeviceIdentity, PairedDeviceRecord } from "@bridgeos/shared-types";
import type { BridgeSettings } from "../services/bridgeClient";
import {
  EmptyStateCard,
  GroupedList,
  GroupedRow,
  PageHeader,
  SectionHeading,
  SegmentedControl,
} from "../components/ui/AppleUI";

interface SettingsPageProps {
  identity: DeviceIdentity | null;
  settings: BridgeSettings;
  pairedDevices: PairedDeviceRecord[];
  auditLogs: AuditLogEntry[];
  onUpdateSettings: (next: BridgeSettings) => void;
  onRevokeDevice: (deviceId: string) => void;
}

type SettingsCategory = "general" | "network" | "devices" | "security";

const CATEGORIES: Array<{
  id: SettingsCategory;
  label: string;
  color: string;
  icon: typeof Settings2;
}> = [
  { id: "general", label: "General", color: "var(--apple-gray)", icon: Settings2 },
  { id: "network", label: "Network & Relay", color: "var(--apple-blue)", icon: Globe },
  { id: "devices", label: "Paired Devices", color: "var(--apple-green)", icon: Smartphone },
  { id: "security", label: "Security & Audit", color: "var(--apple-indigo)", icon: ShieldCheck },
];

export function SettingsPage({
  identity,
  settings,
  pairedDevices,
  auditLogs,
  onUpdateSettings,
  onRevokeDevice,
}: SettingsPageProps) {
  const [category, setCategory] = useState<SettingsCategory>("general");
  const [showFullAudit, setShowFullAudit] = useState(false);

  return (
    <>
      <PageHeader title="Settings" subtitle="Appearance, remote relay, trusted devices, and security" />

      <div style={{ display: "grid", gridTemplateColumns: "236px minmax(0, 1fr)", gap: 22, alignItems: "start" }}>
        {/* System Settings Category Rail */}
        <div className="apple-group" style={{ padding: 8 }}>
          {CATEGORIES.map((cat) => {
            const Icon = cat.icon;
            const active = category === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategory(cat.id)}
                style={{
                  width: "100%",
                  minHeight: 42,
                  display: "flex",
                  alignItems: "center",
                  gap: 11,
                  padding: "8px 11px",
                  borderRadius: 9,
                  border: "none",
                  background: active ? "var(--apple-blue)" : "transparent",
                  color: active ? "#ffffff" : "var(--apple-label)",
                  fontSize: 15,
                  fontWeight: active ? 600 : 500,
                  cursor: "pointer",
                  fontFamily: "inherit",
                  textAlign: "left",
                }}
              >
                <span
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 7,
                    background: active ? "rgba(255,255,255,0.24)" : cat.color,
                    color: "#ffffff",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  <Icon size={16} />
                </span>
                <span>{cat.label}</span>
              </button>
            );
          })}
        </div>

        {/* Right Preference Panels */}
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          {category === "general" && (
            <>
              <div>
                <SectionHeading title="Appearance" />
                <GroupedList>
                  <GroupedRow>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 15.5 }}>Theme</div>
                      <div style={{ fontSize: 13.5, color: "var(--apple-label-2)", marginTop: 2 }}>
                        Follow macOS system appearance or choose Light / Dark
                      </div>
                    </div>
                    <SegmentedControl
                      value={settings.appearance}
                      onChange={(appearance) => onUpdateSettings({ ...settings, appearance })}
                      options={[
                        { value: "system", label: "Auto" },
                        { value: "light", label: "Light" },
                        { value: "dark", label: "Dark" },
                      ]}
                    />
                  </GroupedRow>
                </GroupedList>
              </div>

              <div>
                <SectionHeading title="Continuity Behavior" />
                <GroupedList>
                  <GroupedRow>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 15.5 }}>Automatic Reconnection</div>
                      <div style={{ fontSize: 13.5, color: "var(--apple-label-2)", marginTop: 2 }}>
                        Reconnect automatically after network changes or Mac wake
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      className="apple-switch"
                      checked={settings.autoReconnect}
                      onChange={(e) => onUpdateSettings({ ...settings, autoReconnect: e.target.checked })}
                    />
                  </GroupedRow>
                  <GroupedRow>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 15.5 }}>Notification Forwarding</div>
                      <div style={{ fontSize: 13.5, color: "var(--apple-label-2)", marginTop: 2 }}>
                        Show incoming Android alerts in macOS Notification Center
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      className="apple-switch"
                      checked={settings.notificationsEnabled}
                      onChange={(e) =>
                        onUpdateSettings({ ...settings, notificationsEnabled: e.target.checked })
                      }
                    />
                  </GroupedRow>
                </GroupedList>
              </div>
            </>
          )}

          {category === "network" && (
            <div>
              <SectionHeading
                title="Remote Networking & Optional Relay"
                subtitle="Cloudflare handles signaling metadata only; files and media flow peer-to-peer"
              />
              <GroupedList>
                <GroupedRow style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
                  <div style={{ fontWeight: 600, fontSize: 15.5 }}>Cloudflare Worker Signaling URL</div>
                  <div style={{ fontSize: 13.5, color: "var(--apple-label-2)" }}>
                    Free-tier Durable Object endpoint for cross-network WebRTC session setup.
                  </div>
                  <input
                    className="input"
                    placeholder="https://bridgeos-signaling.<your-subdomain>.workers.dev"
                    value={settings.signalingUrl}
                    onChange={(e) => onUpdateSettings({ ...settings, signalingUrl: e.target.value })}
                  />
                </GroupedRow>

                <GroupedRow style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
                  <div style={{ fontWeight: 600, fontSize: 15.5 }}>Custom Self-Hosted TURN Relay (Optional)</div>
                  <div style={{ fontSize: 13.5, color: "var(--apple-label-2)" }}>
                    Add your own coturn server only when carrier symmetric NAT blocks direct peer-to-peer connections.
                  </div>
                  <div className="grid-3">
                    <div>
                      <div style={{ fontSize: 13, color: "var(--apple-label-2)", marginBottom: 6 }}>TURN URLs</div>
                      <input
                        className="input"
                        placeholder="turn:turn.example.org:3478"
                        value={settings.customTurnUrls}
                        onChange={(e) => onUpdateSettings({ ...settings, customTurnUrls: e.target.value })}
                      />
                    </div>
                    <div>
                      <div style={{ fontSize: 13, color: "var(--apple-label-2)", marginBottom: 6 }}>Username</div>
                      <input
                        className="input"
                        value={settings.customTurnUsername}
                        onChange={(e) =>
                          onUpdateSettings({ ...settings, customTurnUsername: e.target.value })
                        }
                      />
                    </div>
                    <div>
                      <div style={{ fontSize: 13, color: "var(--apple-label-2)", marginBottom: 6 }}>Credential</div>
                      <input
                        type="password"
                        className="input"
                        value={settings.customTurnCredential}
                        onChange={(e) =>
                          onUpdateSettings({ ...settings, customTurnCredential: e.target.value })
                        }
                      />
                    </div>
                  </div>
                </GroupedRow>
              </GroupedList>
            </div>
          )}

          {category === "devices" && (
            <div>
              <SectionHeading
                title={`Paired Android Devices (${pairedDevices.length})`}
                subtitle="Devices cryptographically authorized to connect to this Mac"
              />
              {pairedDevices.length === 0 ? (
                <EmptyStateCard
                  icon={<Smartphone size={32} />}
                  title="No Paired Devices"
                  description="Generate a pairing QR code on Home to trust your Android device."
                />
              ) : (
                <GroupedList>
                  {pairedDevices.map((dev) => (
                    <GroupedRow key={dev.deviceId}>
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 16, display: "flex", alignItems: "center", gap: 8 }}>
                          <span>{dev.deviceName} ({dev.model})</span>
                          {dev.revoked ? (
                            <span className="pill err">Revoked</span>
                          ) : (
                            <span className="pill ok">Trusted</span>
                          )}
                        </div>
                        <div className="mono" style={{ fontSize: 13, color: "var(--apple-label-2)", marginTop: 4 }}>
                          {dev.fingerprint}
                        </div>
                      </div>
                      {!dev.revoked && (
                        <button
                          type="button"
                          className="btn btn-danger"
                          onClick={() => onRevokeDevice(dev.deviceId)}
                        >
                          <Trash2 size={15} /> Revoke Trust
                        </button>
                      )}
                    </GroupedRow>
                  ))}
                </GroupedList>
              )}
            </div>
          )}

          {category === "security" && (
            <>
              <div>
                <SectionHeading title="Mac Cryptographic Identity (macOS Keychain)" />
                <GroupedList>
                  <GroupedRow>
                    <span style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 15, color: "var(--apple-label-2)" }}>
                      <KeyRound size={17} color="var(--apple-blue)" /> Device ID
                    </span>
                    <span className="mono" style={{ fontSize: 13.5 }}>{identity?.deviceId ?? "—"}</span>
                  </GroupedRow>
                  <GroupedRow>
                    <span style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 15, color: "var(--apple-label-2)" }}>
                      <ShieldCheck size={17} color="var(--apple-green-text)" /> ECDSA P-256 Fingerprint
                    </span>
                    <span className="mono" style={{ fontSize: 13.5 }}>{identity?.fingerprint ?? "—"}</span>
                  </GroupedRow>
                </GroupedList>
              </div>

              <div>
                <SectionHeading
                  title={`Security Audit Summary (${auditLogs.length} events)`}
                  action={
                    auditLogs.length > 5 ? (
                      <button type="button" className="btn" onClick={() => setShowFullAudit((v) => !v)}>
                        {showFullAudit ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                        {showFullAudit ? "Show Recent Only" : "Show All Events"}
                      </button>
                    ) : undefined
                  }
                />
                <GroupedList style={{ maxHeight: 360, overflowY: "auto" }}>
                  {auditLogs.length === 0 ? (
                    <GroupedRow>
                      <span style={{ fontSize: 14.5, color: "var(--apple-label-2)" }}>No security events recorded yet.</span>
                    </GroupedRow>
                  ) : (
                    (showFullAudit ? auditLogs : auditLogs.slice(0, 6)).map((l) => (
                      <GroupedRow key={l.id}>
                        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flexWrap: "wrap" }}>
                          <span className="pill accent mono">{l.eventType}</span>
                          <span style={{ fontSize: 14.5 }}>{l.summary}</span>
                        </div>
                        <span className="tabular" style={{ fontSize: 13, color: "var(--apple-label-2)", flexShrink: 0 }}>
                          {new Date(l.timestamp).toLocaleTimeString()}
                        </span>
                      </GroupedRow>
                    ))
                  )}
                </GroupedList>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
