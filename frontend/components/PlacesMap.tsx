"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { directionsUrl } from "@/lib/directions";
import type { LatLng } from "@/lib/types";
import { EmptyState, IconTile, Panel, SkeletonRows } from "./DashboardShell";
import Icon from "./Icons";
import PageHeader from "./PageHeader";
import RoleGuard from "./RoleGuard";
import { Logo } from "./PageHeader";

const HospitalMap = dynamic(() => import("./HospitalMap"), {
  ssr: false,
  loading: () => <div className="h-[420px] animate-pulse rounded-xl bg-slate-100" />,
});

/**
 * Pharmacies & Labs (owner request 2026-12-04, map phase B): every pharmacy and lab near the patient or in a
 * city, on an OpenStreetMap map. MediConnect-approved labs take test bookings online on their own page; pharmacies
 * (patients never see their stock, owner decision 2026-12-08) and every other place, signed up but not approved or only on OpenStreetMap, is "call or visit".
 */

export type Place = {
  key: string;
  source: "mediconnect" | "openstreetmap";
  kind: "pharmacy" | "lab";
  name: string;
  address: string;
  city: string;
  /** Null: a signed-up business that hasn't placed its map pin (found by name or city, 2026-12-04). */
  latitude: number | null;
  longitude: number | null;
  location_verified: boolean;
  distance_km: number | null;
  phone: string;
  website: string;
  opening_hours: string;
  approved: boolean;
  can_order: boolean;
  /** The business's own logo (2026-12-07); null for map places and businesses without one. */
  logo_url?: string | null;
  /** From OpenStreetMap: its id, to ask for a website read (phase C). */
  place_id?: number;
  /** What its own website says (phase C): null until someone asks. */
  site?: SiteInfo | null;
};
type SiteInfo = {
  status: "pending" | "running" | "done" | "failed" | "blocked";
  status_label: string;
  message: string;
  phones?: string[];
  hours?: string;
  address?: string;
  services?: string[];
  tests?: { name: string; price: string }[];
  source_url?: string;
  read_at?: string | null;
};
type Answer = { results: Place[]; loading_more: boolean; radius_km: number; place?: { name: string } };

const KIND_FILTERS = [
  { value: "", label: "All" },
  { value: "pharmacy", label: "Pharmacies" },
  { value: "lab", label: "Labs" },
] as const;

export function badge(p: Place) {
  if (p.can_order) return { text: "On MediConnect", cls: "bg-emerald-50 text-emerald-700 ring-emerald-200" };
  if (p.source === "mediconnect") return { text: "Not verified by MediConnect", cls: "bg-amber-50 text-amber-800 ring-amber-200" };
  return { text: "From OpenStreetMap", cls: "bg-slate-100 text-slate-600 ring-slate-200" };
}

