import { useState } from "react";
import { ArrowUp, RefreshCw, Search, SquarePen } from "lucide-react";
import type { SmsMessage, SmsThread } from "@bridgeos/shared-types";

interface MessagesPageProps {
  connected: boolean;
  threads: SmsThread[];
  messagesByThread: Record<string, SmsMessage[]>;
  smsStatusNote?: string;
  onRefreshThreads: () => void;
  onLoadThread: (threadId: string) => void;
  onSendSms: (address: string, body: string) => void;
}

export function MessagesPage({
  connected,
  threads,
  messagesByThread,
  smsStatusNote,
  onRefreshThreads,
  onLoadThread,
  onSendSms,
}: MessagesPageProps) {
  const [selectedThreadId, setSelectedThreadId] = useState<string>("");
  const [newRecipient, setNewRecipient] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [draft, setDraft] = useState("");

  if (!connected) {
    return (
      <div className="card empty-state">
        Connect your Android phone first to view and send SMS conversations.
      </div>
    );
  }

  const activeThread = threads.find((t) => t.threadId === selectedThreadId);
  const messages = selectedThreadId ? (messagesByThread[selectedThreadId] ?? []) : [];

  const filteredThreads = threads.filter((t) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      (t.contactName ?? "").toLowerCase().includes(q) ||
      t.address.toLowerCase().includes(q) ||
      t.snippet.toLowerCase().includes(q)
    );
  });

  return (
    <div
      className="card"
      style={{
        display: "grid",
        gridTemplateColumns: "292px 1fr",
        padding: 0,
        overflow: "hidden",
        height: "calc(100vh - 108px)",
        minHeight: 460,
      }}
    >
      {/* Left Conversation Rail (Apple Messages Sidebar) */}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          borderRight: "1px solid var(--border-subtle)",
          background: "var(--bg-elevated)",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            padding: "12px 12px 8px",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
          }}
        >
          <span style={{ fontWeight: 700, fontSize: 14, letterSpacing: "-0.01em" }}>
            Messages ({threads.length})
          </span>
          <div style={{ display: "flex", gap: 4 }}>
            <button
              type="button"
              className="btn"
              style={{ padding: "4px 7px" }}
              title="New SMS"
              onClick={() => setSelectedThreadId("")}
            >
              <SquarePen size={13} />
            </button>
            <button
              type="button"
              className="btn"
              style={{ padding: "4px 7px" }}
              title="Refresh Conversations"
              onClick={onRefreshThreads}
            >
              <RefreshCw size={13} />
            </button>
          </div>
        </div>

        <div style={{ padding: "0 10px 10px" }}>
          <div style={{ position: "relative" }}>
            <Search size={12.5} style={{ position: "absolute", left: 10, top: 8, color: "var(--text-muted)" }} />
            <input
              className="input"
              style={{ paddingLeft: 28, fontSize: 12, borderRadius: 8 }}
              placeholder="Search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        <div style={{ overflowY: "auto", flex: 1, padding: "0 8px 10px", display: "flex", flexDirection: "column", gap: 2 }}>
          {filteredThreads.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--text-muted)", padding: 18, textAlign: "center", lineHeight: 1.45 }}>
              No SMS threads loaded. Grant SMS permissions on Android and click Refresh.
            </div>
          ) : (
            filteredThreads.map((t) => {
              const selected = selectedThreadId === t.threadId;
              const label = t.contactName || t.address;
              return (
                <button
                  key={t.threadId}
                  type="button"
                  onClick={() => {
                    setSelectedThreadId(t.threadId);
                    onLoadThread(t.threadId);
                  }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    padding: "8px 10px",
                    borderRadius: 9,
                    border: "none",
                    textAlign: "left",
                    cursor: "pointer",
                    fontFamily: "inherit",
                    background: selected ? "var(--apple-blue)" : "transparent",
                    color: selected ? "#ffffff" : "var(--text-primary)",
                    transition: "background 0.1s ease",
                  }}
                >
                  <div
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: "50%",
                      background: selected ? "rgba(255,255,255,0.22)" : "var(--apple-fill)",
                      color: selected ? "#ffffff" : "var(--text-secondary)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontWeight: 600,
                      fontSize: 13,
                      flexShrink: 0,
                    }}
                  >
                    {label.charAt(0).toUpperCase()}
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 6 }}>
                      <span
                        style={{
                          fontWeight: 600,
                          fontSize: 12.5,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {label}
                      </span>
                      <span
                        className="tabular"
                        style={{
                          fontSize: 10.5,
                          color: selected ? "rgba(255,255,255,0.8)" : "var(--text-muted)",
                          flexShrink: 0,
                        }}
                      >
                        {new Date(t.timestamp).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                      </span>
                    </div>
                    <div
                      style={{
                        fontSize: 11.5,
                        color: selected ? "rgba(255,255,255,0.85)" : "var(--text-muted)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        marginTop: 1,
                      }}
                    >
                      {t.snippet}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right Conversation Transcript Pane */}
      <div style={{ display: "flex", flexDirection: "column", overflow: "hidden", background: "var(--bg-surface)" }}>
        <div
          style={{
            height: 52,
            padding: "0 16px",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            background: "var(--bg-elevated)",
            flexShrink: 0,
          }}
        >
          {activeThread ? (
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <div
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: "50%",
                  background: "var(--apple-blue-tint)",
                  color: "var(--apple-blue)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontWeight: 600,
                  fontSize: 12,
                }}
              >
                {(activeThread.contactName || activeThread.address).charAt(0).toUpperCase()}
              </div>
              <div>
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                  {activeThread.contactName || activeThread.address}
                </div>
                <div className="mono tabular" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  {activeThread.address} · Android SMS
                </div>
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", alignItems: "center", gap: 8, width: "100%" }}>
              <span style={{ fontSize: 12.5, color: "var(--text-muted)", fontWeight: 500 }}>To:</span>
              <input
                style={{
                  flex: 1,
                  border: "none",
                  outline: "none",
                  background: "transparent",
                  fontSize: 13,
                  color: "var(--text-primary)",
                  fontFamily: "inherit",
                }}
                placeholder="New SMS recipient number (e.g. +91...)"
                value={newRecipient}
                onChange={(e) => setNewRecipient(e.target.value)}
              />
            </div>
          )}
        </div>

        <div
          style={{
            flex: 1,
            overflowY: "auto",
            padding: "16px 18px",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          {messages.length === 0 ? (
            <div className="empty-state" style={{ margin: "auto" }}>
              Select a conversation or enter a recipient number to send an SMS.
            </div>
          ) : (
            messages.map((m) => {
              const outgoing = m.direction === "outgoing";
              return (
                <div
                  key={m.id}
                  style={{
                    alignSelf: outgoing ? "flex-end" : "flex-start",
                    maxWidth: "72%",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: outgoing ? "flex-end" : "flex-start",
                  }}
                >
                  <div
                    style={{
                      padding: "8px 13px",
                      borderRadius: outgoing ? "16px 16px 4px 16px" : "16px 16px 16px 4px",
                      background: outgoing ? "var(--apple-blue)" : "var(--bg-elevated)",
                      border: outgoing ? "none" : "1px solid var(--border-subtle)",
                      color: outgoing ? "#ffffff" : "var(--text-primary)",
                      fontSize: 13,
                      lineHeight: 1.4,
                    }}
                  >
                    {m.body}
                  </div>
                  <div
                    className="tabular"
                    style={{
                      fontSize: 10,
                      color: "var(--text-muted)",
                      marginTop: 3,
                      paddingInline: 4,
                    }}
                  >
                    {new Date(m.timestamp).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                    {outgoing ? ` · ${m.status}` : ""}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {smsStatusNote && (
          <div style={{ fontSize: 11.5, color: "var(--text-secondary)", padding: "4px 18px" }}>
            {smsStatusNote}
          </div>
        )}

        <form
          style={{
            padding: "10px 14px",
            borderTop: "1px solid var(--border-subtle)",
            background: "var(--bg-elevated)",
          }}
          onSubmit={(e) => {
            e.preventDefault();
            const target = activeThread?.address || newRecipient.trim();
            if (!target || !draft.trim()) return;
            onSendSms(target, draft.trim());
            setDraft("");
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              borderRadius: 999,
              padding: "4px 5px 4px 14px",
            }}
          >
            <input
              style={{
                flex: 1,
                border: "none",
                outline: "none",
                background: "transparent",
                fontSize: 13,
                color: "var(--text-primary)",
                fontFamily: "inherit",
              }}
              placeholder="Text Message · SMS"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button
              type="submit"
              disabled={!draft.trim() || !(activeThread?.address || newRecipient.trim())}
              aria-label="Send SMS"
              style={{
                width: 28,
                height: 28,
                borderRadius: "50%",
                border: "none",
                background:
                  !draft.trim() || !(activeThread?.address || newRecipient.trim())
                    ? "var(--apple-fill)"
                    : "var(--apple-blue)",
                color: "#ffffff",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <ArrowUp size={15} />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
