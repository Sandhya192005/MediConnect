"use client";

/**
 * Platform admin → Connected Doctors (owner request 2026-12-17): the same page as Connected Hospitals /
 * Pharmacies / Labs. Every doctor connected with MediConnect, including those kept connected when the doctor
 * connection rule started (they never sent a request). View details, and Disconnect (a reason is needed).
 * New doctors ask on Connection Requests.
 */

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { fmtDate, type BusinessDocRow } from "@/lib/types";
import { DocumentList } from "./BusinessDocuments";
import { EmptyState, Panel, SkeletonRows } from "./DashboardShell";
import Icon from "./Icons";
import { Avatar } from "./PageHeader";
import { DetailRow, DetailSection } from "./ProviderPlatform";
import RoleGuard from "./RoleGuard";

const BASE = "/admin/connected-doctors";

type ConnectedDoctor = {
  id: number; name: string; email: string; phone: string; specialization: string; qualification: string;
  experience_years: number; hospital_id: number | null; hospital_name: string | null; department: string | null;
  verified_at: string | null; photo: string | null;
};

type DoctorDetail = ConnectedDoctor & {
  fee: string; slot_minutes: number; bio: string; is_active: boolean; hospital_connected: boolean; bookable: boolean;
  has_hours: boolean; joined: string; documents: BusinessDocRow[];
  history: { status: string; message: string; note: string; asked: string; decided: string | null }[];
  work: { upcoming: number; this_month: number; completed: number; patients: number; records_opened: number };
};

