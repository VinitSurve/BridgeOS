import {
  Bell,
  Clipboard,
  Folder,
  Image,
  Laptop,
  MessageSquare,
  MonitorSmartphone,
  Phone,
  PhoneCall,
  Power,
  Settings,
} from "lucide-react";
import type { TransportMode } from "@bridgeos/shared-types";
import {
  formatTelemetryMetric,
  type ScrcpyStatus,
  type SessionAuthState,
} from "../services/bridgeClient";

export type NavTab =
  | "home"
  | "phone"
  | "calls"
  | "messages"
  | "files"
  | "gallery"
  | "mirror"
  | "notifications"
  | "clipboard"
  | "settings";

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  transportMode: TransportMode;
  authState: SessionAuthState;
  scrcpyStatus?: ScrcpyStatus | null;
  mirrorPresentedFps?: number | null;
  mirrorHasPresentedFrame?: boolean;
  adbConnected?: boolean;
  unreadNotifications: number;
  activeTransfers: number;
  onEmergencyDisconnect: () => void;
}

const NAV_GROUPS: Array<{
  section: string;
  items: Array<{ id: NavTab; label: string; icon: typeof Laptop }>;
}> = [
  {
    section: "Continuity",
    items: [
      { id: "home", label: "Home", icon: Laptop },
      { id: "mirror", label: "Screen Mirror", icon: MonitorSmartphone },
      { id: "clipboard", label: "Clipboard", icon: Clipboard },
      { id: "notifications", label: "Notifications", icon: Bell },
    ],
  },
  {
    section: "Communication",
    items: [
      { id: "phone", label: "Phone", icon: Phone },
      { id: "calls", label: "Calls", icon: PhoneCall },
      { id: "messages", label: "Messages", icon: MessageSquare },
    ],
  },
  {
    section: "Library",
    items: [
      { id: "files", label: "Files", icon: Folder },
      { id: "gallery", label: "Gallery", icon: Image },
    ],
  },
  {
    section: "Preferences",
    items: [{ id: "settings", label: "Settings", icon: Settings }],
  },
];

export function Sidebar({
  activeTab,
  onSelectTab,
  transportMode,
  authState,
  scrcpyStatus = null,
  mirrorPresentedFps = null,
  mirrorHasPresentedFrame = false,
  adbConnected = false,
  unreadNotifications,
  activeTransfers,
  onEmergencyDisconnect,
}: SidebarProps) {
  const isAuth = transportMode !== "disconnected" && authState === "authenticated";

  return (
    <aside className="sidebar">
      <div className="sidebar-drag-strip" />
      <div className="brand-header">
        <div className="brand-badge">B</div>
        <div>
          <div style={{ fontWeight: 600, fontSize: 13.5, letterSpacing: "-0.02em" }}>BridgeOS</div>
          <div style={{ fontSize: 11, color: "var(--apple-label-2)" }}>Continuity</div>
        </div>
      </div>

      <nav className="nav-list" aria-label="Primary Navigation">
        {NAV_GROUPS.map((group) => (
          <div key={group.section}>
            <div className="nav-section-label">{group.section}</div>
            {group.items.map((item) => {
              const Icon = item.icon;
              const badge =
                item.id === "notifications" && unreadNotifications > 0
                  ? unreadNotifications
                  : item.id === "files" && activeTransfers > 0
                    ? activeTransfers
                    : null;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`nav-item ${activeTab === item.id ? "active" : ""}`}
                  onClick={() => onSelectTab(item.id)}
                >
                  <Icon size={15} strokeWidth={1.8} />
                  <span>{item.label}</span>
                  {badge !== null && <span className="nav-badge">{badge}</span>}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 8,
          paddingTop: 10,
          borderTop: "1px solid var(--apple-sep)",
        }}
      >
        {scrcpyStatus?.running && (
          <div className={`pill ${mirrorHasPresentedFrame ? "ok" : "warn"}`} style={{ width: "100%" }}>
            <span
              style={{
                width: 6.5,
                height: 6.5,
                borderRadius: "50%",
                background: mirrorHasPresentedFrame ? "var(--apple-green)" : "var(--apple-orange)",
              }}
            />
            <span>
              {mirrorHasPresentedFrame
                ? `Mirror Live · ${formatTelemetryMetric(mirrorPresentedFps ?? scrcpyStatus.fps, "FPS")}`
                : "Mirror Connecting…"}
            </span>
          </div>
        )}

        <div
          className={`pill ${isAuth ? "ok" : "warn"}`}
          style={{ width: "100%", justifyContent: "flex-start" }}
        >
          <span
            style={{
              width: 6.5,
              height: 6.5,
              borderRadius: "50%",
              flexShrink: 0,
              background: isAuth
                ? "var(--apple-green)"
                : authState === "error"
                  ? "var(--apple-red)"
                  : "var(--apple-orange)",
            }}
          />
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {transportMode === "disconnected"
              ? adbConnected
                ? "WS Offline · ADB Ready"
                : "Disconnected"
              : authState === "error"
                ? "Auth Required"
                : authState !== "authenticated"
                  ? "Authenticating…"
                  : transportMode === "usb"
                    ? "USB · Authenticated"
                    : transportMode === "lan"
                      ? "Wi-Fi · Authenticated"
                      : transportMode === "webrtc_direct"
                        ? "WebRTC Direct · Auth"
                        : "WebRTC Relay · Auth"}
          </span>
        </div>

        <button
          type="button"
          className="btn btn-danger-soft"
          style={{ justifyContent: "center", width: "100%" }}
          onClick={onEmergencyDisconnect}
          title="Immediately stop screen mirroring and sever all active transports"
        >
          <Power size={13} strokeWidth={2} />
          <span>Emergency Disconnect</span>
        </button>
      </div>
    </aside>
  );
}