export default function PlacesMapPage() {
  const [here, setHere] = useState<LatLng | null>(null);
  const [city, setCity] = useState("");
  // "name": a name searched on its own, no location (owner report 2026-12-04: there was no Search button).
  const [asked, setAsked] = useState<"" | "here" | "city" | "name">("");
  const [radius, setRadius] = useState(5);
  const [kind, setKind] = useState("");
  const [q, setQ] = useState(""); // what's in the box
  const [sq, setSq] = useState(""); // what was searched (Search button or Enter)
  const [data, setData] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [locating, setLocating] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [rec, setRec] = useState(""); // booking a doctor's recommended tests (?rec=<id>, from My Lab Orders)
  const polls = useRef(0);
  const restored = useRef(false);

  // The search lives in the page address (?near=lat,lng | ?city=… , &q=, &kind=, &r=), so Back from a place's
  // page and a refresh show the same results (2026-12-04). Read once on opening, written on every change.
  useEffect(() => {
    const u = new URLSearchParams(window.location.search);
    const near = (u.get("near") || "").split(",").map(Number);
    const r = Number(u.get("r"));
    if ([1, 2, 5, 10, 20].includes(r)) setRadius(r);
    if (["pharmacy", "lab"].includes(u.get("kind") || "")) setKind(u.get("kind")!);
    if (/^\d+$/.test(u.get("rec") || "")) setRec(u.get("rec")!);
    const name = (u.get("q") || "").trim();
    if (name) { setQ(name); setSq(name); }
    if (near.length === 2 && near.every((n) => Number.isFinite(n))) { setHere({ lat: near[0], lng: near[1] }); setAsked("here"); }
    else if ((u.get("city") || "").trim().length >= 2) { setCity(u.get("city")!.trim()); setAsked("city"); }
    else if (name.length >= 2) setAsked("name");
    restored.current = true;
  }, []);
  useEffect(() => {
    if (!restored.current) return;
    const u = new URLSearchParams();
    if (asked === "here" && here) u.set("near", `${here.lat.toFixed(5)},${here.lng.toFixed(5)}`);
    if (asked === "city" && city.trim()) u.set("city", city.trim());
    if (asked && sq) u.set("q", sq);
    if (kind) u.set("kind", kind);
    if (asked && asked !== "name") u.set("r", String(radius));
    if (rec) u.set("rec", rec);
    const next = `${window.location.pathname}${u.toString() ? `?${u}` : ""}`;
    if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(window.history.state, "", next);
  }, [asked, here, city, sq, kind, radius, rec]);

  function locate() {
    if (!navigator.geolocation) return setError("This browser can't share your location. Type your city instead.");
    setLocating(true);
    setError("");
    navigator.geolocation.getCurrentPosition(
      (p) => { setHere({ lat: p.coords.latitude, lng: p.coords.longitude }); setAsked("here"); setLocating(false); },
      () => { setError("Location wasn't shared. Type your city instead."); setLocating(false); },
      { timeout: 10000 },
    );
  }

  const load = useCallback(async (quiet = false) => {
    if (!asked) return;
    const filters = { radius_km: String(radius), ...(kind && { kind }), ...(sq && { q: sq }) };
    const url = asked === "name"
      ? `/api/places/search/?${new URLSearchParams({ q: sq, ...(kind && { kind }) })}`
      : asked === "here" && here
        ? `/api/places/nearby/?${new URLSearchParams({ lat: String(here.lat), lng: String(here.lng), ...filters })}`
        : `/api/places/city/?${new URLSearchParams({ name: city.trim(), ...filters })}`;
    if (!quiet) { setBusy(true); setError(""); }
    try {
      setData(await api<Answer>(url));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      if (!quiet) setBusy(false);
    }
  }, [asked, here, city, radius, kind, sq]);

  // Search again when the place or a filter changes (the name box waits for typing to stop).
  useEffect(() => {
    polls.current = 0;
    const t = setTimeout(() => load(), 300);
    return () => clearTimeout(t);
  }, [load]);

  // New map squares load from OpenStreetMap in the background: look again a few times while they do.
  useEffect(() => {
    // …and while a website is being read (phase C).
    const reading = data?.results.some((p) => p.site && ["pending", "running"].includes(p.site.status));
    if ((!data?.loading_more && !reading) || polls.current >= 12) return;
    const t = setTimeout(() => { polls.current += 1; load(true); }, 5000);
    return () => clearTimeout(t);
  }, [data, load]);

  const results = data?.results ?? [];

  /** Search by name: within the place already chosen (Near me or a city), else everywhere. */
  function searchName(e: React.FormEvent) {
    e.preventDefault();
    const term = q.trim();
    if (term.length < 2) return setError("Type at least 2 letters of the name.");
    setError("");
    setSq(term);
    if (!asked || asked === "name") setAsked("name");
  }
  function clearName() {
    setQ("");
    setSq("");
    if (asked === "name") { setAsked(""); setData(null); }
  }
  return (
    <RoleGuard role="patient">
      <PageHeader icon="pin" title="Pharmacies & Labs"
                  subtitle="Every pharmacy and lab near you or in your city. Open a lab on MediConnect to book its tests; call or visit the others." />
      <div className="mt-6 space-y-6">
        {rec && (
          <p role="note" className="rounded-xl bg-teal-50 px-4 py-3 text-sm text-[#00295c]">
            Booking the tests your doctor recommended: find a lab, open it, and the matching tests are ticked for you.
          </p>
        )}
        <div className="dash-card space-y-4 p-5">
        <form onSubmit={searchName} role="search" aria-label="Search by name" className="flex flex-col gap-2 sm:flex-row">
          <input className="input flex-1 rounded-xl py-2.5" placeholder="Search a pharmacy or lab by name" aria-label="Pharmacy or lab name"
                 value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn-solid rounded-xl px-5 py-2.5"><Icon name="search" className="h-4 w-4" /> Search</button>
          {sq && <button type="button" onClick={clearName} className="btn-ghost px-4 py-2.5 text-sm">Clear</button>}
        </form>
        <form onSubmit={(e) => { e.preventDefault(); if (city.trim().length >= 2) { setHere(null); setAsked("city"); } }}
              className="space-y-3" aria-label="Where to look">
          <p className="text-xs font-medium text-slate-500">Or look around a place:</p>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {asked === "here" ? (
              <>
                <span className="rounded-full bg-teal-50 px-3 py-1 text-teal-700"><Icon name="pin" className="mr-1 inline h-3.5 w-3.5" />Near you</span>
                <button type="button" onClick={() => { setHere(null); setAsked(sq ? "name" : ""); setData(null); }} className="text-xs font-medium text-teal-700 underline">Use a city instead</button>
              </>
            ) : (
              <>
                <button type="button" onClick={locate} disabled={locating} className="btn-solid px-4 py-2 text-sm">
                  <Icon name="pin" className="h-4 w-4" /> {locating ? "Finding you…" : "Near me"}
                </button>
                <span className="text-slate-400">or</span>
                <input className="input w-48 py-2" placeholder="City or area" aria-label="City" value={city} onChange={(e) => setCity(e.target.value)} />
                <button className="btn-outline px-4 py-2 text-sm" disabled={city.trim().length < 2}>Show</button>
              </>
            )}
            <label className="flex items-center gap-1 text-slate-600">within
              <select className="input w-auto py-1" aria-label="Distance" value={radius} onChange={(e) => setRadius(Number(e.target.value))}>
                {[1, 2, 5, 10, 20].map((r) => <option key={r} value={r}>{r} km</option>)}
              </select>
            </label>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="flex gap-2" role="group" aria-label="Kind">
              {KIND_FILTERS.map((k) => (
                <button type="button" key={k.value} onClick={() => setKind(k.value)} aria-pressed={kind === k.value}
                        className={kind === k.value ? "chip-active" : "chip"}>{k.label}</button>
              ))}
            </div>
          </div>
          <p className="text-xs text-slate-400">Your location is used only for this search (to measure distances); it isn&apos;t saved to your account.</p>
        </form>
        </div>
        {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}

        {!asked ? (
          <EmptyState icon="pin" title="Search a name, or look around a place" text="Type a pharmacy's or lab's name and press Search, or press Near me, or type your city." />
        ) : busy && !data ? <SkeletonRows rows={4} /> : data && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <Panel title={`${asked === "name" ? `Results for “${sq}”` : data.place ? `Around ${data.place.name}` : "Near you"}${asked !== "name" && sq ? ` named “${sq}”` : ""} (${results.length})`}>
              {data.loading_more && <p role="status" className="mb-3 rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-800">Loading more from OpenStreetMap…</p>}
              {results.length === 0 ? (
                <EmptyState icon="pin" title={data.loading_more ? "Still looking…" : "None found"}
                            text={asked === "name" ? "Check the spelling, or press Near me to load the pharmacies and labs around you first." : "Try a bigger distance, or clear the name."} />
              ) : (
                <ul className="space-y-3">
                  {results.map((p, i) => {
                    const b = badge(p);
                    // The map's phone, or else the first one their own website lists (phase C).
                    const phone = (p.phone || p.site?.phones?.[0] || "").split(/[;,/]/)[0].trim();
                    return (
                      <li key={p.key} aria-label={p.name} className={`rounded-xl border p-4 ${selected === i + 1 ? "border-amber-400 bg-amber-50/40" : "border-slate-100"}`}>
                        <div className="flex flex-wrap items-start gap-3">
                          {p.logo_url ? (
                            <span className="h-9 w-9 shrink-0 overflow-hidden rounded-xl border border-slate-100"><Logo src={p.logo_url} /></span>
                          ) : (
                            <IconTile icon={p.kind === "lab" ? "flask" : "pill"} size="sm" />
                          )}
                          <div className="min-w-0 flex-1">
                            {/* Opens its own page, like a hospital's (2026-12-04). */}
                            <Link href={`/patient/places/${p.key}${rec && p.kind === "lab" ? `?rec=${rec}` : ""}`} className="font-[650] text-[#00295c] hover:underline">{p.name}</Link>
                            <p className="text-xs text-slate-500">
                              {p.kind === "lab" ? "Lab" : "Pharmacy"} · {p.distance_km === null ? "No map pin yet" : `${p.distance_km} km away`}{(p.address || p.city) && ` · ${[p.address, p.city].filter(Boolean).join(", ")}`}
                            </p>
                            {p.opening_hours && <p className="text-xs text-slate-500">Hours: {p.opening_hours}</p>}
                            <SiteDetails p={p} onAsked={() => { polls.current = 0; load(true); }} />
                          </div>
                          <span data-testid="place-badge" className={`rounded-full px-2.5 py-0.5 text-[11px] font-[650] ring-1 ${b.cls}`}>{b.text}</span>
                        </div>
                        <div className="mt-3 flex flex-wrap gap-2">
                          {p.can_order && p.kind === "lab" && (
                            // Opens the lab's profile, where the booking is (2026-12-23).
                            <Link href={`/patient/places/${p.key}${rec ? `?rec=${rec}` : ""}`} aria-label={`Book a test at ${p.name}`}
                                  className="btn-solid px-3 py-1.5 text-xs">Book a test</Link>
                          )}
                          {phone ? (
                            // The first number only: OpenStreetMap often lists several.
                            <a href={`tel:${phone.replace(/\s+/g, "")}`} className="btn-outline px-3 py-1.5 text-xs">Call {phone}</a>
                          ) : !p.can_order && <span className="px-1 py-1.5 text-xs text-slate-400">No phone listed: visit, or look them up</span>}
                          {p.website && <a href={p.website} target="_blank" rel="noopener noreferrer" className="btn-ghost px-3 py-1.5 text-xs">Website ↗</a>}
                          {p.latitude !== null && p.longitude !== null && (
                            <>
                              <a href={directionsUrl(p.name, p)} target="_blank" rel="noopener noreferrer" className="btn-ghost px-3 py-1.5 text-xs">Get directions ↗</a>
                              <button onClick={() => setSelected(i + 1)} className="btn-ghost px-3 py-1.5 text-xs">Show on map</button>
                            </>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="mt-3 text-xs text-slate-400">
                Places not on MediConnect come from OpenStreetMap, a map anyone can edit: their details and pins may be out of date. Call before you go.
              </p>
            </Panel>
            <Panel title="Map">
              <HospitalMap
                hospitals={results.map((p, i) => ({ id: i + 1, name: p.name, address: p.address, city: p.city, latitude: p.latitude,
                                                    longitude: p.longitude, location_verified: p.location_verified, distance_km: p.distance_km,
                                                    is_partner: p.can_order }))}
                user={asked === "here" ? here : null} radiusKm={asked === "here" ? radius : undefined}
                selectedId={selected} onSelect={setSelected} viewHref={null} height={420}
              />
              <p className="mt-2 text-xs text-slate-400">Blue: on MediConnect (orders online). Grey: call or visit. A dashed ring: an approximate pin.</p>
            </Panel>
          </div>
        )}
      </div>
    </RoleGuard>
  );
}

/**
 * What a place's own website says (phase C): a "Read their website" button until someone asks; then the details
 * with the page they came from and when. Information only: a place never becomes bookable from it.
 */
export function SiteDetails({ p, onAsked }: { p: Place; onAsked: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (p.source !== "openstreetmap" || !p.website || !p.place_id) return null;
  const s = p.site;

  async function ask() {
    setBusy(true);
    setError("");
    try {
      await api(`/api/places/${p.place_id}/read-website/`, { method: "POST" });
      onAsked();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (s && (s.status === "pending" || s.status === "running")) {
    return <p role="status" className="mt-2 text-xs text-sky-800">Reading their website…</p>;
  }
  return (
    <div className="mt-2 space-y-1">
      {s?.read_at && (
        <section aria-label={`From ${p.name}'s website`} className="space-y-1 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
          <p className="font-[650] text-[#00295c]">From their website</p>
          {s.phones && s.phones.length > 0 && <p>Phone: {s.phones.join(", ")}</p>}
          {s.hours && <p>{s.hours}</p>}
          {s.address && <p>Address: {s.address}</p>}
          {s.services && s.services.length > 0 && (
            <ul aria-label="Services" className="flex flex-wrap gap-1 pt-0.5">
              {s.services.map((x) => <li key={x} className="chip px-2 py-0.5 text-[11px]">{x}</li>)}
            </ul>
          )}
          {s.tests && s.tests.length > 0 && (
            <>
              <p className="pt-1 font-[650] text-[#00295c]">Tests and prices ({s.tests.length})</p>
              <ul aria-label="Tests and prices" className="space-y-0.5">
                {s.tests.slice(0, 12).map((t) => <li key={t.name}>{t.name} · ₹{Number(t.price).toLocaleString("en-IN")}</li>)}
              </ul>
              {s.tests.length > 12 && <p>and {s.tests.length - 12} more on their website</p>}
              <p className="text-slate-400">As their website lists them: call to confirm. Not bookable on MediConnect.</p>
            </>
          )}
          {!s.phones?.length && !s.hours && !s.address && !s.services?.length && !s.tests?.length && (
            <p>Their website didn&apos;t list phone, hours or tests in a way we could read.</p>
          )}
          <p className="text-slate-400">
            Read {new Date(s.read_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })} from{" "}
            <a href={s.source_url} target="_blank" rel="noopener noreferrer" className="underline">their page ↗</a>
          </p>
        </section>
      )}
      {s && (s.status === "failed" || s.status === "blocked") && <p className="text-xs text-slate-500">{s.message}</p>}
      {(!s || (s.status !== "done" && !s.read_at)) && s?.status !== "blocked" && (
        <button onClick={ask} disabled={busy} className="btn-outline px-3 py-1.5 text-xs">{busy ? "Asking…" : "Read their website"}</button>
      )}
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    </div>
  );
}
