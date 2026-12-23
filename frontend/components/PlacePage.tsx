"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { directionsUrl } from "@/lib/directions";
import { LabBooking, LabFacts, useOpenRecommendation } from "./LabOrders";
import { SkeletonRows } from "./DashboardShell";
import Icon from "./Icons";
import type { LabTest } from "@/lib/types";
import { badge, SiteDetails, type Place } from "./PlacesMap";
import RoleGuard from "./RoleGuard";
import { Logo } from "./PageHeader";

const HospitalMap = dynamic(() => import("./HospitalMap"), { ssr: false });

/**
 * One pharmacy's or lab's page (owner request 2026-12-04, "like the hospital page"): the header with its details
 * and actions, the map and what its own website says on the left, and what can be done online on the right:
 * an approved lab's profile with its tests and the booking (owner request 2026-12-23: patients book lab tests here;
 * My Lab Orders only lists what they ordered). Pharmacies: call or visit; patients never see a pharmacy's stock (owner
 * decision 2026-12-08: stock is the pharmacy's own business, kept only in its account).
 */
type PlaceDetail = Place & {
  hospital_name: string | null;
  home_collection: boolean;
  tests: LabTest[];
  // Approved labs only (2026-12-23):
  lab_id?: number;
  collection_hours?: { weekday: number; start: string; end: string }[];
  connected_since?: string | null;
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
  const polls = useRef(0);
  const [recId, setRecId] = useState<number | null>(null); // a doctor's recommendation being booked (?rec=<id>)
  useEffect(() => setRecId(Number(new URLSearchParams(window.location.search).get("rec")) || null), []);
  const rec = useOpenRecommendation(recId);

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
  const bookable = lab && p.can_order && p.lab_id
    ? { id: p.lab_id, name: p.name, phone, home_collection: p.home_collection, collection_hours: p.collection_hours ?? [], tests: p.tests }
    : null;

  return (
    <div className="space-y-6">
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
              {bookable && (
                <p className="mt-2 text-sm text-slate-600">
                  Diagnostic laboratory{p.connected_since && ` · On MediConnect since ${new Date(p.connected_since).toLocaleDateString("en-IN", { month: "long", year: "numeric" })}`}
                </p>
              )}
              <p className="mt-2 flex items-start gap-1.5 text-slate-600">
                <Icon name="pin" className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                {(p.city && p.address.toLowerCase().includes(p.city.toLowerCase()) ? p.address : [p.address, p.city].filter(Boolean).join(", ")) || "Address not listed"}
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
          {bookable && <div className="mt-5"><LabFacts lab={bookable} /></div>}
        </div>
      </section>

      {bookable && <LabBooking lab={bookable} rec={rec} />}

      <div className="grid gap-6 lg:grid-cols-5">
        {/* Left: where, and what its website says */}
        <aside className={`space-y-4 ${bookable ? "lg:col-span-5" : "lg:col-span-2"}`}>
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
        <section className={`space-y-4 lg:col-span-3 ${bookable ? "hidden" : ""}`}>
          {!lab ? (
            <div className="card p-5">
              <h2 className="section-title">Buying medicines</h2>
              <p className="mt-2 text-sm text-slate-600">
                {p.can_order
                  ? "This pharmacy is on MediConnect. Visit or call them to buy your medicines."
                  : p.source === "mediconnect"
                    ? "This pharmacy has a MediConnect account but isn't verified by MediConnect yet. Visit or call them."
                    : "This pharmacy isn't on MediConnect. Visit or call them."}
                {p.can_order && " Prescriptions your doctor added are in My Prescriptions: the pharmacy finds them with your patient ID."}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {phone && <a href={`tel:${phone.replace(/\s+/g, "")}`} className="btn-solid"><Icon name="phone" className="h-4 w-4" /> Call {phone}</a>}
                {p.can_order && <Link href="/patient/prescriptions" className="btn-outline">My Prescriptions</Link>}
              </div>
            </div>
          ) : !p.can_order ? (
            <div className="card p-5">
              <h2 className="section-title">Booking a test</h2>
              <p className="mt-2 text-sm text-slate-600">
                {p.source === "mediconnect"
                  ? "This lab has a MediConnect account but isn't verified by MediConnect yet, so it doesn't take orders online here."
                  : "This lab isn't on MediConnect."}{" "}
                {phone ? "Call them to ask or book." : "Visit them, or look up their phone number."}
              </p>
              {phone && <a href={`tel:${phone.replace(/\s+/g, "")}`} className="btn-solid mt-3"><Icon name="phone" className="h-4 w-4" /> Call {phone}</a>}
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}
