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
import {
  EmptyStateCard,
  GroupedList,
  GroupedRow,
  PageHeader,
  SectionHeading,
} from "../components/ui/AppleUI";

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
      <>
        <PageHeader
          title="Notifications"
          subtitle="Live notifications mirrored from your Android phone"
        />
        <EmptyStateCard
          icon={<Bell size={34} />}
          title="Phone Not Connected"
          description="Connect your Android phone from Home to view and dismiss live notifications."
        />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Notifications"
        subtitle={`${notifications.length} active ${notifications.length === 1 ? "notification" : "notifications"}`}
        action={
          <button type="button" className="btn" onClick={onRefresh}>
            <RefreshCw size={15} /> Sync Active
          </button>
        }
      />

      {notifications.length === 0 ? (
        <EmptyStateCard
          icon={<BellOff size={34} />}
          title="No Active Notifications"
          description="You are caught up. Ensure Notification Access is enabled in BridgeOS on Android to mirror new alerts automatically."
        />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {notifications.map((n) => (
            <div
              key={n.key}
              className="card"
              style={{
                padding: "16px 20px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-start",
                gap: 16,
              }}
            >
              <div style={{ display: "flex", alignItems: "flex-start", gap: 14, minWidth: 0 }}>
                <div
                  className="apple-icon-badge"
                  style={{ width: 40, height: 40, borderRadius: 11, background: "var(--apple-blue)" }}
                >
                  <Bell size={19} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13.5, color: "var(--apple-label-2)" }}>
                    <span style={{ fontWeight: 600 }}>{n.appName}</span>
                    <span>·</span>
                    <span className="tabular">
                      {new Date(n.postedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                    </span>
                  </div>
                  <div style={{ fontWeight: 600, fontSize: 16, marginTop: 4 }}>
                    {n.title || "(No title)"}
                  </div>
                  {n.text && (
                    <div style={{ fontSize: 14.5, color: "var(--apple-label-2)", marginTop: 4, lineHeight: 1.45 }}>
                      {n.text}
                    </div>
                  )}
                </div>
              </div>
              {n.canDismiss && (
                <button type="button" className="btn" style={{ flexShrink: 0 }} onClick={() => onDismiss(n.key)}>
                  <Check size={15} /> Dismiss
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </>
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
    <>
      <PageHeader
        title="Universal Clipboard"
        subtitle="Encrypted text handoff between your Mac and Android clipboard"
      />

      <GroupedList>
        <GroupedRow>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <span
              className="apple-icon-badge"
              style={{ width: 38, height: 38, borderRadius: 10, background: "var(--apple-blue)" }}
            >
              <ClipboardCheck size={19} />
            </span>
            <div>
              <div style={{ fontWeight: 600, fontSize: 16 }}>Automatic Clipboard Sync</div>
              <div style={{ fontSize: 14, color: "var(--apple-label-2)", marginTop: 2 }}>
                Loop-protected with SHA-256 · Up to 64 KB · Sensitive Android items are masked
              </div>
            </div>
          </div>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 10, cursor: "pointer" }}>
            <span style={{ fontSize: 14.5, color: "var(--apple-label-2)", fontWeight: 500 }}>
              {syncEnabled ? "Enabled" : "Paused"}
            </span>
            <input
              type="checkbox"
              className="apple-switch"
              checked={syncEnabled}
              onChange={(e) => onToggleSync(e.target.checked)}
            />
          </label>
        </GroupedRow>

        <GroupedRow style={{ padding: "16px 18px" }}>
          <div style={{ display: "flex", gap: 10, width: "100%" }}>
            <input
              className="input"
              placeholder="Type or paste text to send to your Android clipboard…"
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
              className="btn btn-primary btn-lg"
              disabled={!connected || !syncEnabled || !manualText}
              onClick={() => {
                onPushMacClipboard(manualText);
                setManualText("");
              }}
            >
              <Send size={15} /> Send
            </button>
          </div>
        </GroupedRow>
      </GroupedList>

      <div>
        <SectionHeading
          title="Recent Clipboard History"
          subtitle={`${history.length} synced ${history.length === 1 ? "entry" : "entries"} in this session`}
        />
        {history.length === 0 ? (
          <EmptyStateCard
            icon={<ClipboardCopy size={34} />}
            title="No Clipboard History Yet"
            description="Copy text on either device or send text above to sync across your devices."
          />
        ) : (
          <GroupedList>
            {history.map((item) => (
              <GroupedRow key={item.id}>
                <div style={{ maxWidth: "78%", minWidth: 0 }}>
                  <div
                    className="tabular"
                    style={{ fontSize: 13, color: "var(--apple-label-2)", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}
                  >
                    <Shield size={14} color="var(--apple-blue)" />
                    <span>{item.sourceDeviceId}</span>
                    <span>·</span>
                    <span>{item.byteLength} bytes</span>
                    <span>·</span>
                    <span>{new Date(item.timestamp).toLocaleTimeString()}</span>
                    {item.isSensitive && <span className="pill warn">Sensitive</span>}
                  </div>
                  <div
                    className="mono"
                    style={{ fontSize: 14.5, marginTop: 6, wordBreak: "break-word", color: "var(--apple-label)" }}
                  >
                    {item.isSensitive ? "•••••••• (Masked sensitive content)" : item.text}
                  </div>
                </div>
                <button type="button" className="btn" onClick={() => onCopyToMac(item.text)}>
                  <ClipboardCopy size={15} /> Copy on Mac
                </button>
              </GroupedRow>
            ))}
          </GroupedList>
        )}
      </div>
    </>
  );
}
