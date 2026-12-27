import { useEffect, useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Bluetooth,
  Delete,
  Info,
  Mic,
  MicOff,
  Phone,
  PhoneIncoming,
  PhoneMissed,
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

const KEYPAD_KEYS: Array<{ digit: string; sub: string }> = [
  { digit: "1", sub: "\u00A0" },
  { digit: "2", sub: "ABC" },
  { digit: "3", sub: "DEF" },
  { digit: "4", sub: "GHI" },
  { digit: "5", sub: "JKL" },
  { digit: "6", sub: "MNO" },
  { digit: "7", sub: "PQRS" },
  { digit: "8", sub: "TUV" },
  { digit: "9", sub: "WXYZ" },
  { digit: "*", sub: "\u00A0" },
  { digit: "0", sub: "+" },
  { digit: "#", sub: "\u00A0" },
];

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
        Connect your Android phone first to access Contacts and cellular SIM calling.
      </div>
    );
  }

  const filteredContacts = contacts.filter(
    (c) =>
      c.displayName.toLowerCase().includes(search.toLowerCase()) ||
      c.phoneNumbers.some((p) => p.number.includes(search)),
  );

  const isWebRtc = transportMode === "webrtc_direct" || transportMode === "webrtc_turn";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Active Call FaceTime/Phone Continuity Card */}
      {activeCall && activeCall.state !== "idle" && activeCall.state !== "disconnected" && (
        <div
          className="card"
          style={{
            background: "linear-gradient(145deg, rgba(40, 205, 65, 0.14), rgba(0, 122, 255, 0.1))",
            borderColor: "rgba(40, 205, 65, 0.35)",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 14 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: "50%",
                  background: "var(--apple-green)",
                  color: "#fff",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontWeight: 700,
                  fontSize: 17,
                }}
              >
                {(activeCall.contactName || activeCall.number || "C").charAt(0).toUpperCase()}
              </div>
              <div>
                <div className="tabular" style={{ fontSize: 11, fontWeight: 700, color: "var(--apple-green)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                  {activeCall.state.replace("_", " ")}
                  {activeCall.state === "active"
                    ? ` · ${formatDuration(activeCall.connectedAt ?? activeCall.startedAt)}`
                    : ""}
                </div>
                <div style={{ fontSize: 20, fontWeight: 700, letterSpacing: "-0.02em" }}>
                  {activeCall.contactName || activeCall.number || "Cellular Call"}
                </div>
                <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  {activeCall.number} · Route: {activeCall.audioRoute.toUpperCase()}
                </div>
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {activeCall.state === "ringing_incoming" ? (
                <>
                  <button
                    type="button"
                    className="btn btn-green"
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

      {callActionFeedback && (
        <div
          className="card"
          style={{ padding: "8px 12px", fontSize: 12, color: "var(--text-secondary)" }}
        >
          {callActionFeedback}
        </div>
      )}

      {/* Apple Phone Keypad + Contacts Split */}
      <div className="grid-2" style={{ alignItems: "stretch" }}>
        {/* Keypad */}
        <div
          className="card"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 14,
            padding: "20px 18px",
          }}
        >
          <input
            className="tabular"
            placeholder="Enter phone number"
            value={dialInput}
            onChange={(e) => setDialInput(e.target.value)}
            style={{
              width: "100%",
              background: "transparent",
              border: "none",
              outline: "none",
              textAlign: "center",
              fontSize: 26,
              fontWeight: 500,
              letterSpacing: "-0.02em",
              color: "var(--text-primary)",
              padding: "4px 8px",
            }}
          />

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(3, 68px)",
              gap: "10px 16px",
              justifyContent: "center",
            }}
          >
            {KEYPAD_KEYS.map(({ digit, sub }) => (
              <button
                key={digit}
                type="button"
                onClick={() => setDialInput((prev) => prev + digit)}
                style={{
                  width: 68,
                  height: 68,
                  borderRadius: "50%",
                  border: "1px solid var(--border-subtle)",
                  background: "var(--bg-elevated)",
                  color: "var(--text-primary)",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                  fontFamily: "inherit",
                  transition: "background 0.1s ease, transform 0.08s ease",
                }}
              >
                <span className="tabular" style={{ fontSize: 22, fontWeight: 500, lineHeight: 1.05 }}>
                  {digit}
                </span>
                <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: "0.08em", color: "var(--text-muted)", marginTop: 2 }}>
                  {sub}
                </span>
              </button>
            ))}
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 14, width: "100%", maxWidth: 260 }}>
            <div style={{ width: 40 }} />
            <button
              type="button"
              className="btn btn-green"
              style={{
                flex: 1,
                height: 44,
                borderRadius: 999,
                justifyContent: "center",
                fontSize: 13.5,
              }}
              disabled={!dialInput.trim()}
              onClick={() => onCallAction({ type: "dial", number: dialInput.trim() })}
            >
              <Phone size={15} /> Call via Phone SIM
            </button>
            <button
              type="button"
              className="btn"
              style={{ width: 40, height: 36, justifyContent: "center", padding: 0 }}
              onClick={() => setDialInput((prev) => prev.slice(0, -1))}
              title="Backspace"
              aria-label="Backspace"
            >
              <Delete size={15} />
            </button>
          </div>
        </div>

        {/* Contacts */}
        <div className="card" style={{ display: "flex", flexDirection: "column", maxHeight: 468 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <span style={{ fontWeight: 600, fontSize: 14 }}>Contacts ({contacts.length})</span>
            <button type="button" className="btn" onClick={onRefreshContacts}>
              <RefreshCw size={12} /> Sync
            </button>
          </div>
          <div style={{ position: "relative", marginBottom: 10 }}>
            <Search size={13} style={{ position: "absolute", left: 10, top: 8, color: "var(--text-muted)" }} />
            <input
              className="input"
              style={{ paddingLeft: 30 }}
              placeholder="Search contacts..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div style={{ overflowY: "auto", flex: 1 }}>
            {filteredContacts.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--text-muted)", padding: 24, textAlign: "center" }}>
                No contacts loaded. Grant Contacts permission on Android and click Sync.
              </div>
            ) : (
              <div className="apple-group" style={{ background: "var(--bg-elevated)" }}>
                {filteredContacts.map((c) => (
                  <div key={c.id} className="apple-row" style={{ padding: "8px 12px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                      <div
                        style={{
                          width: 30,
                          height: 30,
                          borderRadius: "50%",
                          background: "var(--apple-fill)",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontWeight: 600,
                          fontSize: 12,
                          color: "var(--text-secondary)",
                          flexShrink: 0,
                        }}
                      >
                        {c.displayName.charAt(0).toUpperCase()}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 600, fontSize: 13, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {c.displayName}
                        </div>
                        <div className="mono tabular" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                          {c.phoneNumbers[0]?.number ?? "No number"}
                        </div>
                      </div>
                    </div>
                    {c.phoneNumbers[0] && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => onCallAction({ type: "dial", number: c.phoneNumbers[0]!.number })}
                      >
                        <Phone size={12} /> Call
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* P2P VoIP + Cellular Platform Boundary Group */}
      <div className="apple-group">
        <div className="apple-row" style={{ padding: "12px 14px", gap: 12 }}>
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
                flexShrink: 0,
              }}
            >
              <Radio size={14} />
            </span>
            <div>
              <div style={{ fontWeight: 600, fontSize: 13 }}>
                BridgeOS P2P VoIP Audio (WebRTC · Separate from SIM Calling)
              </div>
              <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                Peer-to-peer Mac ↔ Android microphone & speaker channel over WebRTC. Does not carry carrier SIM audio.
              </div>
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

        <div className="apple-row" style={{ padding: "11px 14px", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 10, fontSize: 12, color: "var(--text-secondary)" }}>
            <Info size={15} color="var(--apple-orange)" style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>Cellular SIM Control vs Audio Boundary:</strong>{" "}
              {activeCall?.dialerRoleHeld
                ? "BridgeOS Default Dialer active (InCallService signaling)."
                : "Companion Telecom Fallback active (answer, reject, end, mute, and speaker control work even with Google/MIUI Dialer)."}{" "}
              {activeCall?.cellularAudioNote ||
                "Android restricts third-party raw cellular VOICE_CALL audio (EX_SECURITY), and macOS lacks public HFP-HF APIs."}
            </div>
          </div>
          <button type="button" className="btn" onClick={onRefreshCallStatus} style={{ flexShrink: 0 }}>
            <RefreshCw size={12} /> Sync Call State
          </button>
        </div>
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
  const [filter, setFilter] = useState<"all" | "missed" | "incoming" | "outgoing">("all");

  if (!connected) {
    return (
      <div className="card empty-state">Connect your Android phone to view recent call history.</div>
    );
  }

  const visibleLogs = callLogs.filter((c) => {
    if (filter === "all") return true;
    return c.direction.toLowerCase() === filter;
  });

  const renderDirectionIcon = (direction: string) => {
    const dir = direction.toLowerCase();
    if (dir === "missed") return <PhoneMissed size={14} color="var(--apple-red)" />;
    if (dir === "incoming") return <ArrowDownLeft size={14} color="var(--apple-green)" />;
    return <ArrowUpRight size={14} color="var(--apple-blue)" />;
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span style={{ fontWeight: 600, fontSize: 14 }}>Recent Calls ({visibleLogs.length})</span>
          <div className="segmented">
            <button
              type="button"
              className={`segmented-btn ${filter === "all" ? "active" : ""}`}
              onClick={() => setFilter("all")}
            >
              All
            </button>
            <button
              type="button"
              className={`segmented-btn ${filter === "missed" ? "active" : ""}`}
              onClick={() => setFilter("missed")}
            >
              Missed
            </button>
            <button
              type="button"
              className={`segmented-btn ${filter === "incoming" ? "active" : ""}`}
              onClick={() => setFilter("incoming")}
            >
              Incoming
            </button>
            <button
              type="button"
              className={`segmented-btn ${filter === "outgoing" ? "active" : ""}`}
              onClick={() => setFilter("outgoing")}
            >
              Outgoing
            </button>
          </div>
        </div>
        <button type="button" className="btn" onClick={onRefreshLogs}>
          <RefreshCw size={12} /> Refresh
        </button>
      </div>

      {visibleLogs.length === 0 ? (
        <div className="card empty-state">
          No recent calls synced yet. Grant Call Log permission on Android and refresh.
        </div>
      ) : (
        <div className="apple-group">
          {visibleLogs.map((entry) => {
            const isMissed = entry.direction.toLowerCase() === "missed";
            return (
              <div key={entry.id} className="apple-row" style={{ padding: "10px 14px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 11 }}>
                  <div
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: "50%",
                      background: "var(--bg-elevated)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {renderDirectionIcon(entry.direction)}
                  </div>
                  <div>
                    <div
                      style={{
                        fontWeight: 600,
                        fontSize: 13.5,
                        color: isMissed ? "var(--apple-red)" : "var(--text-primary)",
                      }}
                    >
                      {entry.contactName || entry.number}
                    </div>
                    <div className="tabular" style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                      {entry.direction.toUpperCase()} · {entry.durationSec}s ·{" "}
                      {new Date(entry.timestamp).toLocaleString()}
                    </div>
                  </div>
                </div>
                <button type="button" className="btn" onClick={() => onDialNumber(entry.number)}>
                  <Phone size={12} /> Call back
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
