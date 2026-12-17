"use client";

import { useHighlight } from "@/lib/highlight";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { fmtTime, isoDate } from "@/lib/types";
import { EmptyState, Panel, SkeletonRows } from "./DashboardShell";
import Icon from "./Icons";
import PageHeader from "./PageHeader";
import RoleGuard from "./RoleGuard";
import TimeSelect, { fmt12 } from "./TimeSelect";

/**
 * Home sample collection (owner request 2026-11-30, lab & pharmacy Step 4).
 * - HomePicker: the patient picks a day, a free 30-minute time, and gives the address and phone.
 * - LabHomePage: the lab sets its weekly collection hours and sees its upcoming (and past) home visits.
 * The server decides what is free and picks the collector (labs/home.py).
 */

export type HomeChoice = { slot_start: string; address: string; phone: string };
const DAYS_AHEAD = 14;

function nextDays(n: number) {
  const out: Date[] = [];
  const d = new Date();
  for (let i = 0; i < n; i++) {
    out.push(new Date(d.getFullYear(), d.getMonth(), d.getDate() + i));
  }
  return out;
}

/** Day chips → free times → address and phone. Calls onChange with a full choice, or null while incomplete. */
export function HomePicker({ labId, onChange, defaultPhone = "" }: { labId: number; onChange: (c: HomeChoice | null) => void; defaultPhone?: string }) {
  const days = nextDays(DAYS_AHEAD);
  const [day, setDay] = useState(isoDate(days[1]));
  const [slots, setSlots] = useState<{ start: string; end: string }[] | null>(null);
  const [slot, setSlot] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState(defaultPhone);

  useEffect(() => {
    setSlots(null);
    setSlot("");
    api<{ start: string; end: string }[]>(`/api/labs/${labId}/home-slots/?date=${day}`).then(setSlots).catch(() => setSlots([]));
  }, [labId, day]);

  useEffect(() => {
    onChange(slot && address.trim().length >= 10 && phone.trim() ? { slot_start: slot, address, phone } : null);
  }, [slot, address, phone, onChange]);

  return (
    <div className="space-y-3 rounded-xl bg-slate-50 p-4">
      <div role="group" aria-label="Day" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
        {days.map((d) => {
          const v = isoDate(d);
          return (
            <button key={v} type="button" onClick={() => setDay(v)} aria-pressed={day === v}
                    className={`shrink-0 rounded-xl border px-3 py-2 text-center text-xs ${day === v ? "border-teal-600 bg-teal-600 text-white" : "border-slate-200 bg-white text-slate-700"}`}>
              <span className="block font-[650]">{d.toLocaleDateString("en-IN", { weekday: "short" })}</span>
              <span className="block">{d.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}</span>
            </button>
          );
        })}
      </div>
      {slots === null ? (
        <SkeletonRows rows={1} />
      ) : slots.length === 0 ? (
        <p className="text-sm text-slate-500">No free times that day. Try another day.</p>
      ) : (
        <div role="radiogroup" aria-label="Time" className="flex flex-wrap gap-2">
          {slots.map((s) => (
            <button key={s.start} type="button" role="radio" aria-checked={slot === s.start} onClick={() => setSlot(s.start)}
                    className={`rounded-full border px-3 py-1.5 text-sm ${slot === s.start ? "border-teal-600 bg-teal-600 text-white" : "border-slate-200 bg-white text-slate-700 hover:border-slate-300"}`}>
              {fmtTime(s.start)}
            </button>
          ))}
        </div>
      )}
      <label className="block text-sm font-medium text-slate-700">
        Address for the visit
        <textarea className="input mt-1" rows={2} maxLength={300} placeholder="House / flat, street, area, city" value={address} onChange={(e) => setAddress(e.target.value)} />
      </label>
      <label className="block text-sm font-medium text-slate-700">
        Phone for the collector
        <input className="input mt-1" type="tel" maxLength={20} value={phone} onChange={(e) => setPhone(e.target.value)} />
      </label>
      <p className="text-xs text-slate-500">Only the lab sees this address and phone. A collector comes in the 30 minutes from the time you pick.</p>
    </div>
  );
}

