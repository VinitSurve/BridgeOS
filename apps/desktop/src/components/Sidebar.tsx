import {
  Bell,
  Clipboard,
  Folder,
  Home,
  Image,
  MessageSquare,
  MonitorSmartphone,
  Phone,
  PhoneCall,
  Settings,
  ShieldAlert,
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

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof Home }> = [
  { id: "home", label: "Home", icon: Home },
  { id: "phone", label: "Phone", icon: Phone },
  { id: "calls", label: "Calls", icon: PhoneCall },
  { id: "messages", label: "Messages", icon: MessageSquare },
  { id: "files", label: "Files", icon: Folder },
  { id: "gallery", label: "Gallery", icon: Image },
  { id: "mirror", label: "Screen Mirror", icon: MonitorSmartphone },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "clipboard", label: "Clipboard", icon: Clipboard },
  { id: "settings", label: "Settings", icon: Settings },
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
  return (
    <aside className="sidebar">
      <div className="brand-header">
        <div className="brand-badge">B</div>
        <div>
          <div style={{ fontWeight: 700, fontSize: 14 }}>BridgeOS</div>
          <div style={{ fontSize: 11, color: "var(--text-muted)" }}>Mac ↔ Android</div>
        </div>
      </div>

      <nav className="nav-list" aria-label="Primary Navigation">
        {NAV_ITEMS.map((item) => {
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
              <Icon size={16} />
              <span>{item.label}</span>
              {badge !== null && <span className="nav-badge">{badge}</span>}
            </button>
          );
        })}
      </nav>

      <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 8 }}>
        {scrcpyStatus?.running && (
          <div className={`pill ${mirrorHasPresentedFrame ? "ok" : "warn"}`}>
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                background: mirrorHasPresentedFrame ? "var(--green)" : "var(--amber)",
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
          className={`pill ${
            transportMode !== "disconnected" && authState === "authenticated"
              ? "ok"
              : adbConnected
                ? "warn"
                : "warn"
          }`}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background:
                transportMode !== "disconnected" && authState === "authenticated"
                  ? "var(--green)"
                  : authState === "error"
                    ? "var(--red)"
                    : "var(--amber)",
            }}
          />
          <span>
            {transportMode === "disconnected"
              ? adbConnected
                ? "BridgeOS WS Offline · ADB Ready"
                : "BridgeOS Disconnected"
              : authState === "error"
                ? "Auth Required / Error"
                : authState !== "authenticated"
                  ? "Authenticating..."
                  : transportMode === "usb"
                    ? "USB Tunnel · Auth"
                    : transportMode === "lan"
                      ? "Local Wi-Fi · Auth"
                      : transportMode === "webrtc_direct"
                        ? "WebRTC Direct · Auth"
                        : "WebRTC Relay · Auth"}
          </span>
        </div>

        <button
          type="button"
          className="btn btn-danger"
          style={{ justifyContent: "center", width: "100%" }}
          onClick={onEmergencyDisconnect}
          title="Immediately stop screen mirroring and sever all active transports"
        >
          <ShieldAlert size={14} />
          <span>Emergency Disconnect</span>
        </button>
      </div>
    </aside>
  );
}
