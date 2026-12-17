"use client";

import { DocumentList } from "./BusinessDocuments";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { fmtDate, timeAgo, type BusinessDocRow, type ConnectedProvider, type ProviderConnectionRequest, type ProviderKind } from "@/lib/types";
import { emptyTitle, useRequestList, type RequestListProps } from "./ConnectRequests";
import { BackLink, ConnectionBadge, DocumentsBox } from "./RequestDetailBits";
import { EmptyState, IconTile, Panel, SkeletonRows } from "./DashboardShell";
import RoleGuard from "./RoleGuard";
import { useAuth } from "@/lib/auth";
import { useHighlight } from "@/lib/highlight";
import { directionsUrl } from "@/lib/directions";
import Icon from "./Icons";

/** The platform admin's view of lab and pharmacy connections (2026-11-30), next to the hospital requests. */
const ICON: Record<ProviderKind, string> = { lab: "flask", pharmacy: "pill" };
/** Connected Labs and Connected Pharmacies are separate pages, like Connected Hospitals (owner request 2026-11-30). */
const WORDS: Record<ProviderKind, { title: string; one: string; many: string; base: string; requests: string }> = {
  lab: { title: "Connected Labs", one: "lab", many: "labs", base: "/admin/labs", requests: "Connection Requests" },
  pharmacy: { title: "Connected Pharmacies", one: "pharmacy", many: "pharmacies", base: "/admin/pharmacies", requests: "Connection Requests" },
};

const HospitalMap = dynamic(() => import("./HospitalMap"), {
  ssr: false,
  loading: () => <div className="h-[300px] animate-pulse rounded-xl bg-slate-100" />,
});