/* ---------- The lab's Home Collection page ---------- */

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
type Block = { weekday: number; start_time: string; end_time: string };
type Visit = {
  id: number; order: number; slot_start: string; slot_end: string; status: "booked" | "done" | "cancelled"; status_label: string;
  collector_name: string; address: string; phone: string; cancel_reason: string; patient: { name: string; patient_id: string | null };
  tests: string[]; order_status: string;
};

export function LabHomePage() {
  const [when, setWhen] = useState<"upcoming" | "past">("upcoming");
  const [visits, setVisits] = useState<Visit[] | null>(null);
  useHighlight(visits); // a notification may open one visit (#lab-visit-<id>)
  const [error, setError] = useState("");
  const load = useCallback(() => {
    setVisits(null);
    api<Visit[]>(`/api/lab/home-visits/?when=${when}`).then(setVisits).catch((e) => setError(errorMessage(e)));
  }, [when]);
  useEffect(load, [load]);

  // Group by day, e.g. "Wed, 2 Dec".
  const groups: [string, Visit[]][] = [];
  for (const v of visits ?? []) {
    const key = new Date(v.slot_start).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
    const g = groups.find(([k]) => k === key);
    if (g) g[1].push(v);
    else groups.push([key, [v]]);
  }

  return (
    <RoleGuard role="lab">
      <PageHeader icon="pin" title="Home Collection"
                  subtitle="Set when your collectors visit homes. Patients book a 30-minute time; a free phlebotomist or lab technician is assigned." />
      <div className="mt-6 space-y-6">
        {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
        <HoursEditor />
        <Panel title={when === "upcoming" ? `Upcoming visits${visits ? ` (${visits.length})` : ""}` : "Past and cancelled visits"}>
          <div role="group" aria-label="Show" className="mb-4 inline-flex rounded-xl bg-white p-1 shadow-sm ring-1 ring-slate-200">
            {(["upcoming", "past"] as const).map((w) => (
              <button key={w} onClick={() => setWhen(w)} aria-pressed={when === w}
                      className={`rounded-lg px-3 py-1.5 text-sm ${when === w ? "bg-teal-600 font-[650] text-white" : "text-slate-600 hover:bg-slate-100"}`}>
                {w === "upcoming" ? "Upcoming" : "Past"}
              </button>
            ))}
          </div>
          {visits === null ? <SkeletonRows rows={3} /> : visits.length === 0 ? (
            <EmptyState icon="pin" title={when === "upcoming" ? "No home visits booked" : "No past visits"} />
          ) : (
            <div className="space-y-5">
              {groups.map(([day, list]) => (
                <section key={day} aria-label={day}>
                  <h3 className="mb-2 text-xs font-[650] uppercase tracking-wide text-slate-400">{day}</h3>
                  <ul className="divide-y divide-slate-100 rounded-xl border border-slate-100">
                    {list.map((v) => (
                      <li key={v.id} id={`lab-visit-${v.id}`} aria-label={`Visit to ${v.patient.name}`} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-start">
                        <span className="w-40 shrink-0 whitespace-nowrap text-sm font-[650] text-[#00295c]">{fmtTime(v.slot_start)}–{fmtTime(v.slot_end)}</span>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-[650] text-[#00295c]">
                            {v.patient.name} <span className="font-mono text-xs font-normal text-slate-500">{v.patient.patient_id}</span>
                          </p>
                          <p className="text-xs text-slate-600">{v.address} · {v.phone}</p>
                          <p className="text-xs text-slate-500">{v.tests.join(", ")} · Collector: {v.collector_name}</p>
                          {v.status === "cancelled" && v.cancel_reason && <p className="text-xs text-slate-500">Cancelled: {v.cancel_reason}</p>}
                        </div>
                        <span className={`self-start rounded-full px-2.5 py-0.5 text-[11px] font-[650] ring-1 ${
                          v.status === "booked" ? "bg-indigo-50 text-indigo-700 ring-indigo-200" : v.status === "done" ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : "bg-slate-100 text-slate-500 ring-slate-200"}`}>
                          {v.status_label}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              {when === "upcoming" && (
                <p className="text-xs text-slate-500">After the visit, open the order on Test Orders and press Sample collected (the collector is filled in).</p>
              )}
            </div>
          )}
        </Panel>
      </div>
    </RoleGuard>
  );
}

function HoursEditor() {
  const [blocks, setBlocks] = useState<Block[] | null>(null);
  const [collectors, setCollectors] = useState<{ id: number; name: string; kind: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api<{ hours: Block[]; collectors: typeof collectors }>("/api/lab/home-hours/")
      .then((d) => { setBlocks(d.hours); setCollectors(d.collectors); })
      .catch((e) => setError(errorMessage(e)));
  }, []);

  const set = (i: number, patch: Partial<Block>) => { setSaved(false); setBlocks((blocks ?? []).map((b, k) => (k === i ? { ...b, ...patch } : b))); };

  async function save() {
    setBusy(true);
    setError("");
    try {
      const d = await api<{ hours: Block[] }>("/api/lab/home-hours/", { method: "PUT", body: JSON.stringify({ hours: blocks }) });
      setBlocks(d.hours);
      setSaved(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Collection hours">
      {blocks === null ? <SkeletonRows rows={2} /> : (
        <div className="space-y-3">
          <p className="text-sm text-slate-600">
            {collectors.length === 0 ? (
              <span className="text-amber-800">No collectors yet: add a phlebotomist or lab technician on Employees, or patients won&apos;t see any free times.</span>
            ) : (
              <>Collectors: {collectors.map((c) => c.name).join(", ")} ({collectors.length} visit{collectors.length === 1 ? "" : "s"} at the same time).</>
            )}
          </p>
          {blocks.length === 0 && <p className="text-sm text-slate-500">No hours yet: patients can&apos;t book home visits.</p>}
          <ul className="space-y-2">
            {blocks.map((b, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2">
                <select className="input w-36 py-2" aria-label={`Block ${i + 1} day`} value={b.weekday} onChange={(e) => set(i, { weekday: Number(e.target.value) })}>
                  {WEEKDAYS.map((d, k) => <option key={d} value={k}>{d}</option>)}
                </select>
                <TimeSelect label={`Block ${i + 1} from`} value={b.start_time} onChange={(v) => set(i, { start_time: v })} />
                <span className="text-sm text-slate-500">to</span>
                <TimeSelect label={`Block ${i + 1} to`} value={b.end_time} onChange={(v) => set(i, { end_time: v })} />
                <button type="button" onClick={() => { setSaved(false); setBlocks(blocks.filter((_, k) => k !== i)); }}
                        className="btn-ghost px-3 py-1.5 text-xs text-red-700" aria-label={`Remove block ${i + 1}`}>Remove</button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => { setSaved(false); setBlocks([...blocks, { weekday: 0, start_time: "07:00", end_time: "10:00" }]); }}
                    className="btn-outline px-3 py-1.5 text-xs">+ Add hours</button>
            <button type="button" onClick={() => { setSaved(false); setBlocks(Array.from({ length: 7 }, (_, k) => ({ weekday: k, start_time: "07:00", end_time: "10:00" }))); }}
                    className="btn-ghost px-3 py-1.5 text-xs">Every day 7–10 AM</button>
          </div>
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
          {saved && <p role="status" className="text-sm text-teal-700">Hours saved.</p>}
          <button type="button" onClick={save} disabled={busy} className="btn-solid rounded-xl px-5 py-2.5">
            <Icon name="clock" className="h-4 w-4" /> {busy ? "Saving…" : "Save hours"}
          </button>
          {blocks.length > 0 && (
            <p className="text-xs text-slate-400">
              {WEEKDAYS.map((d, k) => {
                const day = blocks.filter((b) => b.weekday === k);
                return day.length ? `${d.slice(0, 3)} ${day.map((b) => `${fmt12(b.start_time)}–${fmt12(b.end_time)}`).join(", ")}` : null;
              }).filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
      )}
    </Panel>
  );
}

