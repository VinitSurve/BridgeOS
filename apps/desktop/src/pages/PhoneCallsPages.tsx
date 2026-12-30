import { useEffect, useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Bluetooth,
  Delete,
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
  CallAudioBridgeStatus,
  CallAudioRoute,
  CallLogEntry,
  ContactRecord,
  ContactSyncStatus,
  TransportMode,
} from "@bridgeos/shared-types";
import {
  DisclosureSection,
  EmptyStateCard,
  GroupedList,
  GroupedRow,
  PageHeader,
  SegmentedControl,
} from "../components/ui/AppleUI";

interface PhonePageProps {
  connected: boolean;
  transportMode: TransportMode;
  contacts: ContactRecord[];
  contactSyncStatus?: ContactSyncStatus | null;
  activeCall: ActiveCallStatus | null;
  callAudioBridge?: CallAudioBridgeStatus | null;
  callActionFeedback?: string;
  voipActive: boolean;
  onRefreshContacts: () => void;
  onRefreshCallStatus: () => void;
  onToggleVoip: (enable: boolean) => void;
  onCallAudioAction?: (action: "start_passive" | "start_duplex" | "stop") => void;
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
  contactSyncStatus,
  activeCall,
  callAudioBridge,
  callActionFeedback,
  voipActive,
  onRefreshContacts,
  onRefreshCallStatus,
  onToggleVoip,
  onCallAudioAction,
  onCallAction,
}: PhonePageProps) {
  const [dialInput, setDialInput] = useState("");
  const [search, setSearch] = useState("");
  const [sourceFilter, setSourceFilter] = useState<string>("all");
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
      <>
        <PageHeader title="Phone" subtitle="Place and manage cellular calls using your Android SIM" />
        <EmptyStateCard
          icon={<Phone size={34} />}
          title="Phone Not Connected"
          description="Connect your Android phone from Home to access your contacts and place calls."
        />
      </>
    );
  }

  const sourceOptions = Array.from(
    new Set(contacts.map((c) => c.sourceLabel).filter((s): s is string => Boolean(s))),
  ).sort();

  const contactRank = (c: ContactRecord) =>
    c.displayName === "Unnamed Contact" ? 2 : c.phoneNumbers.length === 0 ? 1 : 0;
  const filteredContacts = [...contacts]
    .sort((a, b) => contactRank(a) - contactRank(b) || a.displayName.localeCompare(b.displayName))
    .filter((c) => {
    const matchesSource = sourceFilter === "all" || c.sourceLabel === sourceFilter;
    if (!matchesSource) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      c.displayName.toLowerCase().includes(q) ||
      c.phoneNumbers.some((p) => p.number.includes(search)) ||
      (c.emails ?? []).some((em) => em.toLowerCase().includes(q))
    );
  });

  const syncSubtitle =
    contactSyncStatus?.state === "error"
      ? `Sync error: ${contactSyncStatus.error ?? "Permission denied"}`
      : contactSyncStatus?.state === "syncing"
        ? `Syncing ${contactSyncStatus.received} of ${contactSyncStatus.totalFound} contacts (${contactSyncStatus.batchesReceived}/${contactSyncStatus.totalBatches} batches)…`
        : `${contacts.length} synced contacts${contactSyncStatus && contactSyncStatus.totalFound > contacts.length ? ` of ${contactSyncStatus.totalFound}` : ""}`;

  const isWebRtc = transportMode === "webrtc_direct" || transportMode === "webrtc_turn";

  return (
    <>
      <PageHeader
        title="Phone"
        subtitle={syncSubtitle}
        action={
          <button type="button" className="btn" onClick={onRefreshContacts}>
            <RefreshCw size={15} /> Sync Contacts
          </button>
        }
      />

      {activeCall && activeCall.state !== "idle" && activeCall.state !== "disconnected" && (
        <div
          className="card"
          style={{
            background: "linear-gradient(145deg, rgba(40, 205, 65, 0.16), rgba(0, 122, 255, 0.12))",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 16 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
              <div
                style={{
                  width: 52,
                  height: 52,
                  borderRadius: "50%",
                  background: "var(--apple-green)",
                  color: "#fff",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontWeight: 700,
                  fontSize: 20,
                }}
              >
                {(activeCall.contactName || activeCall.number || "C").charAt(0).toUpperCase()}
              </div>
              <div>
                <div className="tabular" style={{ fontSize: 13, fontWeight: 700, color: "var(--apple-green-text)", textTransform: "uppercase" }}>
                  {activeCall.state.replace("_", " ")}
                  {activeCall.state === "active"
                    ? ` · ${formatDuration(activeCall.connectedAt ?? activeCall.startedAt)}`
                    : ""}
                </div>
                <div style={{ fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em" }}>
                  {activeCall.contactName || activeCall.number || "Cellular Call"}
                </div>
                <div style={{ fontSize: 14, color: "var(--apple-label-2)" }}>
                  {activeCall.number} · Audio via {activeCall.audioRoute}
                </div>
              </div>
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {activeCall.state === "ringing_incoming" ? (
                <>
                  <button type="button" className="btn btn-green btn-lg" onClick={() => onCallAction({ type: "answer" })}>
                    <PhoneIncoming size={16} /> Answer
                  </button>
                  <button type="button" className="btn btn-danger btn-lg" onClick={() => onCallAction({ type: "reject" })}>
                    <PhoneOff size={16} /> Reject
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => onCallAction({ type: activeCall.isMuted ? "unmute" : "mute" })}
                  >
                    {activeCall.isMuted ? <MicOff size={16} /> : <Mic size={16} />}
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
                    <Volume2 size={16} />
                    {activeCall.audioRoute === "speaker" ? "Earpiece" : "Speaker"}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => onCallAction({ type: "audio_route", route: "bluetooth" })}
                  >
                    <Bluetooth size={16} /> Bluetooth
                  </button>
                  <button type="button" className="btn btn-danger" onClick={() => onCallAction({ type: "end" })}>
                    <PhoneOff size={16} /> End Call
                  </button>
                </>
              )}
            </div>
          </div>

          {onCallAudioAction && (
            <div
              style={{
                marginTop: 14,
                paddingTop: 14,
                borderTop: "1px solid var(--apple-sep)",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 10,
              }}
            >
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <span className="pill ok">Cellular Call Connected</span>
                <span className={`pill ${callAudioBridge?.state === "active" ? "ok" : ""}`}>
                  {callAudioBridge?.state === "active" ? "Audio Bridge Connected" : "Audio Bridge Disconnected"}
                </span>
                {callAudioBridge?.speakerReceiving && <span className="pill accent">Speaker Receiving</span>}
                {callAudioBridge?.micTransmitting && <span className="pill warn">Mic Transmitting</span>}
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {callAudioBridge?.state !== "active" ? (
                  <>
                    <button type="button" className="btn" onClick={() => onCallAudioAction("start_passive")}>
                      <Volume2 size={15} /> Listen on Mac
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => {
                        if (window.confirm("Enable Mac microphone transmission into this active cellular call? (Experimental UID 2000 mode)")) {
                          onCallAudioAction("start_duplex");
                        }
                      }}
                    >
                      <Mic size={15} /> Enable Mac Mic
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn btn-danger" onClick={() => onCallAudioAction("stop")}>
                    <PhoneOff size={15} /> Disconnect Audio Bridge
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {callActionFeedback && (
        <div className="card" style={{ padding: "12px 18px", fontSize: 14.5, color: "var(--apple-label-2)" }}>
          {callActionFeedback}
        </div>
      )}

      <div className="phone-layout">
        {/* Tactile Apple Keypad */}
        <div className="card phone-dialer-card">
          <input
            className="tabular phone-number-display"
            placeholder="Enter phone number"
            value={dialInput}
            onChange={(e) => setDialInput(e.target.value)}
            aria-label="Phone number"
          />

          <div className="phone-keypad" role="group" aria-label="Dialpad">
            {KEYPAD_KEYS.map(({ digit, sub }) => (
              <button
                key={digit}
                type="button"
                className="phone-key"
                onClick={() => setDialInput((prev) => prev + digit)}
              >
                <span className="tabular phone-key-digit">{digit}</span>
                <span className="phone-key-sub">{sub}</span>
              </button>
            ))}
          </div>

          <div className="phone-dialer-actions">
            <div />
            <button
              type="button"
              className="btn btn-green btn-lg btn-pill"
              style={{ width: "100%", justifyContent: "center" }}
              disabled={!dialInput.trim()}
              onClick={() => onCallAction({ type: "dial", number: dialInput.trim() })}
            >
              <Phone size={16} /> Call
            </button>
            <button
              type="button"
              className="btn"
              style={{ width: 44, height: 44, padding: 0, borderRadius: "50%", justifyContent: "center" }}
              disabled={!dialInput}
              onClick={() => setDialInput((prev) => prev.slice(0, -1))}
              title="Backspace"
              aria-label="Backspace"
            >
              <Delete size={17} />
            </button>
          </div>
        </div>

        {/* Readable Contacts List */}
        <div className="card phone-contacts-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 10 }}>
            <span style={{ fontWeight: 600, fontSize: 17 }}>
              Contacts ({filteredContacts.length}{sourceFilter !== "all" ? ` / ${contacts.length}` : ""})
            </span>
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              {sourceOptions.length > 0 && (
                <select
                  className="input"
                  style={{ height: 32, padding: "0 8px", fontSize: 13, width: "auto", maxWidth: 165 }}
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value)}
                  aria-label="Contact account source"
                >
                  <option value="all">All ({contacts.length})</option>
                  {sourceOptions.map((src) => (
                    <option key={src} value={src}>
                      {src} ({contacts.filter((c) => c.sourceLabel === src).length})
                    </option>
                  ))}
                </select>
              )}
              <button type="button" className="btn" onClick={onRefreshContacts}>
                <RefreshCw size={14} /> Sync
              </button>
            </div>
          </div>
          {contactSyncStatus?.state === "error" && (
            <div style={{ fontSize: 13, color: "var(--apple-red)", marginBottom: 10 }}>
              {contactSyncStatus.error || "Contacts permission required on Android."}
            </div>
          )}
          <div style={{ position: "relative", marginBottom: 12 }}>
            <Search size={15} style={{ position: "absolute", left: 12, top: 11, color: "var(--apple-label-3)" }} />
            <input
              className="input input-search"
              placeholder="Search contacts…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div style={{ overflowY: "auto", flex: 1 }}>
            {filteredContacts.length === 0 ? (
              <div style={{ fontSize: 14.5, color: "var(--apple-label-2)", padding: 28, textAlign: "center" }}>
                No matching contacts. Ensure Contacts permission is enabled on Android and click Sync.
              </div>
            ) : (
              <GroupedList style={{ background: "var(--bg-elevated)", boxShadow: "none" }}>
                {filteredContacts.map((c) => (
                  <GroupedRow key={c.id} hover>
                    <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
                      <div
                        style={{
                          width: 38,
                          height: 38,
                          borderRadius: "50%",
                          background: "var(--apple-fill)",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontWeight: 600,
                          fontSize: 15,
                          color: "var(--apple-label)",
                          flexShrink: 0,
                        }}
                      >
                        {c.displayName.charAt(0).toUpperCase()}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 600, fontSize: 15.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {c.displayName}
                        </div>
                        <div className="tabular" style={{ fontSize: 13.5, color: "var(--apple-label-2)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {c.phoneNumbers.length > 0
                            ? `${c.phoneNumbers[0]!.number}${c.phoneNumbers.length > 1 ? ` (+${c.phoneNumbers.length - 1})` : ""}`
                            : c.emails?.[0] ?? "No number"}
                          {c.sourceLabel ? ` · ${c.sourceLabel}` : ""}
                        </div>
                      </div>
                    </div>
                    {c.phoneNumbers[0] && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => onCallAction({ type: "dial", number: c.phoneNumbers[0]!.number })}
                      >
                        <Phone size={15} /> Call
                      </button>
                    )}
                  </GroupedRow>
                ))}
              </GroupedList>
            )}
          </div>
        </div>
      </div>

      {/* Collapsible Cellular Audio Boundary & P2P VoIP */}
      <DisclosureSection
        title="Voice Options & Platform Call Limits"
        subtitle={voipActive ? "P2P VoIP Audio Active" : "Cellular SIM calling & WebRTC peer audio"}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span className="apple-icon-badge" style={{ background: "var(--apple-blue)" }}>
                <Radio size={17} />
              </span>
              <div>
                <div style={{ fontWeight: 600, fontSize: 15.5 }}>
                  BridgeOS Peer-to-Peer VoIP Audio
                </div>
                <div style={{ fontSize: 14, color: "var(--apple-label-2)" }}>
                  Two-way Mac ↔ Android app microphone & speaker stream over remote WebRTC (separate from carrier SIM calls).
                </div>
              </div>
            </div>
            <button
              type="button"
              className={`btn ${voipActive ? "btn-danger" : "btn-primary"}`}
              disabled={!isWebRtc}
              onClick={() => onToggleVoip(!voipActive)}
            >
              {voipActive ? "Stop VoIP Audio" : isWebRtc ? "Start VoIP Audio" : "Requires Remote WebRTC"}
            </button>
          </div>

          <div
            style={{
              padding: "12px 14px",
              borderRadius: 10,
              background: "var(--bg-elevated)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <div style={{ fontSize: 14, color: "var(--apple-label-2)", flex: 1 }}>
              <strong>Carrier Audio Note:</strong>{" "}
              {activeCall?.dialerRoleHeld
                ? "BridgeOS Default Dialer active."
                : "Companion Telecom Fallback controls answer, reject, end, mute, and speakerphone."}{" "}
              {activeCall?.cellularAudioNote ||
                "Android restricts third-party raw carrier VOICE_CALL audio capture, and macOS lacks public HFP-HF APIs."}
            </div>
            <button type="button" className="btn" onClick={onRefreshCallStatus}>
              <RefreshCw size={14} /> Sync Call State
            </button>
          </div>
        </div>
      </DisclosureSection>
    </>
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
  const [search, setSearch] = useState("");

  if (!connected) {
    return (
      <>
        <PageHeader title="Calls" subtitle="Recent call history synced from your phone" />
        <EmptyStateCard
          icon={<Phone size={34} />}
          title="Phone Not Connected"
          description="Connect your Android phone from Home to view your recent calls."
        />
      </>
    );
  }

  const visibleLogs = callLogs.filter((c) => {
    const matchesDir = filter === "all" || c.direction.toLowerCase() === filter;
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      (c.contactName ?? "").toLowerCase().includes(q) ||
      c.number.toLowerCase().includes(q);
    return matchesDir && matchesSearch;
  });

  const renderDirectionIcon = (direction: string) => {
    const dir = direction.toLowerCase();
    if (dir === "missed") return <PhoneMissed size={17} color="var(--apple-red)" />;
    if (dir === "incoming") return <ArrowDownLeft size={17} color="var(--apple-green-text)" />;
    return <ArrowUpRight size={17} color="var(--apple-blue)" />;
  };

  return (
    <>
      <PageHeader
        title="Calls"
        subtitle={`${visibleLogs.length} recent ${visibleLogs.length === 1 ? "call" : "calls"}`}
        action={
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <div style={{ position: "relative", width: 220 }}>
              <Search size={15} style={{ position: "absolute", left: 12, top: 11, color: "var(--apple-label-3)" }} />
              <input
                className="input input-search"
                placeholder="Search calls…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <SegmentedControl
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: "All" },
                { value: "missed", label: "Missed" },
                { value: "incoming", label: "Incoming" },
                { value: "outgoing", label: "Outgoing" },
              ]}
            />
            <button type="button" className="btn" onClick={onRefreshLogs}>
              <RefreshCw size={15} /> Refresh
            </button>
          </div>
        }
      />

      {visibleLogs.length === 0 ? (
        <EmptyStateCard
          icon={<PhoneMissed size={34} />}
          title="No Matching Calls"
          description="No recent calls match this filter. Grant Call Log permission on Android and refresh if empty."
        />
      ) : (
        <GroupedList>
          {visibleLogs.map((entry) => {
            const isMissed = entry.direction.toLowerCase() === "missed";
            return (
              <GroupedRow key={entry.id} hover>
                <div style={{ display: "flex", alignItems: "center", gap: 14, minWidth: 0 }}>
                  <div
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: "50%",
                      background: "var(--bg-elevated)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    {renderDirectionIcon(entry.direction)}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontWeight: 600,
                        fontSize: 16,
                        color: isMissed ? "var(--apple-red)" : "var(--apple-label)",
                      }}
                    >
                      {entry.contactName || entry.number}
                    </div>
                    <div className="tabular" style={{ fontSize: 13.5, color: "var(--apple-label-2)", marginTop: 2 }}>
                      {entry.direction.charAt(0).toUpperCase() + entry.direction.slice(1).toLowerCase()}
                      {" · "}
                      {entry.durationSec}s
                      {" · "}
                      {new Date(entry.timestamp).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
                    </div>
                  </div>
                </div>
                <button type="button" className="btn" onClick={() => onDialNumber(entry.number)}>
                  <Phone size={15} /> Call Back
                </button>
              </GroupedRow>
            );
          })}
        </GroupedList>
      )}
    </>
  );
}
