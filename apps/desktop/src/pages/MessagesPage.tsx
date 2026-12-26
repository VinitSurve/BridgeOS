import { useState } from "react";
import { RefreshCw, Send } from "lucide-react";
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
  const [draft, setDraft] = useState("");

  if (!connected) {
    return <div className="card empty-state">Connect your Android phone to access SMS messages.</div>;
  }

  const activeThread = threads.find((t) => t.threadId === selectedThreadId);
  const messages = selectedThreadId ? (messagesByThread[selectedThreadId] ?? []) : [];

  return (
    <div style={{ display: "grid", gridTemplateColumns: "300px 1fr", gap: 14, height: "calc(100vh - 120px)" }}>
      <div className="card" style={{ display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
          <span style={{ fontWeight: 600, fontSize: 15 }}>Conversations</span>
          <button type="button" className="btn" onClick={onRefreshThreads}>
            <RefreshCw size={13} />
          </button>
        </div>
        <div style={{ overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: 4 }}>
          {threads.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--text-muted)", padding: 14, textAlign: "center" }}>
              No SMS threads loaded. Grant SMS permissions on Android and click Refresh.
            </div>
          ) : (
            threads.map((t) => (
              <button
                key={t.threadId}
                type="button"
                className={`nav-item ${selectedThreadId === t.threadId ? "active" : ""}`}
                style={{ flexDirection: "column", alignItems: "flex-start", gap: 2 }}
                onClick={() => {
                  setSelectedThreadId(t.threadId);
                  onLoadThread(t.threadId);
                }}
              >
                <div style={{ fontWeight: 600, fontSize: 13 }}>{t.contactName || t.address}</div>
                <div style={{ fontSize: 11, color: "var(--text-muted)", maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {t.snippet}
                </div>
              </button>
            ))
          )}
        </div>
      </div>

      <div className="card" style={{ display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <div style={{ borderBottom: "1px solid var(--border-subtle)", paddingBottom: 10, marginBottom: 10 }}>
          {activeThread ? (
            <div>
              <div style={{ fontWeight: 600, fontSize: 15 }}>
                {activeThread.contactName || activeThread.address}
              </div>
              <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                {activeThread.address}
              </div>
            </div>
          ) : (
            <input
              className="input"
              placeholder="New SMS recipient number (e.g. +91...)"
              value={newRecipient}
              onChange={(e) => setNewRecipient(e.target.value)}
            />
          )}
        </div>

        <div style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: 8, paddingRight: 4 }}>
          {messages.length === 0 ? (
            <div className="empty-state">Select a conversation or enter a recipient number to send an SMS.</div>
          ) : (
            messages.map((m) => (
              <div
                key={m.id}
                style={{
                  alignSelf: m.direction === "outgoing" ? "flex-end" : "flex-start",
                  maxWidth: "74%",
                  padding: "8px 12px",
                  borderRadius: 12,
                  background: m.direction === "outgoing" ? "var(--accent)" : "var(--bg-elevated)",
                  color: m.direction === "outgoing" ? "#fff" : "var(--text-primary)",
                  fontSize: 13,
                }}
              >
                <div>{m.body}</div>
                <div style={{ fontSize: 10, opacity: 0.75, marginTop: 4 }}>
                  {new Date(m.timestamp).toLocaleTimeString()} · {m.status}
                </div>
              </div>
            ))
          )}
        </div>

        {smsStatusNote && (
          <div style={{ fontSize: 12, color: "var(--text-secondary)", padding: "6px 0" }}>
            {smsStatusNote}
          </div>
        )}
        <form
          style={{ display: "flex", gap: 8, paddingTop: 10, borderTop: "1px solid var(--border-subtle)" }}
          onSubmit={(e) => {
            e.preventDefault();
            const target = activeThread?.address || newRecipient.trim();
            if (!target || !draft.trim()) return;
            onSendSms(target, draft.trim());
            setDraft("");
          }}
        >
          <input
            className="input"
            placeholder="Write SMS message..."
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={!draft.trim() || !(activeThread?.address || newRecipient.trim())}
          >
            <Send size={14} /> Send
          </button>
        </form>
      </div>
    </div>
  );
}
