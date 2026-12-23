"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { EmptyState } from "@/components/DashboardShell";
import Icon from "@/components/Icons";
import ListSearch from "@/components/ListSearch";
import PageHeader from "@/components/PageHeader";
import RoleGuard from "@/components/RoleGuard";
import { api, errorMessage } from "@/lib/api";
import { highlightNext } from "@/lib/highlight";
import { NOTIFICATION_EVENT, useNotifications, type Notification } from "@/lib/notifications";

/**
 * Notifications (owner request 2026-12-17): every notification of the signed-in user, the same page for every
 * role, in the sidebar. Filters: All / Recent (last 7 days) / Past (older), one day, and a search (2026-12-22). Opening one marks it read
 * and goes to its page with the item outlined, like the bell.
 */

type When = "" | "recent" | "past";
type Page = { unread: number; total: number; results: Notification[] };

const WHEN: [When, string][] = [["", "All"], ["recent", "Recent"], ["past", "Past"]];
const PAGE = 30;

/** "Today", "Yesterday", or "Mon, 15 Dec 2026" for a day heading. */
function dayLabel(iso: string) {
  const d = new Date(iso);
  const key = (x: Date) => x.toDateString();
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (key(d) === key(today)) return "Today";
  if (key(d) === key(yesterday)) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

function Notifications() {
  const router = useRouter();
  const bell = useNotifications(); // keeps the bell's list and unread count in step with this page
  const [when, setWhen] = useState<When>("");
  const [date, setDate] = useState("");
  const [typed, setTyped] = useState(""); // the search box
  const [q, setQ] = useState(""); // what is searched: the box after a short pause in typing
  useEffect(() => {
    const t = setTimeout(() => setQ(typed.trim()), 300);
    return () => clearTimeout(t);
  }, [typed]);
  const [items, setItems] = useState<Notification[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const search = q;
  const query = useCallback((offset: number) => {
    const q = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
    if (when) q.set("when", when);
    if (date) q.set("date", date);
    if (search) q.set("q", search);
    return api<Page>(`/api/notifications/?${q}`);
  }, [when, date, search]);

  const load = useCallback(() => {
    setError("");
    query(0)
      .then((r) => { setItems(r.results); setTotal(r.total); })
      .catch((e) => setError(errorMessage(e)));
  }, [query]);

  useEffect(load, [load]);
  // A new notification arrives live: show it at once.
  useEffect(() => {
    window.addEventListener(NOTIFICATION_EVENT, load);
    return () => window.removeEventListener(NOTIFICATION_EVENT, load);
  }, [load]);

  async function more() {
    setBusy(true);
    try {
      const r = await query(items?.length ?? 0);
      setItems((prev) => [...(prev ?? []), ...r.results]);
      setTotal(r.total);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function run(action: () => Promise<void>) {
    setError("");
    try {
      await action();
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function open(n: Notification) {
    if (!n.is_read) await bell.markRead(n.id).catch(() => {});
    if (n.link) {
      highlightNext(n.link); // its page outlines the item (#kind-id)
      router.push(n.link);
    } else {
      load();
    }
  }

  const filtered = Boolean(when || date || q);
  const groups: [string, Notification[]][] = [];
  for (const n of items ?? []) {
    const label = dayLabel(n.created_at);
    const last = groups[groups.length - 1];
    if (last && last[0] === label) last[1].push(n);
    else groups.push([label, [n]]);
  }

  return (
    <>
      <PageHeader icon="bell" title="Notifications"
                  subtitle="Everything MediConnect told you: bookings, requests, reports, connections and messages. Open one to go to it." />

      <div className="dash-card mb-6 flex flex-wrap items-end justify-between gap-4 p-4">
        <div className="w-full">
          <ListSearch value={typed} onChange={setTyped} label="Search notifications"
                      placeholder="Search by name, doctor, hospital, patient ID, bill number or any word" />
        </div>
        <div className="flex flex-wrap items-end gap-4">
          <div role="group" aria-label="Show" className="inline-flex rounded-xl bg-white p-1 ring-1 ring-slate-200">
            {WHEN.map(([v, label]) => (
              <button key={label} onClick={() => setWhen(v)} aria-pressed={when === v}
                      title={v === "recent" ? "The last 7 days" : v === "past" ? "Older than 7 days" : "Every notification"}
                      className={`rounded-lg px-3 py-1.5 text-sm ${when === v ? "bg-teal-600 font-[650] text-white" : "text-slate-600 hover:bg-slate-100"}`}>
                {label}
              </button>
            ))}
          </div>
          <label className="text-sm text-slate-600">
            <span className="mb-1 block text-xs font-medium text-slate-500">Date</span>
            <span className="flex items-center gap-2">
              <input type="date" className="input w-44" value={date} max={new Date().toLocaleDateString("en-CA")}
                     onChange={(e) => setDate(e.target.value)} aria-label="Date" />
              {date && (
                <button onClick={() => setDate("")} className="btn-ghost px-3 py-1.5 text-xs">Clear date</button>
              )}
            </span>
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          {bell.unread > 0 && (
            <button onClick={() => run(bell.markAllRead)} className="btn-outline px-4 py-2 text-sm">
              Mark all read ({bell.unread})
            </button>
          )}
          {(items?.length ?? 0) > 0 && !filtered && (
            <button onClick={() => window.confirm("Delete all your notifications?") && run(bell.clearAll)}
                    className="btn-ghost px-4 py-2 text-sm text-red-600 hover:bg-red-50">
              Clear all
            </button>
          )}
        </div>
      </div>

      {error && <p role="alert" className="mb-4 rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}

      {items === null ? (
        !error && <p className="text-sm text-slate-500">Loading…</p>
      ) : items.length === 0 ? (
        <EmptyState icon="bell"
                    title={filtered ? "No notifications match" : "No notifications yet"}
                    text={filtered ? (q ? `Nothing matches "${q}". Try another word, date, or show All.` : "Try another date, or show All.") : "When something happens, you'll see it here and on the bell."} />
      ) : (
        <div className="space-y-6">
          <p className="text-sm text-slate-500" aria-live="polite">
            Showing {items.length} of {total}{filtered ? " matching" : ""}
          </p>
          {groups.map(([label, list]) => (
            <section key={label} aria-label={label} className="dash-card p-0">
              <h2 className="border-b border-slate-100 px-5 py-3 text-sm font-[650] text-[#00295c]">{label}</h2>
              <ul>
                {list.map((n) => (
                  <li key={n.id} id={`notification-${n.id}`} aria-label={n.title}
                      className={`group flex items-start gap-2 border-b border-slate-50 last:border-0 ${n.is_read ? "" : "bg-teal-50/60"}`}>
                    <button onClick={() => open(n)} className="flex min-w-0 flex-1 gap-3 px-5 py-3.5 text-left hover:bg-slate-50">
                      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.is_read ? "bg-transparent" : "bg-teal-600"}`}
                            title={n.is_read ? undefined : "Unread"} />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                          <span className="text-sm font-[650] text-[#00295c]">{n.title}</span>
                          <span className="text-xs text-slate-400">{timeOf(n.created_at)}</span>
                        </span>
                        <span className="block text-sm text-slate-600">{n.message}</span>
                        {n.link && <span className="mt-1 inline-block text-xs font-medium text-teal-700">Open →</span>}
                      </span>
                    </button>
                    <button onClick={() => run(() => bell.remove(n.id))} aria-label={`Delete notification: ${n.title}`} title="Delete"
                            className="m-2.5 shrink-0 rounded-lg p-1.5 text-slate-400 transition hover:bg-red-50 hover:text-red-600 focus:opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
                      <Icon name="close" className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {items.length < total && (
            <div className="text-center">
              <button onClick={more} disabled={busy} className="btn-outline px-5 py-2 text-sm">
                {busy ? "Loading…" : `Load more (${total - items.length} more)`}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

export default function NotificationsPage() {
  return (
    <RoleGuard>
      <Notifications />
    </RoleGuard>
  );
}
