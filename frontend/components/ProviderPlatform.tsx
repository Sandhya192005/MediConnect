"use client";

import { useCallback, useEffect, useState } from "react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { fmtDate, timeAgo, type ConnectedProvider, type ProviderConnectionRequest, type ProviderKind } from "@/lib/types";
import { EmptyState, IconTile, Panel, SkeletonRows } from "./DashboardShell";
import RoleGuard from "./RoleGuard";
import { useAuth } from "@/lib/auth";

/** The platform admin's view of lab and pharmacy connections (2026-11-30), next to the hospital requests. */
const ICON: Record<ProviderKind, string> = { lab: "flask", pharmacy: "pill" };

export function ProviderRequests({ show }: { show: "pending" | "" }) {
  const [items, setItems] = useState<ProviderConnectionRequest[] | null>(null);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api<ProviderConnectionRequest[]>(`/api/platform/provider-requests/${show ? `?status=${show}` : ""}`)
      .then(setItems)
      .catch((e) => setError(errorMessage(e)));
  }, [show]);
  useEffect(load, [load]);

  async function decide(r: ProviderConnectionRequest, action: "approve" | "decline") {
    setBusy(r.id);
    setError("");
    try {
      await api(`/api/platform/provider-requests/${r.id}/${action}/`, { method: "POST", body: JSON.stringify({ note: notes[r.id] ?? "" }) });
      load();
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        setError(`The request from ${r.provider_name} no longer exists. The list has been refreshed.`);
        load();
      } else {
        setError(errorMessage(e));
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <Panel title={`Labs and pharmacies${items ? ` (${items.length})` : ""}`}>
      {error && <p role="alert" className="mb-4 rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
      {items === null ? (
        <SkeletonRows rows={2} />
      ) : items.length === 0 ? (
        <EmptyState icon="check" title={show ? "No labs or pharmacies waiting" : "No requests yet"}
                    text="Labs and pharmacies ask from their dashboard after signing up." />
      ) : (
        <ul className="space-y-4">
          {items.map((r) => (
            <li key={r.id} aria-label={r.provider_name} className="rounded-xl border border-slate-100 p-4">
              <div className="flex flex-wrap items-start gap-3">
                <IconTile icon={ICON[r.provider_kind]} size="sm"
                          tone={r.status === "approved" ? "teal" : r.status === "declined" || r.status === "disconnected" ? "rose" : "indigo"} />
                <div className="min-w-0 flex-1">
                  <p className="font-[650] text-[#00295c]">
                    {r.provider_name} <span className="font-normal text-slate-500">· {r.provider_kind === "lab" ? "Lab" : "Pharmacy"} · {r.provider_city}</span>
                  </p>
                  <p className="text-sm text-slate-600">{r.provider_address} · {r.provider_phone}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    Asked {timeAgo(r.created_at)} by {r.requested_by_email ?? "a deleted account"} · {r.staff_count} employee
                    {r.staff_count === 1 ? "" : "s"} on record{r.hospital_name && ` · part of ${r.hospital_name}`}
                  </p>
                  {r.message && <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">&ldquo;{r.message}&rdquo;</p>}
                  {r.status !== "pending" && (
                    <p className="mt-2 text-sm text-slate-600">
                      <span className="font-[650]">{r.status_label}</span>
                      {r.decided_at && ` on ${fmtDate(r.decided_at)}`}
                      {r.admin_note && `: ${r.admin_note}`}
                    </p>
                  )}
                </div>
              </div>
              {r.status === "pending" && (
                <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                  <input className="input flex-1" maxLength={500} aria-label={`Note to ${r.provider_name}`}
                         placeholder="Note to them (needed when declining)"
                         value={notes[r.id] ?? ""} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} />
                  <button onClick={() => decide(r, "approve")} disabled={busy === r.id} className="btn-solid px-4 py-2">Approve</button>
                  <button onClick={() => decide(r, "decline")} disabled={busy === r.id}
                          className="btn border border-red-200 bg-white px-4 py-2 text-red-700 hover:bg-red-50">Decline</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** Connected labs and pharmacies, with Disconnect (a reason is needed). */
export function ConnectedProvidersPage() {
  const { user } = useAuth();
  const [kind, setKind] = useState<ProviderKind | "">("");
  const [q, setQ] = useState("");
  const [items, setItems] = useState<ConnectedProvider[] | null>(null);
  const [closing, setClosing] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    const params = new URLSearchParams({ ...(kind && { kind }), ...(q.trim() && { q: q.trim() }) });
    api<ConnectedProvider[]>(`/api/platform/connected-providers/?${params}`).then(setItems).catch((e) => setError(errorMessage(e)));
  }, [kind, q]);

  useEffect(() => {
    if (!user?.is_platform_admin) return;
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load, user?.is_platform_admin]);

  async function disconnect(p: ConnectedProvider) {
    setBusy(true);
    setError("");
    try {
      await api(`/api/platform/connected-providers/${p.id}/disconnect/`, { method: "POST", body: JSON.stringify({ note }) });
      setClosing(null);
      setNote("");
      load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <RoleGuard role="admin">
      {!user?.is_platform_admin ? (
        <EmptyState icon="flask" title="This page is for the MediConnect platform admin" />
      ) : (
        <>
          <div className="mb-6">
            <h1 className="page-title">Labs &amp; pharmacies</h1>
            <p className="page-subtitle text-sm">Labs and pharmacies connected with MediConnect. New ones ask on Connection requests.</p>
          </div>
          {error && <p role="alert" className="mb-4 rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
          <Panel title={`Connected${items ? ` (${items.length})` : ""}`}>
            <div className="mb-4 flex flex-col gap-2 sm:flex-row">
              <input className="input rounded-xl py-2" placeholder="Search by name or city" aria-label="Search labs and pharmacies"
                     value={q} onChange={(e) => setQ(e.target.value)} />
              <select className="input rounded-xl py-2 sm:w-48" aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as ProviderKind | "")}>
                <option value="">Labs and pharmacies</option>
                <option value="lab">Labs</option>
                <option value="pharmacy">Pharmacies</option>
              </select>
            </div>
            {items === null ? (
              <SkeletonRows rows={3} />
            ) : items.length === 0 ? (
              <EmptyState icon="flask" title={q || kind ? "None match" : "None connected yet"} />
            ) : (
              <ul className="divide-y divide-slate-100">
                {items.map((p) => (
                  <li key={p.id} aria-label={p.name} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center gap-3">
                      <IconTile icon={ICON[p.kind]} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="font-[650] text-[#00295c]">{p.name} <span className="font-normal text-slate-500">· {p.kind_label} · {p.city}</span></p>
                        <p className="text-xs text-slate-500">
                          {p.address} · {p.phone} · {p.staff_count} employee{p.staff_count === 1 ? "" : "s"}
                          {p.hospital_name && ` · part of ${p.hospital_name}`}
                          {p.approved_at && ` · connected ${fmtDate(p.approved_at)}`} · {p.account_emails.join(", ")}
                        </p>
                      </div>
                      {closing !== p.id && (
                        <button onClick={() => { setClosing(p.id); setNote(""); }}
                                className="btn border border-red-200 bg-white px-3 py-1.5 text-xs text-red-700 hover:bg-red-50">
                          Disconnect
                        </button>
                      )}
                    </div>
                    {closing === p.id && (
                      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                        <input className="input flex-1" maxLength={500} aria-label={`Reason for disconnecting ${p.name}`}
                               placeholder="Reason (they will see it)" value={note} onChange={(e) => setNote(e.target.value)} />
                        <button onClick={() => disconnect(p)} disabled={busy || !note.trim()}
                                className="btn border border-red-200 bg-red-600 px-4 py-2 text-white hover:bg-red-700">Disconnect</button>
                        <button onClick={() => setClosing(null)} className="btn-ghost px-4 py-2">Cancel</button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </>
      )}
    </RoleGuard>
  );
}