export function ConnectedDoctorsPage() {
  const { user } = useAuth();
  const [q, setQ] = useState("");
  const [items, setItems] = useState<ConnectedDoctor[] | null>(null);
  const [closing, setClosing] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    const params = new URLSearchParams(q.trim() ? { q: q.trim() } : {});
    api<ConnectedDoctor[]>(`/api/platform/connected-doctors/?${params}`).then(setItems).catch((e) => setError(errorMessage(e)));
  }, [q]);

  useEffect(() => {
    if (!user?.is_platform_admin) return;
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load, user?.is_platform_admin]);

  async function disconnect(d: ConnectedDoctor) {
    setBusy(true);
    setError("");
    try {
      await api(`/api/platform/connected-doctors/${d.id}/disconnect/`, { method: "POST", body: JSON.stringify({ note }) });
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
        <EmptyState icon="stethoscope" title="This page is for the MediConnect platform admin" />
      ) : (
        <>
          <div className="mb-6">
            <h1 className="page-title">Connected Doctors</h1>
            <p className="page-subtitle text-sm">The doctors patients can book on MediConnect, who may open patients&apos; records. New ones ask on Connection Requests.</p>
          </div>
          {error && <p role="alert" className="mb-4 rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
          <Panel title={`Connected${items ? ` (${items.length})` : ""}`}>
            <div className="mb-4 flex flex-col gap-2 sm:flex-row">
              <input className="input rounded-xl py-2" placeholder="Search by name, specialization, hospital or city" aria-label="Search connected doctors"
                     value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {items === null ? (
              <SkeletonRows rows={3} />
            ) : items.length === 0 ? (
              <EmptyState icon="stethoscope" title={q ? "None match" : "No doctors connected yet"} />
            ) : (
              <ul className="divide-y divide-slate-100">
                {items.map((d) => (
                  <li key={d.id} aria-label={d.name} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center gap-3">
                      <Avatar name={d.name} size="sm" src={d.photo} />
                      <div className="min-w-0 flex-1">
                        <Link href={`${BASE}/${d.id}`} className="font-[650] text-[#00295c] hover:underline">{d.name}</Link>
                        <span className="text-slate-500"> · {d.specialization || "Specialization not added"}</span>
                        <p className="text-xs text-slate-500">
                          {d.hospital_name ?? "No hospital chosen"}
                          {d.phone && ` · ${d.phone}`}
                          {d.verified_at && ` · connected ${fmtDate(d.verified_at)}`} · {d.email}
                        </p>
                      </div>
                      {closing !== d.id && (
                        <div className="flex flex-wrap gap-2">
                          <Link href={`${BASE}/${d.id}`} className="btn-solid px-3 py-1.5 text-xs" aria-label={`View ${d.name}`}>View details</Link>
                          <button onClick={() => { setClosing(d.id); setNote(""); }}
                                  className="btn border border-red-200 bg-white px-3 py-1.5 text-xs text-red-700 hover:bg-red-50">
                            Disconnect
                          </button>
                        </div>
                      )}
                    </div>
                    {closing === d.id && (
                      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                        <input className="input flex-1" maxLength={500} aria-label={`Reason for disconnecting ${d.name}`}
                               placeholder="Reason (they will see it)" value={note} onChange={(e) => setNote(e.target.value)} />
                        <button onClick={() => disconnect(d)} disabled={busy || !note.trim()}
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

/** One connected doctor's details for the platform admin: profile, documents, history and real counts only. */
export function ConnectedDoctorDetailPage() {
  const { user } = useAuth();
  const { id } = useParams<{ id: string }>();
  const [d, setD] = useState<DoctorDetail | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!user?.is_platform_admin) return;
    api<DoctorDetail>(`/api/platform/connected-doctors/${id}/`).then(setD).catch((e) => setError(errorMessage(e)));
  }, [id, user?.is_platform_admin]);

  return (
    <RoleGuard role="admin">
      {!user?.is_platform_admin ? (
        <EmptyState icon="stethoscope" title="This page is for the MediConnect platform admin" />
      ) : (
        <div className="space-y-6">
          <Link href={BASE} className="dash-link text-sm"><Icon name="arrow" className="h-4 w-4 rotate-180" /> Connected Doctors</Link>
          {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
          {!d ? (!error && <SkeletonRows rows={6} />) : <DoctorProfileView d={d} />}
        </div>
      )}
    </RoleGuard>
  );
}

function DoctorProfileView({ d }: { d: DoctorDetail }) {
  const facts: [string, string][] = [
    ["Upcoming visits", String(d.work.upcoming)], ["Visits this month", String(d.work.this_month)],
    ["Completed visits", String(d.work.completed)], ["Patients", String(d.work.patients)],
  ];
  const notBookable = !d.is_active ? "Not taking bookings (turned off on their profile)"
    : !d.hospital_id ? "No hospital chosen yet" : !d.hospital_connected ? "Their hospital isn't connected"
    : !d.has_hours ? "No working hours set yet" : "";
  return (
    <>
      <section aria-label="Doctor" className="dash-card overflow-hidden">
        <div className="flex flex-col gap-5 p-6 sm:flex-row sm:items-center">
          <Avatar name={d.name} size="lg" src={d.photo} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold text-[#00295c]">{d.name}</h1>
              <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-[650] text-emerald-700 ring-1 ring-emerald-200">Connected to MediConnect</span>
            </div>
            <p className="mt-1 text-sm text-slate-600">{[d.specialization, d.qualification].filter(Boolean).join(" · ") || "Specialization not added"}</p>
            {d.hospital_name && <p className="mt-1 flex items-center gap-1.5 text-sm text-slate-600"><Icon name="hospital" className="h-4 w-4 text-slate-400" /> {d.hospital_name}{d.department && ` · ${d.department}`}</p>}
            {d.verified_at && <p className="mt-1 text-sm text-slate-500">Connected {fmtDate(d.verified_at)}</p>}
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
          <DetailRow k="Phone" v={d.phone ? <a href={`tel:${d.phone.replace(/\s+/g, "")}`} className="dash-link">{d.phone}</a> : ""} />
          <DetailRow k="Email" v={<a href={`mailto:${d.email}`} className="dash-link">{d.email}</a>} />
          <DetailRow k="Account since" v={fmtDate(d.joined)} />
        </DetailSection>
        <DetailSection title="Practice" icon="stethoscope">
          <DetailRow k="Hospital" v={d.hospital_name ? <Link href={`/admin/hospitals/${d.hospital_id}`} className="dash-link">{d.hospital_name}</Link> : ""} />
          <DetailRow k="Department" v={d.department ?? ""} />
          <DetailRow k="Experience" v={d.experience_years ? `${d.experience_years} year${d.experience_years === 1 ? "" : "s"}` : ""} />
          <DetailRow k="Fee" v={d.fee ? `₹${Number(d.fee).toLocaleString("en-IN")} · ${d.slot_minutes} min slots` : ""} />
          <DetailRow k="Bookable online" v={d.bookable ? "Yes" : notBookable} />
        </DetailSection>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <DetailSection title="Work on MediConnect" icon="calendar">
          <DetailRow k="Upcoming visits" v={String(d.work.upcoming)} />
          <DetailRow k="Visits this month" v={String(d.work.this_month)} />
          <DetailRow k="Completed visits" v={String(d.work.completed)} />
          <DetailRow k="Patients" v={String(d.work.patients)} />
          <DetailRow k="Records opened" v={String(d.work.records_opened)} />
        </DetailSection>
        <DetailSection title="Documents" icon="file">
          {d.documents.some((x) => x.document) ? (
            <div className="py-2"><DocumentList docs={d.documents} name={d.name} /></div>
          ) : (
            <p className="py-2 text-sm text-slate-500">
              {d.history.length === 0
                ? "None: this doctor was already on MediConnect before doctors had to send documents, so they were kept connected."
                : "No documents uploaded."}
            </p>
          )}
        </DetailSection>
      </div>

      {d.history.length > 0 && (
        <DetailSection title="Connection history" icon="clock">
          {d.history.map((r, i) => (
            <div key={i} className="py-2.5 text-sm">
              <p className="text-[#00295c]"><span className="font-[650]">{r.status}</span> · {fmtDate(r.asked)}{r.decided && ` · decided ${fmtDate(r.decided)}`}</p>
              {r.message && <p className="text-xs text-slate-500">Doctor: &ldquo;{r.message}&rdquo;</p>}
              {r.note && <p className="text-xs text-slate-500">MediConnect: {r.note}</p>}
            </div>
          ))}
        </DetailSection>
      )}
      {d.bio && (
        <DetailSection title="About" icon="users">
          <p className="py-2 text-sm text-slate-600">{d.bio}</p>
        </DetailSection>
      )}
    </>
  );
}

