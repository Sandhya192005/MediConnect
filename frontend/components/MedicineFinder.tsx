"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { directionsUrl } from "@/lib/directions";
import { fmtMoney, type LatLng } from "@/lib/types";
import { EmptyState, IconTile, Panel, SkeletonRows } from "./DashboardShell";
import Icon from "./Icons";
import PageHeader from "./PageHeader";
import RoleGuard from "./RoleGuard";

const HospitalMap = dynamic(() => import("./HospitalMap"), {
  ssr: false,
  loading: () => <div className="h-[360px] animate-pulse rounded-xl bg-slate-100" />,
});

/**
 * Find a Medicine (owner request 2026-11-30, lab & pharmacy Step 9): which pharmacy on MediConnect, near me or in
 * my city, has it in stock. Only "In stock" is shown, never how many. The server checks connected pharmacies and
 * unexpired stock (PostgreSQL); Elasticsearch only helps with names and typos.
 */

type Result = {
  pharmacy: { id: number; name: string; address: string; city: string; phone: string; latitude: number | null; longitude: number | null;
              location_verified: boolean; distance_km: number | null };
  medicines: { id: number; name: string; generic_name: string; form: string; prescription_required: boolean; price: number | string; in_stock: true }[];
};

export default function MedicineFinderPage() {
  const [q, setQ] = useState("");
  const [here, setHere] = useState<LatLng | null>(null);
  const [city, setCity] = useState("");
  const [radius, setRadius] = useState(10);
  const [data, setData] = useState<{ degraded: boolean; results: Result[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [locating, setLocating] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);

  function locate() {
    if (!navigator.geolocation) return setError("This browser can't share your location. Type your city instead.");
    setLocating(true);
    setError("");
    navigator.geolocation.getCurrentPosition(
      (p) => { setHere({ lat: p.coords.latitude, lng: p.coords.longitude }); setLocating(false); },
      () => { setError("Location wasn't shared. Type your city instead."); setLocating(false); },
      { timeout: 10000 },
    );
  }

  async function search(e?: React.FormEvent) {
    e?.preventDefault();
    if (q.trim().length < 2) return;
    setBusy(true);
    setError("");
    setSelected(null);
    const p = new URLSearchParams({ q: q.trim(), ...(here ? { lat: String(here.lat), lng: String(here.lng), radius_km: String(radius) } : city.trim() ? { city: city.trim() } : {}) });
    try {
      setData(await api(`/api/pharmacies/find/?${p}`));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  // Search again when the place or the radius changes (after a first search).
  useEffect(() => {
    if (data) search();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [here, radius]);

  return (
    <RoleGuard role="patient">
      <PageHeader icon="pill" title="Find a Medicine" subtitle="See which pharmacies on MediConnect have it in stock, near you or in your city." />
      <div className="mt-6 space-y-6">
        <form onSubmit={search} className="dash-card space-y-3 p-5">
          <div className="flex flex-col gap-2 sm:flex-row">
            <input className="input flex-1 rounded-xl py-2.5" placeholder="Medicine name, brand or generic (e.g. paracetamol, Dolo 650)" aria-label="Medicine"
                   value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy || q.trim().length < 2}><Icon name="search" className="h-4 w-4" /> {busy ? "Searching…" : "Find"}</button>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {here ? (
              <>
                <span className="rounded-full bg-teal-50 px-3 py-1 text-teal-700"><Icon name="pin" className="mr-1 inline h-3.5 w-3.5" />Near you</span>
                <label className="flex items-center gap-1 text-slate-600">within
                  <select className="input w-auto py-1" aria-label="Distance" value={radius} onChange={(e) => setRadius(Number(e.target.value))}>
                    {[2, 5, 10, 20, 50].map((r) => <option key={r} value={r}>{r} km</option>)}
                  </select>
                </label>
                <button type="button" onClick={() => setHere(null)} className="text-xs font-medium text-teal-700 underline">Use a city instead</button>
              </>
            ) : (
              <>
                <button type="button" onClick={locate} disabled={locating} className="btn-outline px-3 py-1.5 text-xs">
                  <Icon name="pin" className="h-3.5 w-3.5" /> {locating ? "Finding you…" : "Near me"}
                </button>
                <span className="text-slate-400">or</span>
                <input className="input w-44 py-1.5" placeholder="City (optional)" aria-label="City" value={city} onChange={(e) => setCity(e.target.value)} />
              </>
            )}
          </div>
          <p className="text-xs text-slate-400">Your location is used only for this search (to measure distances); it isn&apos;t saved to your account.</p>
        </form>
        {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}

        {busy && !data ? <SkeletonRows rows={3} /> : data && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <Panel title={`Pharmacies with it in stock (${data.results.length})`}>
              {data.degraded && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">Simple search for now: check the spelling.</p>}
              {data.results.length === 0 ? (
                <EmptyState icon="pill" title="No pharmacy has it in stock here"
                            text={here ? "Try a bigger distance or another spelling." : "Try another spelling, or share your location."} />
              ) : (
                <ul className="space-y-3">
                  {data.results.map(({ pharmacy: p, medicines }) => (
                    <li key={p.id} aria-label={p.name} className={`rounded-xl border p-4 ${selected === p.id ? "border-amber-400 bg-amber-50/40" : "border-slate-100"}`}>
                      <div className="flex flex-wrap items-start gap-3">
                        <IconTile icon="pill" tone="teal" size="sm" />
                        <div className="min-w-0 flex-1">
                          <p className="font-[650] text-[#00295c]">{p.name}</p>
                          <p className="text-xs text-slate-500">
                            {[p.address, p.city].filter(Boolean).join(", ")}{p.distance_km !== null && ` · ${p.distance_km} km away`}
                            {p.phone && <> · <a href={`tel:${p.phone.replace(/\s+/g, "")}`} className="text-teal-700 underline">{p.phone}</a></>}
                          </p>
                        </div>
                      </div>
                      <ul className="mt-2 space-y-1">
                        {medicines.map((m) => (
                          <li key={m.id} className="flex flex-wrap items-center gap-2 text-sm">
                            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-[650] text-emerald-700">In stock</span>
                            <span className="text-[#00295c]">{m.name}</span>
                            <span className="text-xs text-slate-500">{m.generic_name && `${m.generic_name} · `}{m.form} · {fmtMoney(m.price)} each</span>
                            {m.prescription_required && <span className="rounded-full bg-indigo-50 px-1.5 text-[10px] font-[650] text-indigo-700" title="Bring your prescription">Rx · bring your prescription</span>}
                          </li>
                        ))}
                      </ul>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <a href={directionsUrl(p.name, p)} target="_blank" rel="noopener noreferrer" className="btn-outline px-3 py-1.5 text-xs">Get directions ↗</a>
                        {p.latitude !== null && <button onClick={() => setSelected(p.id)} className="btn-ghost px-3 py-1.5 text-xs">Show on map</button>}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-3 text-xs text-slate-400">Stock changes during the day. Call the pharmacy before you go.</p>
            </Panel>
            <Panel title="Map">
              <HospitalMap
                hospitals={data.results.map(({ pharmacy: p }) => ({ id: p.id, name: p.name, address: p.address, city: p.city, latitude: p.latitude,
                                                                    longitude: p.longitude, location_verified: p.location_verified, distance_km: p.distance_km }))}
                user={here} radiusKm={here ? radius : undefined} selectedId={selected} onSelect={setSelected} viewHref={null} height={360}
              />
            </Panel>
          </div>
        )}
      </div>
    </RoleGuard>
  );
}
