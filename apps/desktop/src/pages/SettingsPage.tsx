import { ShieldCheck, Trash2 } from "lucide-react";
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

export function SettingsPage({
  identity,
  settings,
  pairedDevices,
  auditLogs,
  onUpdateSettings,
  onRevokeDevice,
}: SettingsPageProps) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="card">
        <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 10 }}>
          Appearance & Behavior
        </div>
        <div className="grid-2">
          <div>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 4 }}>Theme</div>
            <select
              className="input"
              value={settings.appearance}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  appearance: e.target.value as BridgeSettings["appearance"],
                })
              }
            >
              <option value="system">Follow macOS System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </div>
          <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", gap: 8 }}>
            <label style={{ fontSize: 13, display: "flex", alignItems: "center", gap: 8 }}>
              <input
                type="checkbox"
                checked={settings.autoReconnect}
                onChange={(e) => onUpdateSettings({ ...settings, autoReconnect: e.target.checked })}
              />
              Auto-reconnect on network switch or Mac wake
            </label>
            <label style={{ fontSize: 13, display: "flex", alignItems: "center", gap: 8 }}>
              <input
                type="checkbox"
                checked={settings.notificationsEnabled}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, notificationsEnabled: e.target.checked })
                }
              />
              Forward Android notifications to macOS Notification Center
            </label>
          </div>
        </div>
      </div>

      <div className="card">
        <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 4 }}>
          Remote Networking (Cloudflare Workers + Optional TURN)
        </div>
        <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 12 }}>
          Default mode uses free public STUN + your free-tier Cloudflare Worker Durable Object for signaling only.
          Add a self-hosted coturn or custom TURN relay below only if symmetric NAT blocks direct WebRTC.
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 4 }}>
              Cloudflare Worker Signaling URL
            </div>
            <input
              className="input"
              placeholder="https://bridgeos-signaling.<your-subdomain>.workers.dev"
              value={settings.signalingUrl}
              onChange={(e) => onUpdateSettings({ ...settings, signalingUrl: e.target.value })}
            />
          </div>
          <div className="grid-3">
            <div>
              <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 4 }}>
                Optional Custom TURN URLs
              </div>
              <input
                className="input"
                placeholder="turn:turn.example.org:3478"
                value={settings.customTurnUrls}
                onChange={(e) => onUpdateSettings({ ...settings, customTurnUrls: e.target.value })}
              />
            </div>
            <div>
              <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 4 }}>
                TURN Username
              </div>
              <input
                className="input"
                value={settings.customTurnUsername}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, customTurnUsername: e.target.value })
                }
              />
            </div>
            <div>
              <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 4 }}>
                TURN Credential
              </div>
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

      <div className="card">
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600, fontSize: 15, marginBottom: 10 }}>
          <ShieldCheck size={18} color="var(--accent)" /> Mac Cryptographic Identity (macOS Keychain)
        </div>
        <div className="mono" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
          <div>Device ID: {identity?.deviceId ?? "—"}</div>
          <div>Fingerprint: {identity?.fingerprint ?? "—"}</div>
        </div>
      </div>

      <div className="card">
        <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 10 }}>
          Paired Android Devices ({pairedDevices.length})
        </div>
        {pairedDevices.length === 0 ? (
          <div style={{ fontSize: 13, color: "var(--text-muted)" }}>No devices paired yet.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {pairedDevices.map((dev) => (
              <div
                key={dev.deviceId}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  padding: "10px 12px",
                  borderRadius: 8,
                  background: "var(--bg-elevated)",
                }}
              >
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>
                    {dev.deviceName} ({dev.model}) {dev.revoked && <span className="pill err">Revoked</span>}
                  </div>
                  <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                    {dev.fingerprint}
                  </div>
                </div>
                {!dev.revoked && (
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => onRevokeDevice(dev.deviceId)}
                  >
                    <Trash2 size={13} /> Revoke Trust
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card">
        <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 10 }}>
          Security Audit Log ({auditLogs.length})
        </div>
        <div style={{ maxHeight: 240, overflowY: "auto", display: "flex", flexDirection: "column", gap: 4 }}>
          {auditLogs.map((l) => (
            <div key={l.id} style={{ fontSize: 12, padding: "4px 0", borderBottom: "1px solid var(--border-subtle)" }}>
              <span className="mono" style={{ color: "var(--accent)" }}>
                [{new Date(l.timestamp).toLocaleTimeString()}] {l.eventType}
              </span>{" "}
              ({l.outcome}) — {l.summary}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
