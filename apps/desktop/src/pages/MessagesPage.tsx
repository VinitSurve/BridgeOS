import { useState } from "react";
import { ArrowUp, MessageSquare, RefreshCw, Search, SquarePen } from "lucide-react";
import type { SmsMessage, SmsThread } from "@bridgeos/shared-types";
import { EmptyStateCard, PageHeader } from "../components/ui/AppleUI";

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
      <>
        <PageHeader title="Messages" subtitle="SMS conversations synced with your Android device" />
        <EmptyStateCard
          icon={<MessageSquare size={34} />}
          title="Phone Not Connected"
          description="Connect your Android phone from Home to read and reply to SMS conversations."
        />
      </>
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
        gridTemplateColumns: "minmax(270px, 326px) 1fr",
        padding: 0,
        overflow: "hidden",
        height: "calc(100vh - 116px)",
        minHeight: 490,
      }}
    >
      {/* Left Conversation Rail */}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          borderRight: "1px solid var(--apple-sep)",
          background: "var(--bg-elevated)",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            padding: "16px 16px 10px",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
          }}
        >
          <span style={{ fontWeight: 700, fontSize: 19, letterSpacing: "-0.02em" }}>
            Messages ({threads.length})
          </span>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              className="btn"
              style={{ minHeight: 34, padding: "0 10px" }}
              title="New Message"
              onClick={() => setSelectedThreadId("")}
            >
              <SquarePen size={16} />
            </button>
            <button
              type="button"
              className="btn"
              style={{ minHeight: 34, padding: "0 10px" }}
              title="Refresh Conversations"
              onClick={onRefreshThreads}
            >
              <RefreshCw size={16} />
            </button>
          </div>
        </div>

        <div style={{ padding: "0 14px 12px" }}>
          <div style={{ position: "relative" }}>
            <Search size={15} style={{ position: "absolute", left: 12, top: 11, color: "var(--apple-label-3)" }} />
            <input
              className="input input-search"
              placeholder="Search messages…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        <div style={{ overflowY: "auto", flex: 1, padding: "0 10px 12px", display: "flex", flexDirection: "column", gap: 4 }}>
          {filteredThreads.length === 0 ? (
            <div style={{ fontSize: 14.5, color: "var(--apple-label-2)", padding: 24, textAlign: "center", lineHeight: 1.5 }}>
              No SMS conversations loaded. Grant SMS permissions on Android and refresh.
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
                    gap: 12,
                    padding: "11px 12px",
                    borderRadius: 11,
                    border: "none",
                    textAlign: "left",
                    cursor: "pointer",
                    fontFamily: "inherit",
                    background: selected ? "var(--apple-blue)" : "transparent",
                    color: selected ? "#ffffff" : "var(--apple-label)",
                    transition: "background 0.12s ease",
                  }}
                >
                  <div
                    style={{
                      width: 40,
                      height: 40,
                      borderRadius: "50%",
                      background: selected ? "rgba(255,255,255,0.24)" : "var(--apple-fill)",
                      color: selected ? "#ffffff" : "var(--apple-label)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontWeight: 600,
                      fontSize: 15.5,
                      flexShrink: 0,
                    }}
                  >
                    {label.charAt(0).toUpperCase()}
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
                      <span
                        style={{
                          fontWeight: 600,
                          fontSize: 15,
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
                          fontSize: 13,
                          color: selected ? "rgba(255,255,255,0.86)" : "var(--apple-label-2)",
                          flexShrink: 0,
                        }}
                      >
                        {new Date(t.timestamp).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                      </span>
                    </div>
                    <div
                      style={{
                        fontSize: 13.5,
                        color: selected ? "rgba(255,255,255,0.9)" : "var(--apple-label-2)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        marginTop: 2,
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
      <div style={{ display: "flex", flexDirection: "column", overflow: "hidden", background: "var(--apple-surface)" }}>
        <div
          style={{
            minHeight: 62,
            padding: "10px 20px",
            borderBottom: "1px solid var(--apple-sep)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            background: "var(--bg-elevated)",
            flexShrink: 0,
          }}
        >
          {activeThread ? (
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: "50%",
                  background: "var(--apple-blue-tint)",
                  color: "var(--apple-blue)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontWeight: 600,
                  fontSize: 15,
                }}
              >
                {(activeThread.contactName || activeThread.address).charAt(0).toUpperCase()}
              </div>
              <div>
                <div style={{ fontWeight: 600, fontSize: 16 }}>
                  {activeThread.contactName || activeThread.address}
                </div>
                <div className="tabular" style={{ fontSize: 13.5, color: "var(--apple-label-2)" }}>
                  {activeThread.address} · SMS
                </div>
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", alignItems: "center", gap: 10, width: "100%" }}>
              <span style={{ fontSize: 15, color: "var(--apple-label-2)", fontWeight: 500 }}>To:</span>
              <input
                style={{
                  flex: 1,
                  border: "none",
                  outline: "none",
                  background: "transparent",
                  fontSize: 15.5,
                  color: "var(--apple-label)",
                  fontFamily: "inherit",
                }}
                placeholder="Enter recipient phone number (e.g. +91…)"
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
            padding: "20px 22px",
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          {messages.length === 0 ? (
            <div className="empty-state" style={{ margin: "auto" }}>
              Select a conversation on the left or enter a recipient number above to send an SMS.
            </div>
          ) : (
            messages.map((m) => {
              const outgoing = m.direction === "outgoing";
              return (
                <div
                  key={m.id}
                  style={{
                    alignSelf: outgoing ? "flex-end" : "flex-start",
                    maxWidth: "74%",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: outgoing ? "flex-end" : "flex-start",
                  }}
                >
                  <div
                    style={{
                      padding: "11px 16px",
                      borderRadius: outgoing ? "18px 18px 5px 18px" : "18px 18px 18px 5px",
                      background: outgoing ? "var(--apple-blue)" : "var(--bg-elevated)",
                      border: outgoing ? "none" : "1px solid var(--apple-sep)",
                      color: outgoing ? "#ffffff" : "var(--apple-label)",
                      fontSize: 15.5,
                      lineHeight: 1.48,
                      wordBreak: "break-word",
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {m.body}
                  </div>
                  <div
                    className="tabular"
                    style={{
                      fontSize: 13,
                      color: "var(--apple-label-2)",
                      marginTop: 4,
                      paddingInline: 6,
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
          <div style={{ fontSize: 13.5, color: "var(--apple-label-2)", padding: "6px 22px" }}>
            {smsStatusNote}
          </div>
        )}

        <form
          style={{
            padding: "14px 18px",
            borderTop: "1px solid var(--apple-sep)",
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
              gap: 10,
              background: "var(--apple-surface)",
              border: "1px solid var(--apple-sep-strong)",
              borderRadius: 999,
              padding: "5px 6px 5px 18px",
            }}
          >
            <input
              style={{
                flex: 1,
                border: "none",
                outline: "none",
                background: "transparent",
                fontSize: 15.5,
                minHeight: 34,
                color: "var(--apple-label)",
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
                width: 34,
                height: 34,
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
              <ArrowUp size={17} />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
