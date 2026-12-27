import { useState } from "react";
import { Globe, KeyRound, Settings2, ShieldCheck, Smartphone, Trash2 } from "lucide-react";
import type { AuditLogEntry, DeviceIdentity, PairedDeviceRecord } from "@bridgeos/shared-types";
import type { BridgeSettings } from "../services/bridgeClient";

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

  return (
    <div style={{ display: "grid", gridTemplateColumns: "204px 1fr", gap: 18, alignItems: "start" }}>
      {/* System Settings Left Category Rail */}
      <div className="apple-group" style={{ padding: 6 }}>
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
                display: "flex",
                alignItems: "center",
                gap: 9,
                padding: "7px 9px",
                borderRadius: 7,
                border: "none",
                background: active ? "var(--apple-blue)" : "transparent",
                color: active ? "#ffffff" : "var(--text-primary)",
                fontSize: 13,
                fontWeight: active ? 600 : 500,
                cursor: "pointer",
                fontFamily: "inherit",
                textAlign: "left",
              }}
            >
              <span
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 5,
                  background: active ? "rgba(255,255,255,0.22)" : cat.color,
                  color: "#ffffff",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <Icon size={13} />
              </span>
              <span>{cat.label}</span>
            </button>
          );
        })}
      </div>

      {/* Right Inset Grouped Preference Panels */}
      <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        {category === "general" && (
          <>
            <div>
              <div className="apple-section-title">Appearance</div>
              <div className="apple-group">
                <div className="apple-row">
                  <div>
                    <div style={{ fontWeight: 500, fontSize: 13 }}>Theme</div>
                    <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                      Match macOS desktop appearance or lock Light/Dark mode
                    </div>
                  </div>
                  <div className="segmented">
                    {(["system", "light", "dark"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        className={`segmented-btn ${settings.appearance === mode ? "active" : ""}`}
                        onClick={() => onUpdateSettings({ ...settings, appearance: mode })}
                        style={{ textTransform: "capitalize" }}
                      >
                        {mode === "system" ? "Auto" : mode}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div>
              <div className="apple-section-title">Continuity Behavior</div>
              <div className="apple-group">
                <div className="apple-row">
                  <div>
                    <div style={{ fontWeight: 500, fontSize: 13 }}>Automatic Reconnection</div>
                    <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                      Auto-reconnect on network switch or Mac wake
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    className="apple-switch"
                    checked={settings.autoReconnect}
                    onChange={(e) => onUpdateSettings({ ...settings, autoReconnect: e.target.checked })}
                  />
                </div>
                <div className="apple-row">
                  <div>
                    <div style={{ fontWeight: 500, fontSize: 13 }}>Notification Forwarding</div>
                    <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                      Forward Android notifications to macOS Notification Center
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
                </div>
              </div>
            </div>
          </>
        )}

        {category === "network" && (
          <div>
            <div className="apple-section-title">Remote Networking (Cloudflare Workers + Optional TURN)</div>
            <div className="apple-group">
              <div className="apple-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}>
                <div style={{ fontWeight: 500, fontSize: 13 }}>Cloudflare Worker Signaling URL</div>
                <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                  Free-tier Durable Object rendezvous endpoint for signaling only (media never touches Cloudflare storage).
                </div>
                <input
                  className="input"
                  placeholder="https://bridgeos-signaling.<your-subdomain>.workers.dev"
                  value={settings.signalingUrl}
                  onChange={(e) => onUpdateSettings({ ...settings, signalingUrl: e.target.value })}
                />
              </div>

              <div className="apple-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
                <div style={{ fontWeight: 500, fontSize: 13 }}>Optional Self-Hosted TURN Relay</div>
                <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                  Configure a custom coturn/TURN server only when symmetric carrier NAT blocks direct STUN traversal.
                </div>
                <div className="grid-3">
                  <div>
                    <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 4 }}>TURN URLs</div>
                    <input
                      className="input"
                      placeholder="turn:turn.example.org:3478"
                      value={settings.customTurnUrls}
                      onChange={(e) => onUpdateSettings({ ...settings, customTurnUrls: e.target.value })}
                    />
                  </div>
                  <div>
                    <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 4 }}>Username</div>
                    <input
                      className="input"
                      value={settings.customTurnUsername}
                      onChange={(e) =>
                        onUpdateSettings({ ...settings, customTurnUsername: e.target.value })
                      }
                    />
                  </div>
                  <div>
                    <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 4 }}>Credential</div>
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
              </div>
            </div>
          </div>
        )}

        {category === "devices" && (
          <div>
            <div className="apple-section-title">Paired Android Devices ({pairedDevices.length})</div>
            {pairedDevices.length === 0 ? (
              <div className="card empty-state">No Android devices paired yet.</div>
            ) : (
              <div className="apple-group">
                {pairedDevices.map((dev) => (
                  <div key={dev.deviceId} className="apple-row">
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13, display: "flex", alignItems: "center", gap: 6 }}>
                        <span>{dev.deviceName} ({dev.model})</span>
                        {dev.revoked && <span className="pill err">Revoked</span>}
                      </div>
                      <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                        {dev.fingerprint}
                      </div>
                    </div>
                    {!dev.revoked && (
                      <button
                        type="button"
                        className="btn btn-danger"
                        onClick={() => onRevokeDevice(dev.deviceId)}
                      >
                        <Trash2 size={12} /> Revoke Trust
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {category === "security" && (
          <>
            <div>
              <div className="apple-section-title">Mac Cryptographic Identity (macOS Keychain)</div>
              <div className="apple-group">
                <div className="apple-row">
                  <span style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "var(--text-secondary)" }}>
                    <KeyRound size={14} color="var(--apple-blue)" /> Device ID
                  </span>
                  <span className="mono" style={{ fontSize: 11.5 }}>{identity?.deviceId ?? "—"}</span>
                </div>
                <div className="apple-row">
                  <span style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "var(--text-secondary)" }}>
                    <ShieldCheck size={14} color="var(--apple-green)" /> ECDSA P-256 Fingerprint
                  </span>
                  <span className="mono" style={{ fontSize: 11.5 }}>{identity?.fingerprint ?? "—"}</span>
                </div>
              </div>
            </div>

            <div>
              <div className="apple-section-title">Security Audit Log ({auditLogs.length})</div>
              <div className="apple-group" style={{ maxHeight: 300, overflowY: "auto" }}>
                {auditLogs.length === 0 ? (
                  <div className="apple-row" style={{ color: "var(--text-muted)", fontSize: 12 }}>
                    No audit events recorded yet.
                  </div>
                ) : (
                  auditLogs.map((l) => (
                    <div key={l.id} className="apple-row" style={{ padding: "8px 14px", fontSize: 12 }}>
                      <div>
                        <span className="mono" style={{ color: "var(--apple-blue)", fontWeight: 600 }}>
                          {l.eventType}
                        </span>{" "}
                        <span style={{ color: "var(--text-muted)" }}>({l.outcome})</span> — {l.summary}
                      </div>
                      <span className="tabular" style={{ fontSize: 11, color: "var(--text-muted)", flexShrink: 0 }}>
                        {new Date(l.timestamp).toLocaleTimeString()}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
