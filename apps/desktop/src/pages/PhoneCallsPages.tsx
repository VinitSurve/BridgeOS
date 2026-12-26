import { useState } from "react";
import {
  AlertTriangle,
  Bluetooth,
  Mic,
  MicOff,
  Phone,
  PhoneIncoming,
  PhoneOff,
  RefreshCw,
  Search,
  Volume2,
} from "lucide-react";
import type {
  ActiveCallStatus,
  CallAudioRoute,
  CallLogEntry,
  ContactRecord,
} from "@bridgeos/shared-types";

interface PhonePageProps {
  connected: boolean;
  contacts: ContactRecord[];
  activeCall: ActiveCallStatus | null;
  onRefreshContacts: () => void;
  onCallAction: (action: {
    type: "dial" | "answer" | "reject" | "end" | "mute" | "unmute" | "audio_route";
    number?: string;
    route?: CallAudioRoute;
  }) => void;
}

export function PhonePage({
  connected,
  contacts,
  activeCall,
  onRefreshContacts,
  onCallAction,
}: PhonePageProps) {
  const [dialInput, setDialInput] = useState("");
  const [search, setSearch] = useState("");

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

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div
        className="card"
        style={{
          borderColor: "rgba(245, 158, 11, 0.35)",
          background: "rgba(245, 158, 11, 0.08)",
          display: "flex",
          gap: 10,
          alignItems: "flex-start",
          fontSize: 12,
        }}
      >
        <AlertTriangle size={16} color="var(--amber)" style={{ flexShrink: 0, marginTop: 2 }} />
        <div>
          <strong>Cellular Call Audio Boundary (Unrooted Android + macOS):</strong> BridgeOS uses Android{" "}
          <span className="mono">TelecomManager</span> & <span className="mono">InCallService</span> for full SIM call
          signaling (dial, answer, reject, end, mute, audio-route selection). Android restricts third-party apps from
          capturing raw cellular uplink/downlink audio (<span className="mono">EX_SECURITY</span>), and macOS lacks a
          native Bluetooth Hands-Free (HF) client profile. For two-way audio on Mac, use a Bluetooth headset paired to
          Android or speakerphone audio route.
        </div>
      </div>

      {activeCall && activeCall.state !== "idle" && activeCall.state !== "disconnected" && (
        <div className="card" style={{ borderColor: "var(--accent)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div>
              <div style={{ fontSize: 12, color: "var(--accent)", fontWeight: 600 }}>
                {activeCall.state.replace("_", " ").toUpperCase()}
              </div>
              <div style={{ fontSize: 20, fontWeight: 700, marginTop: 2 }}>
                {activeCall.contactName || activeCall.number}
              </div>
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{activeCall.number}</div>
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
