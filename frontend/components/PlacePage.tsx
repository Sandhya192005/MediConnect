"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { directionsUrl } from "@/lib/directions";
import { fmtRupees } from "@/lib/types";
import { EmptyState, SkeletonRows } from "./DashboardShell";
import Icon from "./Icons";
import { badge, SiteDetails, type Place } from "./PlacesMap";
import RoleGuard from "./RoleGuard";
import { Logo } from "./PageHeader";

const HospitalMap = dynamic(() => import("./HospitalMap"), { ssr: false });

/**
 * One pharmacy's or lab's page (owner request 2026-12-04, "like the hospital page"): the header with its details
 * and actions, the map and what its own website says on the left, and what can be done online on the right:
 * an approved lab's tests (Book a test), an approved pharmacy's medicines in stock. Others: call or visit.
 */
type PlaceDetail = Place & {
  hospital_name: string | null;
  home_collection: boolean;
  tests: { id: number; name: string; sample_type_label: string; price: string; turnaround_hours: number; home_collection: boolean; preparation: string }[];
  medicines: { id: number; name: string; generic_name: string; form: string; price: string; prescription_required: boolean }[];
};

export default function PlacePage() {
  return (
    <RoleGuard role="patient">
      <PlaceView />
    </RoleGuard>
  );
}