/** Platform admin → Connection Requests → the lab or pharmacy section. */
export function ProviderRequests({ kind, show, onCounts }: RequestListProps & { kind: ProviderKind }) {
  const { items, load, error, setError } = useRequestList<ProviderConnectionRequest>(
    `/api/platform/provider-requests/?kind=${kind}`, show, onCounts);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);
  useHighlight(items); // a notification may open one request (#provider-request-<id>)

  async function decide(r: ProviderConnectionRequest, action: "approve" | "decline" | "ask-changes") {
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
    <Panel title={`${kind === "lab" ? "Labs" : "Pharmacies"}${items ? ` (${items.length})` : ""}`}>
      {error && <p role="alert" className="mb-4 rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
      {items === null ? (
        <SkeletonRows rows={2} />
      ) : items.length === 0 ? (
        <EmptyState icon="check" title={emptyTitle(show, WORDS[kind].many)}
                    text={`${kind === "lab" ? "Labs" : "Pharmacies"} ask from their dashboard or Settings after signing up.`} />
      ) : (
        <ul className="space-y-4">
          {items.map((r) => (
            <li key={r.id} id={`provider-request-${r.id}`} aria-label={r.provider_name} className="rounded-xl border border-slate-100 p-4">
              <div className="flex flex-wrap items-start gap-3">
                <IconTile icon={ICON[r.provider_kind]} size="sm"
                          tone={r.status === "approved" ? "teal" : r.status === "declined" || r.status === "disconnected" ? "rose" : r.status === "changes" ? "orange" : "indigo"} />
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
                  <DocumentList docs={r.documents} name={r.provider_name} />
                </div>
                <Link href={`${WORDS[r.provider_kind].base}/${r.provider}?from=requests`} aria-label={`View details: ${r.provider_name}`}
                      className="btn border border-slate-200 bg-white px-3 py-1.5 text-xs text-[#00295c] hover:bg-slate-50">View details</Link>
              </div>
              {r.status === "pending" && (
                <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                  <input className="input flex-1" maxLength={500} aria-label={`Note to ${r.provider_name}`}
                         placeholder="Note to them (needed to ask for changes or decline)"
                         value={notes[r.id] ?? ""} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} />
                  <button onClick={() => decide(r, "approve")} disabled={busy === r.id || r.missing_documents.length > 0}
                          title={r.missing_documents.length ? "A required document is missing: ask for changes" : undefined}
                          className="btn-solid px-4 py-2">Approve</button>
                  <button onClick={() => decide(r, "ask-changes")} disabled={busy === r.id}
                          className="btn border border-amber-200 bg-white px-4 py-2 text-amber-800 hover:bg-amber-50">Ask for changes</button>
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

/** Connected Labs, or connected pharmacies: View details, and Disconnect (a reason is needed). */
export function ConnectedProvidersPage({ kind }: { kind: ProviderKind }) {
  const { user } = useAuth();
  const w = WORDS[kind];
  const [q, setQ] = useState("");
  const [items, setItems] = useState<ConnectedProvider[] | null>(null);
  const [closing, setClosing] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    const params = new URLSearchParams({ kind, ...(q.trim() && { q: q.trim() }) });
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
        <EmptyState icon={ICON[kind]} title="This page is for the MediConnect platform admin" />
      ) : (
        <>
          <div className="mb-6">
            <h1 className="page-title">{w.title}</h1>
            <p className="page-subtitle text-sm">The {w.many} patients can find on MediConnect. New ones ask on {w.requests}.</p>
          </div>
          {error && <p role="alert" className="mb-4 rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
          <Panel title={`Connected${items ? ` (${items.length})` : ""}`}>
            <div className="mb-4 flex flex-col gap-2 sm:flex-row">
              <input className="input rounded-xl py-2" placeholder="Search by name or city" aria-label={`Search ${w.title.toLowerCase()}`}
                     value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {items === null ? (
              <SkeletonRows rows={3} />
            ) : items.length === 0 ? (
              <EmptyState icon={ICON[kind]} title={q ? "None match" : `No ${w.many} connected yet`} />
            ) : (
              <ul className="divide-y divide-slate-100">
                {items.map((p) => (
                  <li key={p.id} aria-label={p.name} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center gap-3">
                      <IconTile icon={ICON[p.kind]} size="sm" />
                      <div className="min-w-0 flex-1">
                        <Link href={`${w.base}/${p.id}`} className="font-[650] text-[#00295c] hover:underline">{p.name}</Link>
                        <span className="text-slate-500"> · {p.city}</span>
                        <p className="text-xs text-slate-500">
                          {p.address} · {p.phone} · {p.staff_count} employee{p.staff_count === 1 ? "" : "s"}
                          {p.hospital_name && ` · part of ${p.hospital_name}`}
                          {p.approved_at && ` · connected ${fmtDate(p.approved_at)}`} · {p.account_emails.join(", ")}
                        </p>
                      </div>
                      {closing !== p.id && (
                        <div className="flex flex-wrap gap-2">
                          <Link href={`${w.base}/${p.id}`} className="btn-solid px-3 py-1.5 text-xs" aria-label={`View ${p.name}`}>View details</Link>
                          <button onClick={() => { setClosing(p.id); setNote(""); }}
                                  className="btn border border-red-200 bg-white px-3 py-1.5 text-xs text-red-700 hover:bg-red-50">
                            Disconnect
                          </button>
                        </div>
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


/* ---------- One connected lab or pharmacy (details, like a connected hospital) ---------- */

type ProviderDetail = {
  id: number; kind: ProviderKind; kind_label: string; name: string; email: string; phone: string; address: string; city: string;
  latitude: number | null; longitude: number | null; location_verified: boolean; hospital_name: string | null; hospital_id: number | null;
  connected: boolean; approved_at: string | null; account_emails: string[];
  employees: { total: number; by_role: { role: string; count: number }[] };
  history: { status: string; message: string; note: string; asked: string; decided: string | null }[];
  work: Record<string, number | boolean>;
  documents: BusinessDocRow[]; request_status: string | null;
};

/**
 * A connected lab's or pharmacy's details for the platform admin (owner request 2026-11-30): its details and the
 * exact map pin it registered, employees by role, and real counts of its work. Counts only: never salaries,
 * employees' phone numbers, patients' details or individual sales.
 */
export function ConnectedProviderDetailPage({ kind }: { kind: ProviderKind }) {
  const { user } = useAuth();
  const { id } = useParams<{ id: string }>();
  const w = WORDS[kind];
  const [p, setP] = useState<ProviderDetail | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!user?.is_platform_admin) return;
    api<ProviderDetail>(`/api/platform/connected-providers/${id}/`)
      .then((d) => (d.kind === kind ? setP(d) : setError(`This isn't a ${w.one}.`)))
      .catch((e) => setError(errorMessage(e)));
  }, [id, kind, w.one, user?.is_platform_admin]);

  return (
    <RoleGuard role="admin">
      {!user?.is_platform_admin ? (
        <EmptyState icon={ICON[kind]} title="This page is for the MediConnect platform admin" />
      ) : (
        <div className="space-y-6">
          <BackLink href={w.base} label={w.title} />
          {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
          {!p ? (!error && <SkeletonRows rows={6} />) : <ProviderProfile p={p} />}
        </div>
      )}
    </RoleGuard>
  );
}

function ProviderProfile({ p }: { p: ProviderDetail }) {
  const hasPin = p.latitude != null && p.longitude != null;
  const where = [p.address, p.city].filter(Boolean).join(", ");
  const n = (k: string) => Number(p.work[k] ?? 0);
  const facts: [string, string][] = p.kind === "lab"
    ? [["Employees", String(p.employees.total)], ["Tests offered", String(n("tests_offered"))],
       ["Orders this month", String(n("orders_this_month"))], ["Patients served", String(n("patients_served"))]]
    : [["Employees", String(p.employees.total)], ["Medicines stocked", String(n("medicines_stocked"))],
       ["Sales this month", String(n("sales_this_month"))], ["Low stock", String(n("low_stock"))]];
  return (
    <>
      <section aria-label={p.kind_label} className="dash-card overflow-hidden">
        <div className="flex flex-col gap-5 p-6 sm:flex-row sm:items-center">
          <span aria-hidden="true" className="flex h-20 w-20 shrink-0 items-center justify-center rounded-2xl bg-[#00295c] text-white">
            <Icon name={ICON[p.kind]} className="h-10 w-10" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold text-[#00295c]">{p.name}</h1>
              <ConnectionBadge connected={p.connected} requestStatus={p.request_status} />
            </div>
            <p className="mt-1 flex items-start gap-1.5 text-sm text-slate-600">
              <Icon name="pin" className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" /> {where || "Address not added"}
            </p>
            {p.hospital_name && <p className="mt-1 flex items-center gap-1.5 text-sm text-slate-600"><Icon name="hospital" className="h-4 w-4 text-slate-400" /> Part of {p.hospital_name}</p>}
            {p.approved_at && <p className="mt-1 text-sm text-slate-500">Connected {fmtDate(p.approved_at)}</p>}
          </div>
        </div>
        <dl className="grid grid-cols-2 divide-x divide-y divide-slate-100 border-t border-slate-100 text-center sm:grid-cols-4 sm:divide-y-0">
          {facts.map(([k, v]) => (
            <div key={k} className="px-2 py-4">
              <dt className="text-xs text-slate-500">{k}</dt>
              <dd className="mt-0.5 text-lg font-bold text-[#00295c]">{v}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <DetailSection title="Contact" icon="phone">
          <DetailRow k="Phone" v={p.phone ? <a href={`tel:${p.phone.replace(/\s+/g, "")}`} className="dash-link">{p.phone}</a> : ""} />
          <DetailRow k="Email" v={p.email ? <a href={`mailto:${p.email}`} className="dash-link">{p.email}</a> : ""} />
          <DetailRow k={`${p.kind_label} account`} v={p.account_emails.join(", ")} />
        </DetailSection>
        <DetailSection title="Address" icon="pin">
          <DetailRow k="Street / area" v={p.address} />
          <DetailRow k="City" v={p.city} />
          <DetailRow k="Belongs to" v={p.hospital_name ? <Link href={`/admin/hospitals/${p.hospital_id}`} className="dash-link">{p.hospital_name}</Link> : `Independent ${p.kind}`} />
        </DetailSection>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <DetailSection title={`Employees working now (${p.employees.total})`} icon="users">
          {p.employees.by_role.length === 0 ? <DetailRow k="Employees" v="None added yet" />
            : p.employees.by_role.map((r) => <DetailRow key={r.role} k={r.role} v={String(r.count)} />)}
          <p className="py-2 text-xs text-slate-400">From its own employee records (people who have left aren&apos;t counted).</p>
        </DetailSection>
        {p.kind === "lab" ? (
          <DetailSection title="Work on MediConnect" icon="flask">
            <DetailRow k="Tests offered" v={String(n("tests_offered"))} />
            <DetailRow k="Orders to do" v={String(n("orders_to_do"))} />
            <DetailRow k="Orders this month" v={String(n("orders_this_month"))} />
            <DetailRow k="Reports this month" v={String(n("reports_this_month"))} />
            <DetailRow k="Home Collection" v={p.work.home_collection ? "Offered" : "Not offered"} />
            <DetailRow k="Patients served" v={String(n("patients_served"))} />
          </DetailSection>
        ) : (
          <DetailSection title="Stock and sales" icon="pill">
            <DetailRow k="Medicines stocked" v={String(n("medicines_stocked"))} />
            <DetailRow k="Low stock" v={`${n("low_stock")} (${n("out_of_stock")} out of stock)`} />
            <DetailRow k="Expiring in 30 days" v={`${n("expiring_in_30_days")} batch${n("expiring_in_30_days") === 1 ? "" : "es"}`} />
            <DetailRow k="Expired units" v={String(n("expired_units"))} />
            <DetailRow k="Sales this month" v={`${n("sales_this_month")} · ₹${n("sales_total_this_month").toLocaleString("en-IN")}`} />
            <DetailRow k="Racks" v={String(n("racks"))} />
          </DetailSection>
        )}
      </div>

      <DocumentsBox docs={p.documents} name={p.name} />

      <DetailSection title="Location" icon="map">
        {hasPin ? (
          <div className="space-y-2 py-1">
            <div className="overflow-hidden rounded-xl">
              <HospitalMap hospitals={[{ id: p.id, name: p.name, address: p.address, city: p.city, latitude: p.latitude, longitude: p.longitude,
                                         location_verified: p.location_verified }]} viewHref={null} height={300} />
            </div>
            <p className="text-sm text-slate-600">
              Pin <span className="font-mono">{p.latitude!.toFixed(6)}, {p.longitude!.toFixed(6)}</span>
              {p.location_verified ? ` · set by the ${p.kind} on its profile (confirmed)` : " · approximate"}
            </p>
            <a href={directionsUrl(p.name, p)} target="_blank" rel="noopener noreferrer" className="dash-link text-sm">
              <Icon name="arrow" className="h-4 w-4 -rotate-45" /> Open in Google Maps
            </a>
          </div>
        ) : (
          <p className="py-1 text-sm text-slate-400">The {p.kind} hasn&apos;t placed its map pin yet ({p.kind_label} profile → Edit profile → Location).</p>
        )}
      </DetailSection>

      {p.history.length > 0 && (
        <DetailSection title="Connection history" icon="clock">
          {p.history.map((r, i) => (
            <div key={i} className="py-2.5 text-sm">
              <p className="text-[#00295c]"><span className="font-[650]">{r.status}</span> · asked {fmtDate(r.asked)}{r.decided && ` · decided ${fmtDate(r.decided)}`}</p>
              {r.message && <p className="text-xs text-slate-500">{p.kind_label}: &ldquo;{r.message}&rdquo;</p>}
              {r.note && <p className="text-xs text-slate-500">MediConnect: {r.note}</p>}
            </div>
          ))}
        </DetailSection>
      )}
    </>
  );
}

export function DetailSection({ title, icon, children }: { title: string; icon: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="dash-card p-5">
      <div className="mb-2 flex items-center gap-3">
        <IconTile icon={icon} tone="blue" size="sm" />
        <h2 className="text-sm font-[650] text-[#00295c]">{title}</h2>
      </div>
      <dl className="divide-y divide-slate-100">{children}</dl>
    </section>
  );
}

export function DetailRow({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[9rem_1fr] gap-4 py-2.5 text-sm">
      <dt className="text-slate-500">{k}</dt>
      <dd className="min-w-0 break-words text-[#00295c]">{v || <span className="text-slate-400">Not added</span>}</dd>
    </div>
  );
}
