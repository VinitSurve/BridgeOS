import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Bluetooth,
  Mic,
  MicOff,
  Phone,
  PhoneIncoming,
  PhoneOff,
  Radio,
  RefreshCw,
  Search,
  Volume2,
} from "lucide-react";
import type {
  ActiveCallStatus,
  CallAudioRoute,
  CallLogEntry,
  ContactRecord,
  TransportMode,
} from "@bridgeos/shared-types";

interface PhonePageProps {
  connected: boolean;
  transportMode: TransportMode;
  contacts: ContactRecord[];
  activeCall: ActiveCallStatus | null;
  callActionFeedback?: string;
  voipActive: boolean;
  onRefreshContacts: () => void;
  onRefreshCallStatus: () => void;
  onToggleVoip: (enable: boolean) => void;
  onCallAction: (action: {
    type: "dial" | "answer" | "reject" | "end" | "mute" | "unmute" | "audio_route";
    number?: string;
    route?: CallAudioRoute;
  }) => void;
}

export function PhonePage({
  connected,
  transportMode,
  contacts,
  activeCall,
  callActionFeedback,
  voipActive,
  onRefreshContacts,
  onRefreshCallStatus,
  onToggleVoip,
  onCallAction,
}: PhonePageProps) {
  const [dialInput, setDialInput] = useState("");
  const [search, setSearch] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!activeCall || activeCall.state !== "active") return;
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [activeCall]);

  const formatDuration = (startMs?: number) => {
    if (!startMs) return "00:00";
    const totalSec = Math.max(0, Math.floor((nowMs - startMs) / 1000));
    const mins = String(Math.floor(totalSec / 60)).padStart(2, "0");
    const secs = String(totalSec % 60).padStart(2, "0");
    return `${mins}:${secs}`;
  };

  if (!connected) {
    return (
      <div className="card empty-state">
        Connect your Android phone first to access Contacts and SIM calling.
      </div>
    );
  }

  const filteredContacts = contacts.filter(
    (c) =>
      c.displayName.toLowerCase().includes(search.toLowerCase()) ||
      c.phoneNumbers.some((p) => p.number.includes(search)),
  );

  const digits = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"];
  const isWebRtc = transportMode === "webrtc_direct" || transportMode === "webrtc_turn";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div
        className="card"
        style={{
          borderColor: "rgba(245, 158, 11, 0.35)",
          background: "rgba(245, 158, 11, 0.08)",
          display: "flex",
          justifyContent: "space-between",
          gap: 10,
          alignItems: "flex-start",
          fontSize: 12,
        }}
      >
        <div style={{ display: "flex", gap: 10 }}>
          <AlertTriangle size={16} color="var(--amber)" style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong>Cellular SIM Control vs Audio Boundary:</strong>{" "}
            {activeCall?.dialerRoleHeld
              ? "BridgeOS Default Dialer active (full InCallService signaling)."
              : "Using Companion Telecom Fallback (detects incoming/active SIM calls & controls answer/reject/end/mute/speaker even with Google/MIUI Dialer active)."}{" "}
            {activeCall?.cellularAudioNote ||
              "Android restricts third-party raw cellular VOICE_CALL audio (EX_SECURITY), and macOS lacks public HFP-HF APIs."}
          </div>
        </div>
        <button type="button" className="btn" onClick={onRefreshCallStatus} style={{ flexShrink: 0 }}>
          <RefreshCw size={13} /> Sync Call State
        </button>
      </div>

      {callActionFeedback && (
        <div className="card" style={{ padding: "8px 12px", fontSize: 12, color: "var(--text-secondary)" }}>
          {callActionFeedback}
        </div>
      )}

      {activeCall && activeCall.state !== "idle" && activeCall.state !== "disconnected" && (
        <div className="card" style={{ borderColor: "var(--accent)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
            <div>
              <div style={{ fontSize: 12, color: "var(--accent)", fontWeight: 600 }}>
                {activeCall.state.replace("_", " ").toUpperCase()}
                {activeCall.state === "active"
                  ? ` · ${formatDuration(activeCall.connectedAt ?? activeCall.startedAt)}`
                  : ""}
              </div>
              <div style={{ fontSize: 20, fontWeight: 700, marginTop: 2 }}>
                {activeCall.contactName || activeCall.number || "Cellular Call"}
              </div>
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                {activeCall.number} · Route: {activeCall.audioRoute.toUpperCase()}
              </div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              {activeCall.state === "ringing_incoming" ? (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => onCallAction({ type: "answer" })}
                  >
                    <PhoneIncoming size={14} /> Answer
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => onCallAction({ type: "reject" })}
                  >
                    <PhoneOff size={14} /> Reject
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      onCallAction({ type: activeCall.isMuted ? "unmute" : "mute" })
                    }
                  >
                    {activeCall.isMuted ? <MicOff size={14} /> : <Mic size={14} />}
                    {activeCall.isMuted ? "Unmute" : "Mute"}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      onCallAction({
                        type: "audio_route",
                        route: activeCall.audioRoute === "speaker" ? "earpiece" : "speaker",
                      })
                    }
                  >
                    <Volume2 size={14} />{" "}
                    {activeCall.audioRoute === "speaker" ? "Earpiece" : "Speaker"}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => onCallAction({ type: "audio_route", route: "bluetooth" })}
                  >
                    <Bluetooth size={14} /> BT
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => onCallAction({ type: "end" })}
                  >
                    <PhoneOff size={14} /> End
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="grid-2">
        <div className="card">
          <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 12 }}>Dialer</div>
          <input
            className="input mono"
            style={{ fontSize: 18, textAlign: "center", marginBottom: 12 }}
            placeholder="Enter phone number"
            value={dialInput}
            onChange={(e) => setDialInput(e.target.value)}
          />
          <div className="grid-3" style={{ gap: 8 }}>
            {digits.map((d) => (
              <button
                key={d}
                type="button"
                className="btn"
                style={{ justifyContent: "center", fontSize: 16, padding: "12px 0" }}
                onClick={() => setDialInput((prev) => prev + d)}
              >
                {d}
              </button>
            ))}
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button
              type="button"
              className="btn btn-primary"
              style={{ flex: 1, justifyContent: "center" }}
              disabled={!dialInput.trim()}
              onClick={() => onCallAction({ type: "dial", number: dialInput.trim() })}
            >
              <Phone size={15} /> Call via Phone SIM
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setDialInput((prev) => prev.slice(0, -1))}
            >
              ⌫
            </button>
          </div>
        </div>

        <div className="card" style={{ display: "flex", flexDirection: "column", maxHeight: 460 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <span style={{ fontWeight: 600, fontSize: 15 }}>Contacts ({contacts.length})</span>
            <button type="button" className="btn" onClick={onRefreshContacts}>
              <RefreshCw size={13} /> Sync
            </button>
          </div>
          <div style={{ position: "relative", marginBottom: 10 }}>
            <Search size={14} style={{ position: "absolute", left: 10, top: 10, color: "var(--text-muted)" }} />
            <input
              className="input"
              style={{ paddingLeft: 32 }}
              placeholder="Search contacts..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div style={{ overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
            {filteredContacts.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--text-muted)", padding: 16, textAlign: "center" }}>
                No contacts loaded. Grant Contacts permission on Android and click Sync.
              </div>
            ) : (
              filteredContacts.map((c) => (
                <div
                  key={c.id}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    padding: "8px 10px",
                    borderRadius: 8,
                    background: "var(--bg-elevated)",
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{c.displayName}</div>
                    <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                      {c.phoneNumbers[0]?.number ?? "No number"}
                    </div>
                  </div>
                  {c.phoneNumbers[0] && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => onCallAction({ type: "dial", number: c.phoneNumbers[0]!.number })}
                    >
                      <Phone size={13} /> Call
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <div className="card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
        <div>
          <div style={{ fontWeight: 600, fontSize: 14, display: "flex", alignItems: "center", gap: 8 }}>
            <Radio size={15} color="var(--accent)" /> BridgeOS P2P VoIP Audio (WebRTC · Separate from SIM Calling)
          </div>
          <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
            Direct peer-to-peer Mac ↔ Android app microphone & speaker channel over WebRTC. Does not carry cellular carrier SIM audio.
          </div>
        </div>
        <button
          type="button"
          className={`btn ${voipActive ? "btn-danger" : "btn-primary"}`}
          disabled={!isWebRtc}
          onClick={() => onToggleVoip(!voipActive)}
        >
          {voipActive ? "Stop VoIP Audio" : isWebRtc ? "Start VoIP Audio" : "Connect Remote WebRTC First"}
        </button>
      </div>
    </div>
  );
}

interface CallsPageProps {
  connected: boolean;
  callLogs: CallLogEntry[];
  onRefreshLogs: () => void;
  onDialNumber: (number: string) => void;
}

export function CallsPage({ connected, callLogs, onRefreshLogs, onDialNumber }: CallsPageProps) {
  if (!connected) {
    return (
      <div className="card empty-state">Connect your Android phone to view recent call history.</div>
    );
  }

  return (
    <div className="card">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
        <span style={{ fontWeight: 600, fontSize: 15 }}>Recent Calls ({callLogs.length})</span>
        <button type="button" className="btn" onClick={onRefreshLogs}>
          <RefreshCw size={14} /> Refresh
        </button>
      </div>
      {callLogs.length === 0 ? (
        <div className="empty-state">No recent calls synced yet. Grant Call Log permission on Android and refresh.</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {callLogs.map((entry) => (
            <div
              key={entry.id}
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
                  {entry.contactName || entry.number}
                </div>
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  {entry.direction.toUpperCase()} · {entry.durationSec}s ·{" "}
                  {new Date(entry.timestamp).toLocaleString()}
                </div>
              </div>
              <button type="button" className="btn" onClick={() => onDialNumber(entry.number)}>
                <Phone size={13} /> Call back
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
