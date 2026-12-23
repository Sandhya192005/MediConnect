"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { NOTIFICATION_EVENT } from "@/lib/notifications";
import { fmtTime } from "@/lib/types";
import Icon from "./Icons";

type Message = { id: number; from_lab: boolean; sender_name: string; body: string; created_at: string; read_at: string | null };
type Thread = { order: number; can_write: boolean; messages: Message[] };

/**
 * The chat between a patient and a lab about one order's tests (owner request 2026-12-23). The same box on both
 * sides: the patient on My Lab Orders, the lab on Test Orders. It refreshes on a live notification and every
 * 10 seconds while open. Only the order's patient and its lab can open it.
 */
export function LabChat({ orderId, side, other, tests, onRead }: {
  orderId: number; side: "patient" | "lab"; other: string; tests: string; onRead?: () => void;
}) {
  const base = side === "lab" ? `/api/lab/orders/${orderId}/messages/` : `/api/labs/orders/${orderId}/messages/`;
  const [thread, setThread] = useState<Thread | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const count = thread?.messages.length ?? 0;

  const load = useCallback(() => {
    api<Thread>(base).then((t) => { setThread(t); onRead?.(); }).catch((e) => setError(errorMessage(e)));
  }, [base, onRead]);
  useEffect(() => {
    load();
    const t = setInterval(load, 10000);
    window.addEventListener(NOTIFICATION_EVENT, load);
    return () => { clearInterval(t); window.removeEventListener(NOTIFICATION_EVENT, load); };
  }, [load]);
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [count]);

  // Delete chat (2026-12-23): only from this side's view; the other side keeps its copy.
  async function remove() {
    if (!window.confirm(`Delete this chat? It goes from your view only; ${other} keeps their copy.`)) return;
    setBusy(true);
    setError("");
    try {
      await api(base, { method: "DELETE" });
      load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError("");
    try {
      await api(base, { method: "POST", body: JSON.stringify({ body: text }) });
      setText("");
      load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const mine = (m: Message) => (side === "lab") === m.from_lab;
  let lastDay = "";
  return (
    <section aria-label={`Chat with ${other}`} className="overflow-hidden rounded-xl ring-1 ring-slate-200">
      <div className="flex items-center gap-2 bg-[#00295c] px-4 py-2.5 text-white">
        <Icon name="chat" className="h-4 w-4" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-[650]">Chat with {other}</p>
          <p className="truncate text-[11px] text-blue-100">About: {tests}</p>
        </div>
        {count > 0 && (
          <button type="button" onClick={remove} disabled={busy}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium text-blue-100 ring-1 ring-white/30 hover:bg-white/10 hover:text-white">
            <Icon name="close" className="h-3 w-3" /> Delete chat
          </button>
        )}
      </div>
      <div role="log" aria-label="Conversation" className="max-h-80 min-h-32 space-y-2 overflow-y-auto bg-[#f3f6fb] px-3 py-3">
        {thread === null ? (
          <p className="text-center text-xs text-slate-400">Loading…</p>
        ) : thread.messages.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">
            {side === "patient"
              ? "Ask the lab about these tests: preparation, timing, home collection or your report."
              : "Message the patient about these tests: preparation, timing or their sample."}
          </p>
        ) : (
          thread.messages.map((m) => {
            const day = new Date(m.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
            const showDay = day !== lastDay;
            lastDay = day;
            return (
              <div key={m.id}>
                {showDay && <p className="my-1 text-center text-[11px] text-slate-400">{day}</p>}
                <div className={`flex ${mine(m) ? "justify-end" : "justify-start"}`}>
                  <div data-testid="chat-message"
                       className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm shadow-sm ${mine(m) ? "rounded-br-md bg-[#1f4f9e] text-white" : "rounded-bl-md bg-white text-slate-800"}`}>
                    {!mine(m) && <p className="text-[11px] font-[650] text-[#1f4f9e]">{m.sender_name}</p>}
                    <p className="whitespace-pre-wrap break-words">{m.body}</p>
                    <p className={`mt-0.5 text-right text-[10px] ${mine(m) ? "text-blue-100" : "text-slate-400"}`}>
                      {fmtTime(m.created_at)}{mine(m) && (m.read_at ? " · Seen" : " · Sent")}
                    </p>
                  </div>
                </div>
              </div>
            );
          })
        )}
        <div ref={end} />
      </div>
      {thread && !thread.can_write ? (
        <p className="border-t border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-500">This order was cancelled, so its chat is closed.</p>
      ) : (
        <form onSubmit={send} className="flex items-end gap-2 border-t border-slate-200 bg-white p-2.5">
          <textarea className="input min-h-10 flex-1 resize-none rounded-xl py-2" rows={1} maxLength={1000} aria-label="Message"
                    placeholder="Type a message" value={text} onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
          <button className="btn-solid rounded-xl px-4 py-2 text-sm" disabled={busy || !text.trim()}>{busy ? "Sending…" : "Send"}</button>
        </form>
      )}
      {error && <p role="alert" className="bg-white px-4 pb-2 text-sm text-red-600">{error}</p>}
    </section>
  );
}

/** Unread chat messages per order for the patient or the lab ({orderId: count}), refreshed on live notifications. */
export function useChatUnread(side: "patient" | "lab") {
  const [unread, setUnread] = useState<Record<string, number>>({});
  const load = useCallback(() => {
    api<Record<string, number>>(side === "lab" ? "/api/lab/chat-unread/" : "/api/labs/chat-unread/").then(setUnread).catch(() => {});
  }, [side]);
  useEffect(() => {
    load();
    window.addEventListener(NOTIFICATION_EVENT, load);
    return () => window.removeEventListener(NOTIFICATION_EVENT, load);
  }, [load]);
  return { unread, reload: load };
}

/** The "Chat" button with its unread count. */
export function ChatButton({ open, unread, onClick, label }: { open: boolean; unread: number; onClick: () => void; label: string }) {
  return (
    <button type="button" onClick={onClick} aria-expanded={open} aria-label={`${open ? "Hide chat" : "Chat"}: ${label}${unread ? ` (${unread} new)` : ""}`}
            className={`relative inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ring-1 ${open ? "bg-[#1f4f9e] text-white ring-[#1f4f9e]" : "bg-white text-[#1f4f9e] ring-blue-200 hover:bg-blue-50"}`}>
      <Icon name="chat" className="h-3.5 w-3.5" /> {open ? "Hide chat" : "Chat"}
      {unread > 0 && (
        <span data-testid="chat-unread" className="ml-0.5 rounded-full bg-red-600 px-1.5 text-[10px] font-[650] leading-4 text-white">{unread}</span>
      )}
    </button>
  );
}
