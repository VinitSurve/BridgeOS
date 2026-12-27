import { useState } from "react";
import {
  Bell,
  BellOff,
  Check,
  ClipboardCheck,
  ClipboardCopy,
  RefreshCw,
  Send,
  Shield,
} from "lucide-react";
import type { AndroidNotificationItem, ClipboardItem } from "@bridgeos/shared-types";

interface NotificationsPageProps {
  connected: boolean;
  notifications: AndroidNotificationItem[];
  onRefresh: () => void;
  onDismiss: (key: string) => void;
}

export function NotificationsPage({
  connected,
  notifications,
  onRefresh,
  onDismiss,
}: NotificationsPageProps) {
  if (!connected) {
    return (
      <div className="card empty-state">
        Connect your Android phone to view and dismiss live notifications.
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontWeight: 600, fontSize: 14 }}>
            Notification Center ({notifications.length})
          </span>
        </div>
        <button type="button" className="btn" onClick={onRefresh}>
          <RefreshCw size={12} /> Sync Active
        </button>
      </div>

      {notifications.length === 0 ? (
        <div className="card empty-state">
          <BellOff size={24} style={{ marginBottom: 8, opacity: 0.6 }} />
          <div>No active Android notifications. Ensure Notification Access is enabled on Android.</div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {notifications.map((n) => (
            <div
              key={n.key}
              className="card"
              style={{
                padding: "12px 14px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-start",
                gap: 12,
              }}
            >
              <div style={{ display: "flex", alignItems: "flex-start", gap: 11, minWidth: 0 }}>
                <div
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    background: "var(--apple-blue-tint)",
                    color: "var(--apple-blue)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                    marginTop: 1,
                  }}
                >
                  <Bell size={15} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, color: "var(--text-muted)" }}>
                    <span style={{ fontWeight: 700, color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: "0.03em" }}>
                      {n.appName}
                    </span>
                    <span className="tabular">{new Date(n.postedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
                  </div>
                  <div style={{ fontWeight: 600, fontSize: 13.5, marginTop: 2 }}>
                    {n.title || "(No title)"}
                  </div>
                  {n.text && (
                    <div style={{ fontSize: 12.5, color: "var(--text-secondary)", marginTop: 2, lineHeight: 1.4 }}>
                      {n.text}
                    </div>
                  )}
                </div>
              </div>
              {n.canDismiss && (
                <button type="button" className="btn" style={{ flexShrink: 0 }} onClick={() => onDismiss(n.key)}>
                  <Check size={12} /> Dismiss
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

interface ClipboardPageProps {
  connected: boolean;
  syncEnabled: boolean;
  onToggleSync: (enabled: boolean) => void;
  history: ClipboardItem[];
  onPushMacClipboard: (text: string) => void;
  onCopyToMac: (text: string) => void;
}

export function ClipboardPage({
  connected,
  syncEnabled,
  onToggleSync,
  history,
  onPushMacClipboard,
  onCopyToMac,
}: ClipboardPageProps) {
  const [manualText, setManualText] = useState("");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <div>
        <div className="apple-section-title">Universal Clipboard</div>
        <div className="apple-group">
          <div className="apple-row" style={{ padding: "12px 14px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 7,
                  background: "var(--apple-blue)",
                  color: "#fff",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <ClipboardCheck size={14} />
              </span>
              <div>
                <div style={{ fontWeight: 600, fontSize: 13 }}>Authenticated Clipboard Sync</div>
                <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                  SHA-256 loop prevention · 64 KB cap · Sensitive Android items masked automatically
                </div>
              </div>
            </div>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
              <span style={{ fontSize: 12, color: "var(--text-secondary)", fontWeight: 500 }}>
                {syncEnabled ? "Enabled" : "Paused"}
              </span>
              <input
                type="checkbox"
                className="apple-switch"
                checked={syncEnabled}
                onChange={(e) => onToggleSync(e.target.checked)}
              />
            </label>
          </div>

          <div className="apple-row" style={{ padding: "12px 14px", gap: 10 }}>
            <input
              className="input"
              placeholder="Send text from Mac to your Android clipboard…"
              value={manualText}
              onChange={(e) => setManualText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && connected && syncEnabled && manualText) {
                  onPushMacClipboard(manualText);
                  setManualText("");
                }
              }}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={!connected || !syncEnabled || !manualText}
              onClick={() => {
                onPushMacClipboard(manualText);
                setManualText("");
              }}
            >
              <Send size={13} /> Send
            </button>
          </div>
        </div>
      </div>

      <div>
        <div className="apple-section-title">Recent Synced Entries ({history.length})</div>
        {history.length === 0 ? (
          <div className="card empty-state">No clipboard exchanges in this session yet.</div>
        ) : (
          <div className="apple-group">
            {history.map((item) => (
              <div key={item.id} className="apple-row" style={{ padding: "10px 14px", gap: 12 }}>
                <div style={{ maxWidth: "78%", minWidth: 0 }}>
                  <div
                    className="tabular"
                    style={{ fontSize: 11, color: "var(--text-muted)", display: "flex", gap: 6, alignItems: "center" }}
                  >
                    <Shield size={11.5} color="var(--apple-blue)" />
                    <span>{item.sourceDeviceId}</span>
                    <span>·</span>
                    <span>{item.byteLength} bytes</span>
                    <span>·</span>
                    <span>{new Date(item.timestamp).toLocaleTimeString()}</span>
                    {item.isSensitive && <span className="pill warn">Sensitive</span>}
                  </div>
                  <div
                    className="mono"
                    style={{ fontSize: 12, marginTop: 4, wordBreak: "break-word", color: "var(--text-primary)" }}
                  >
                    {item.isSensitive ? "•••••••• (Masked sensitive content)" : item.text}
                  </div>
                </div>
                <button type="button" className="btn" onClick={() => onCopyToMac(item.text)}>
                  <ClipboardCopy size={12} /> Copy on Mac
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
