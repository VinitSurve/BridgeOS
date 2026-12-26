import { useState } from "react";
import { BellOff, Check, ClipboardCopy, RefreshCw, Send, Shield } from "lucide-react";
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
    <div className="card">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
        <span style={{ fontWeight: 600, fontSize: 15 }}>
          Android Notifications ({notifications.length})
        </span>
        <button type="button" className="btn" onClick={onRefresh}>
          <RefreshCw size={14} /> Sync Active
        </button>
      </div>

      {notifications.length === 0 ? (
        <div className="empty-state">
          <BellOff size={24} style={{ marginBottom: 8 }} />
          <div>No active Android notifications. Ensure Notification Access is enabled on Android.</div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {notifications.map((n) => (
            <div
              key={n.key}
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-start",
                padding: "10px 12px",
                borderRadius: 10,
                background: "var(--bg-elevated)",
              }}
            >
              <div>
                <div style={{ fontSize: 11, color: "var(--accent)", fontWeight: 600 }}>
                  {n.appName} · {new Date(n.postedAt).toLocaleTimeString()}
                </div>
                <div style={{ fontWeight: 600, fontSize: 13, marginTop: 2 }}>{n.title || "(No title)"}</div>
                <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 2 }}>{n.text}</div>
              </div>
              {n.canDismiss && (
                <button type="button" className="btn" onClick={() => onDismiss(n.key)}>
                  <Check size={13} /> Dismiss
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
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <div style={{ fontWeight: 600, fontSize: 15 }}>Authenticated Clipboard Sync</div>
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
            SHA-256 loop prevention · 64 KB cap · Sensitive Android clipboard items masked
          </div>
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600 }}>
          <input
            type="checkbox"
            checked={syncEnabled}
            onChange={(e) => onToggleSync(e.target.checked)}
          />
          {syncEnabled ? "Enabled" : "Paused"}
        </label>
      </div>

      <div className="card">
        <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 8 }}>Send Text to Android Clipboard</div>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            className="input"
            placeholder="Paste or type text to send securely to Android..."
            value={manualText}
            onChange={(e) => setManualText(e.target.value)}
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
            <Send size={14} /> Send
          </button>
        </div>
      </div>

      <div className="card">
        <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 10 }}>
          Recent Synced Entries ({history.length})
        </div>
        {history.length === 0 ? (
          <div className="empty-state">No clipboard exchanges in this session yet.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {history.map((item) => (
              <div
                key={item.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  padding: "10px 12px",
                  borderRadius: 8,
                  background: "var(--bg-elevated)",
                }}
              >
                <div style={{ maxWidth: "78%" }}>
                  <div style={{ fontSize: 11, color: "var(--text-muted)", display: "flex", gap: 6, alignItems: "center" }}>
                    <Shield size={12} /> {item.sourceDeviceId} · {item.byteLength} bytes ·{" "}
                    {new Date(item.timestamp).toLocaleTimeString()}
                    {item.isSensitive && <span className="pill warn">Sensitive</span>}
                  </div>
                  <div className="mono" style={{ fontSize: 12, marginTop: 4, wordBreak: "break-word" }}>
                    {item.isSensitive ? "•••••••• (Masked sensitive content)" : item.text}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn"
                  onClick={() => onCopyToMac(item.text)}
                >
                  <ClipboardCopy size={13} /> Copy on Mac
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