function PlaceView() {
  const { key } = useParams<{ key: string }>();
  const [p, setP] = useState<PlaceDetail | null>(null);
  const [error, setError] = useState("");
  const [find, setFind] = useState("");
  const polls = useRef(0);

  const load = useCallback(() => {
    api<PlaceDetail>(`/api/places/item/${key}/`).then(setP).catch((e) => setError(errorMessage(e)));
  }, [key]);
  useEffect(load, [load]);
  // While their website is being read, look again a few times.
  useEffect(() => {
    if (!p?.site || !["pending", "running"].includes(p.site.status) || polls.current >= 12) return;
    const t = setTimeout(() => { polls.current += 1; load(); }, 5000);
    return () => clearTimeout(t);
  }, [p, load]);

  if (error) return <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>;
  if (!p) return <SkeletonRows rows={6} />;

  const hasPin = p.latitude !== null && p.longitude !== null;
  const phone = (p.phone || p.site?.phones?.[0] || "").split(/[;,/]/)[0].trim();
  const b = badge(p);
  const lab = p.kind === "lab";
  const term = find.trim().toLowerCase();
  const tests = p.tests.filter((t) => !term || t.name.toLowerCase().includes(term));
  const meds = p.medicines.filter((m) => !term || m.name.toLowerCase().includes(term) || m.generic_name.toLowerCase().includes(term));

  return (
    <div className="space-y-6">
      <Link href="/patient/places" className="inline-flex items-center gap-1 text-sm font-medium text-teal-700 hover:underline">← Pharmacies &amp; Labs</Link>

      {/* Header */}
      <section className="card overflow-hidden" aria-label={p.name}>
        <div className={`${p.can_order ? "bg-brand-gradient" : "bg-gradient-to-r from-slate-500 to-slate-400"} relative h-24`}>
          <div className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-white/10" />
        </div>
        <div className="px-5 pb-5 sm:px-6">
          <span className="relative z-10 -mt-8 flex h-16 w-16 items-center justify-center overflow-hidden rounded-2xl border-4 border-white bg-white text-teal-700 shadow-md">
            {p.logo_url ? <Logo src={p.logo_url} /> : <Icon name={lab ? "flask" : "pill"} className="h-8 w-8" />}
          </span>
          <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <h1 className="text-2xl font-bold tracking-tight text-navy-800 sm:text-3xl">{p.name}</h1>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-600">{lab ? "Lab" : "Pharmacy"}</span>
                <span data-testid="place-badge" className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${b.cls}`}>{b.text}</span>
                {!hasPin && <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs text-slate-500">No map pin yet</span>}
                {p.hospital_name && <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs text-slate-600">Part of {p.hospital_name}</span>}
              </div>
              <p className="mt-2 flex items-start gap-1.5 text-slate-600">
                <Icon name="pin" className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                {[p.address, p.city].filter(Boolean).join(", ") || "Address not listed"}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {hasPin && (
                <a href={directionsUrl(p.name, p)} target="_blank" rel="noopener noreferrer" className="btn-solid">
                  <Icon name="arrow" className="h-4 w-4 -rotate-45" /> Get directions
                </a>
              )}
              {phone && <a href={`tel:${phone.replace(/\s+/g, "")}`} className="btn-outline"><Icon name="phone" className="h-4 w-4" /> {phone}</a>}
              {p.website && <a href={p.website} target="_blank" rel="noopener noreferrer" className="btn-outline"><Icon name="globe" className="h-4 w-4" /> Website ↗</a>}
            </div>
          </div>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-5">
        {/* Left: where, and what its website says */}
        <aside className="space-y-4 lg:col-span-2">
          {hasPin && (
            <div className="card overflow-hidden p-2">
              <HospitalMap hospitals={[{ id: 1, name: p.name, address: p.address, city: p.city, latitude: p.latitude, longitude: p.longitude,
                                         location_verified: p.location_verified, is_partner: p.can_order }]}
                           height={260} viewHref={null} />
              <a href={directionsUrl(p.name, p)} target="_blank" rel="noopener noreferrer" className="dash-link mt-2 px-2 pb-1 text-sm">
                <Icon name="pin" className="h-4 w-4" /> Get directions in Google Maps ↗
              </a>
            </div>
          )}
          {(p.opening_hours || p.source === "openstreetmap") && (
            <div className="card p-5">
              <h2 className="section-title">At a glance</h2>
              {p.opening_hours && <p className="mt-2 flex gap-2 text-sm text-slate-700"><Icon name="clock" className="h-4 w-4 shrink-0 text-teal-700" /> {p.opening_hours}</p>}
              <SiteDetails p={p} onAsked={() => { polls.current = 0; load(); }} />
              {p.source === "openstreetmap" && !p.website && (
                <p className="mt-2 text-xs text-slate-500">OpenStreetMap lists no website for it. Call or visit.</p>
              )}
            </div>
          )}
        </aside>

        {/* Right: what can be done here */}
        <section className="space-y-4 lg:col-span-3">
          {!p.can_order ? (
            <div className="card p-5">
              <h2 className="section-title">{lab ? "Booking a test" : "Buying medicines"}</h2>
              <p className="mt-2 text-sm text-slate-600">
                {p.source === "mediconnect"
                  ? `This ${lab ? "lab" : "pharmacy"} has a MediConnect account but isn't verified by MediConnect yet, so it doesn't take orders online here.`
                  : `This ${lab ? "lab" : "pharmacy"} isn't on MediConnect.`}{" "}
                {phone ? "Call them to ask or book." : "Visit them, or look up their phone number."}
              </p>
              {phone && <a href={`tel:${phone.replace(/\s+/g, "")}`} className="btn-solid mt-3"><Icon name="phone" className="h-4 w-4" /> Call {phone}</a>}
            </div>
          ) : (
            <div className="card p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="section-title">{lab ? `Tests (${p.tests.length})` : `Medicines in stock (${p.medicines.length})`}</h2>
                <Link href={lab ? "/patient/lab-tests" : "/patient/medicines"} className="btn-solid px-4 py-2 text-sm">
                  {lab ? "Book a test" : "Find a Medicine"}
                </Link>
              </div>
              <p className="mb-3 text-sm text-slate-500">
                {lab ? `On MediConnect: book these on Lab Tests.${p.home_collection ? " Home sample collection available." : ""}`
                     : "On MediConnect: what it has in stock now. Stock changes during the day; call before you go."}
              </p>
              {(lab ? p.tests.length : p.medicines.length) > 0 && (
                <input className="input mb-3" placeholder={lab ? "Search tests" : "Search medicines"} aria-label={lab ? "Search tests" : "Search medicines"}
                       value={find} onChange={(e) => setFind(e.target.value)} />
              )}
              {lab ? (
                tests.length === 0 ? <EmptyState icon="flask" title={p.tests.length ? "No tests match" : "No tests listed yet"} /> : (
                  <ul aria-label="Tests" className="divide-y divide-slate-100">
                    {tests.map((t) => (
                      <li key={t.id} className="flex items-start justify-between gap-3 py-2.5 text-sm">
                        <span>
                          <span className="block font-[650] text-[#00295c]">{t.name}</span>
                          <span className="block text-xs text-slate-500">
                            {t.sample_type_label} · result in about {t.turnaround_hours} h{t.home_collection && p.home_collection ? " · home collection" : ""}{t.preparation && ` · ${t.preparation}`}
                          </span>
                        </span>
                        <span className="font-[650] text-[#00295c]">{fmtRupees(t.price)}</span>
                      </li>
                    ))}
                  </ul>
                )
              ) : (
                meds.length === 0 ? <EmptyState icon="pill" title={p.medicines.length ? "No medicines match" : "Nothing in stock listed yet"} /> : (
                  <ul aria-label="Medicines in stock" className="divide-y divide-slate-100">
                    {meds.map((m) => (
                      <li key={m.id} className="flex flex-wrap items-center gap-2 py-2.5 text-sm">
                        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-[650] text-emerald-700">In stock</span>
                        <span className="font-[650] text-[#00295c]">{m.name}</span>
                        <span className="text-xs text-slate-500">{m.generic_name && `${m.generic_name} · `}{m.form} · {fmtRupees(m.price)} each</span>
                        {m.prescription_required && <span className="rounded-full bg-indigo-50 px-1.5 text-[10px] font-[650] text-indigo-700">Rx · bring your prescription</span>}
                      </li>
                    ))}
                  </ul>
                )
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
