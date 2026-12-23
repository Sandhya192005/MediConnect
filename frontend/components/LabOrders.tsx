"use client";

import { useHighlight } from "@/lib/highlight";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { directionsUrl } from "@/lib/directions";
import { matchesSearch } from "@/lib/search";
import {
  fmtDate,
  fmtDateTime,
  fmtRupees,
  fmtTime,
  LAB_STEPS,
  type ConnectedLab,
  type LabOrder,
  type LabRecommendation,
  type LabResult,
} from "@/lib/types";
import Icon from "./Icons";
import { HomePicker, type HomeChoice } from "./LabHome";
import { EmptyState, IconTile, Panel, SkeletonRows } from "./DashboardShell";
import PageHeader, { Logo } from "./PageHeader";
import RoleGuard from "./RoleGuard";

/**
 * Book Lab Test for patients (named Lab Tests until 2026-12-23; owner request 2026-11-30, lab & pharmacy Step 3), the doctor's Recommend Tests
 * (owner decision 2026-12-01: the doctor names the tests, the patient picks the lab), and the pieces the lab's
 * own pages share: the status steps, the results table and the status pill.
 */

/* ---------- Shared pieces ---------- */

const PILL: Record<LabOrder["status"], string> = {
  ordered: "bg-indigo-50 text-indigo-700 ring-indigo-200",
  sample_collected: "bg-sky-50 text-sky-700 ring-sky-200",
  processing: "bg-amber-50 text-amber-800 ring-amber-200",
  report_ready: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  cancelled: "bg-slate-100 text-slate-500 ring-slate-200",
};

/** `patient`: the patient's wording, "Completed" once the report is in (owner request 2026-12-07). */
export function LabStatusPill({ order, patient = false }: { order: LabOrder; patient?: boolean }) {
  return (
    <span data-testid="lab-status" className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-[650] ring-1 ${PILL[order.status]}`}>
      {patient && order.status === "report_ready" ? "Completed" : order.status_label}
    </span>
  );
}

/**
 * The order's timeline: Ordered → Sample collected → Processing → Report ready ("Completed" for the patient,
 * owner request 2026-12-07), a dot per step joined by a line, with the time of each step done.
 */
export function LabSteps({ order, patient = false }: { order: LabOrder; patient?: boolean }) {
  if (order.status === "cancelled") {
    return (
      <p className="rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-600">
        Cancelled{order.cancelled_at && ` on ${fmtDate(order.cancelled_at)}`}{order.cancel_reason && `: ${order.cancel_reason}`}
      </p>
    );
  }
  const at: Record<string, string | null> = {
    ordered: order.created_at, sample_collected: order.sample_collected_at, processing: order.processing_at,
    report_ready: order.report_ready_at,
  };
  const reached = LAB_STEPS.findIndex((s) => s.status === order.status);
  return (
    <ol className="flex items-start" aria-label="Progress">
      {LAB_STEPS.map((s, i) => {
        const done = i <= reached;
        const label = patient && s.status === "report_ready" ? "Completed" : s.label;
        return (
          <li key={s.status} aria-current={i === reached ? "step" : undefined} className="relative flex min-w-0 flex-1 flex-col items-center text-center">
            {/* The line from the previous step's dot to this one: blue once this step is reached. */}
            {i > 0 && <span aria-hidden="true" className={`absolute right-1/2 top-3 h-0.5 w-full -translate-y-1/2 ${done ? "bg-teal-600" : "bg-slate-200"}`} />}
            <span aria-hidden="true" className={`relative z-10 flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-[650] ${
              done ? "bg-teal-600 text-white" : "border-2 border-slate-200 bg-white text-slate-400"}`}>
              {done ? <Icon name="check" className="h-3.5 w-3.5" /> : i + 1}
            </span>
            <span className={`mt-1.5 block max-w-full truncate px-1 text-[11px] ${done ? "font-[650] text-[#00295c]" : "text-slate-400"}`}>{label}</span>
            {done && at[s.status] && <span className="block max-w-full truncate px-1 text-[10px] text-slate-400">{fmtDateTime(at[s.status]!)}</span>}
          </li>
        );
      })}
    </ol>
  );
}

const range = (r: Pick<LabResult, "normal_low" | "normal_high">) =>
  r.normal_low !== null && r.normal_high !== null ? `${num(r.normal_low)}–${num(r.normal_high)}`
    : r.normal_low !== null ? `≥ ${num(r.normal_low)}` : r.normal_high !== null ? `≤ ${num(r.normal_high)}` : "—";
export const num = (v: string) => String(+Number(v).toFixed(3));

/** The values of one order. High / Low are written out in words (never colour alone). */
export function ResultsTable({ order }: { order: LabOrder }) {
  const rows = order.items.flatMap((i) => (i.results ?? []).map((r) => ({ test: i.name, ...r })));
  if (rows.length === 0) return null;
  const several = order.items.length > 1; // the Test column only helps when the order has more than one test
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="text-xs text-slate-400">
            <th className="py-1.5 pr-3 font-medium">Value</th>
            <th className="py-1.5 pr-3 font-medium">Result</th>
            <th className="py-1.5 pr-3 font-medium">Normal range</th>
            {several && <th className="py-1.5 font-medium">Test</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="py-1.5 pr-3 text-[#00295c]">{r.name}</td>
              <td className="whitespace-nowrap py-1.5 pr-3">
                <span className="font-[650] text-[#00295c]">{num(r.value)} {r.unit}</span>
                {(r.flag === "high" || r.flag === "low") && (
                  <span className={`ml-2 rounded-full px-1.5 py-0.5 text-[10px] font-[650] ${r.flag === "high" ? "bg-rose-50 text-rose-700" : "bg-amber-50 text-amber-800"}`}>
                    {r.flag === "high" ? "▲ High" : "▼ Low"}
                  </span>
                )}
              </td>
              <td className="whitespace-nowrap py-1.5 pr-3 text-slate-500">{range(r)} {r.unit}</td>
              {several && <td className="py-1.5 text-xs text-slate-500">{r.test}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One order, as patients and doctors see it. */
function OrderCard({ order, viewer, onChange }: { order: LabOrder; viewer: "patient" | "doctor"; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function cancel() {
    if (!window.confirm("Cancel this lab order?")) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/labs/orders/${order.id}/cancel/`, { method: "POST" });
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li id={`lab-order-${order.id}`} aria-label={`Order ${order.id}`} className="space-y-3 rounded-xl border border-slate-100 p-4">
      <div className="flex flex-wrap items-start gap-3">
        <IconTile icon="flask" tone="rose" size="sm" />
        <div className="min-w-0 flex-1">
          <p className="font-[650] text-[#00295c]">{order.items.map((i) => i.name).join(", ")}</p>
          <p className="text-xs text-slate-500">
            {viewer === "doctor" && <>{order.patient.name} · <span className="font-mono">{order.patient.patient_id}</span> · </>}
            {order.lab.name}, {order.lab.city}
            {order.lab.phone && ` · ${order.lab.phone}`} · {fmtRupees(order.total)}
            {order.sample_id && <> · Sample <span className="font-mono">{order.sample_id}</span></>}
          </p>
          <p className="text-xs text-slate-400">
            {order.source_label}{order.ordered_by_name && viewer === "patient" && order.source === "doctor" && ` (${order.ordered_by_name})`} · {fmtDate(order.created_at)}
            {order.referred_by_hospital_name && ` · prescription from ${order.referred_by_hospital_name} (shared with them)`}
          </p>
        </div>
        <LabStatusPill order={order} patient={viewer === "patient"} />
      </div>
      <LabSteps order={order} patient={viewer === "patient"} />
      <HomeVisitLine order={order} />
      {viewer === "patient" && <HomeVisitActions order={order} onChange={onChange} />}
      {order.status === "report_ready" && viewer === "patient" && (
        // Book Lab Test is for booking and following tests (owner request 2026-12-07): the report itself is a file
        // in My Medical Records, where the values are.
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl bg-teal-50 px-3 py-2 text-sm text-teal-800">
          <Icon name="check" className="h-4 w-4" /> Completed{order.report_ready_at && ` on ${fmtDate(order.report_ready_at)}`}.
          <Link href="/patient/records" className="font-[650] underline">View the report in My Medical Records</Link>
        </p>
      )}
      {order.status === "report_ready" && viewer === "doctor" && (
        <div className="space-y-2">
          <ResultsTable order={order} />
          <p className="text-xs text-slate-500">
            {order.verified_by_name && `Checked by ${order.verified_by_name}. `}
            The full report is in the patient&apos;s records.
          </p>
        </div>
      )}
      {order.bill && viewer === "patient" && (
        <p className="text-xs text-slate-500">
          Bill <span className="font-mono">{order.bill.number}</span> · {fmtRupees(order.bill.total)} · {order.bill.status_label} (see My Payments)
        </p>
      )}
      {order.notes && <p className="text-xs text-slate-500">Note: {order.notes}</p>}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {order.can_cancel && (
        <button onClick={cancel} disabled={busy} className="btn border border-red-200 bg-white px-3 py-1.5 text-xs text-red-700 hover:bg-red-50">
          Cancel order
        </button>
      )}
    </li>
  );
}

/** The home visit, in one line: when, who, where (the address only for the patient and the lab). */
export function HomeVisitLine({ order }: { order: LabOrder }) {
  const v = order.home_visit;
  if (!v) return null;
  const when = `${new Date(v.slot_start).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })}, ${fmtTime(v.slot_start)}–${fmtTime(v.slot_end)}`;
  return (
    <p data-testid="home-visit" className={`rounded-xl px-3 py-2 text-sm ${v.status === "booked" ? "bg-teal-50 text-[#00295c]" : "bg-slate-50 text-slate-600"}`}>
      <span className="font-[650]">Home visit {v.status === "booked" ? "" : `(${v.status_label.toLowerCase()}) `}</span>
      {when} · {v.collector_name}
      {v.address && <span className="block text-xs text-slate-500">{v.address}{v.phone && ` · ${v.phone}`}</span>}
      {v.status === "cancelled" && v.cancel_reason && <span className="block text-xs text-slate-500">Cancelled: {v.cancel_reason}</span>}
    </p>
  );
}

/** The patient books a home visit for an open order (e.g. one a doctor placed), or cancels the booked one. */
function HomeVisitActions({ order, onChange }: { order: LabOrder; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<HomeChoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pick = useCallback((c: HomeChoice | null) => setChoice(c), []);
  const booked = order.home_visit?.status === "booked" && order.status === "ordered";
  if (!order.home_possible && !booked) return null;

  async function run(method: "POST" | "DELETE") {
    if (method === "DELETE" && !window.confirm("Cancel the home visit? Your order stays open.")) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/labs/orders/${order.id}/home/`, { method, ...(method === "POST" && { body: JSON.stringify(choice) }) });
      setOpen(false);
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      {booked ? (
        <button onClick={() => run("DELETE")} disabled={busy} className="text-xs font-medium text-red-700 hover:underline">Cancel home visit</button>
      ) : !open ? (
        <button onClick={() => setOpen(true)} className="btn-outline px-3 py-1.5 text-xs">Book home collection</button>
      ) : (
        <>
          <HomePicker labId={order.lab.id} onChange={pick} />
          <div className="flex gap-2">
            <button onClick={() => run("POST")} disabled={busy || !choice} className="btn-solid px-4 py-2 text-sm">{busy ? "Booking…" : "Book this time"}</button>
            <button onClick={() => setOpen(false)} className="btn-ghost px-4 py-2 text-sm">Not now</button>
          </div>
        </>
      )}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </div>
  );
}

/** A lab test's name matches a recommended name when one contains the other (labs name tests their own way). */
const sameTest = (a: string, b: string) => {
  const x = a.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(), y = b.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return x === y || (x.length > 2 && y.length > 2 && (x.includes(y) || y.includes(x)));
};

/** The patient picks a connected lab and its tests; with a doctor's recommendation, its tests are ticked for them. */
/** "12, Swamy Nagar, Chennai": the address, plus the city only if the address doesn't already name it. */
function placeLine(l: { address: string; city: string }) {
  if (!l.address) return l.city;
  return l.city && !l.address.toLowerCase().includes(l.city.toLowerCase()) ? `${l.address}, ${l.city}` : l.address;
}

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** "6:30 am": a lab's collection time for patients. */
function clock(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

function OrderForm({ onPlaced, rec, onClearRec, onOpenChange }: {
  onPlaced: () => void; rec?: LabRecommendation | null; onClearRec?: () => void; onOpenChange?: (open: boolean) => void;
}) {
  const viewer = "patient" as const;
  const [labs, setLabs] = useState<ConnectedLab[] | null>(null);
  const [q, setQ] = useState("");
  const [labId, setLabId] = useState<number | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [testQ, setTestQ] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [atHome, setAtHome] = useState(false);
  const [home, setHome] = useState<HomeChoice | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      api<ConnectedLab[]>(`/api/labs/${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`).then(setLabs).catch((e) => setError(errorMessage(e)));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  const lab = labs?.find((l) => l.id === labId) ?? null;
  const isOpen = lab !== null;
  useEffect(() => { onOpenChange?.(isOpen); }, [isOpen, onOpenChange]);
  // A recommendation: tick the lab's tests that match its names, and say which ones this lab doesn't offer.
  const missing = rec && lab ? rec.tests.filter((n) => !lab.tests.some((t) => sameTest(t.name, n))) : [];
  function chooseLab(id: number) {
    setLabId(id);
    setTestQ("");
    setDone("");
    setError("");
    const l = labs?.find((x) => x.id === id);
    setPicked(rec && l ? l.tests.filter((t) => rec.tests.some((n) => sameTest(t.name, n))).map((t) => t.id) : []);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function closeLab() {
    setLabId(null);
    setPicked([]);
    setAtHome(false);
    setDone("");
    setError("");
  }
  const chosen = (lab?.tests ?? []).filter((t) => picked.includes(t.id));
  const total = useMemo(() => chosen.reduce((s, t) => s + Number(t.price), 0), [chosen]);
  // Step 4: home collection is possible when the lab has hours and every picked test allows it.
  const homeOk = viewer === "patient" && !!lab?.home_collection && picked.length > 0 && chosen.every((t) => t.home_collection);
  const pickHome = useCallback((c: HomeChoice | null) => setHome(c), []);

  async function place(e: React.FormEvent) {
    e.preventDefault();
    if (!lab) return;
    setBusy(true);
    setError("");
    setDone("");
    try {
      await api("/api/labs/orders/", {
        method: "POST",
        body: JSON.stringify({ lab: lab.id, tests: picked, notes, ...(rec && { recommendation: rec.id }),
                               ...(homeOk && atHome && home && { home }) }),
      });
      setDone(`Ordered at ${lab.name}. ${homeOk && atHome ? "A collector will come at the time you picked." : "Go to the lab with your patient ID; they'll take it from there."} It's in My lab orders.`);
      onClearRec?.();
      setAtHome(false);
      setPicked([]);
      setNotes("");
      onPlaced();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  // ---- The search: every connected lab, each with Open ----
  if (!lab) {
    return (
      <Panel title={rec ? "Book the recommended tests" : "Book a lab test"}>
        <div className="space-y-4" id="book-lab-test">
          {rec && (
            <div className="flex flex-wrap items-start justify-between gap-2 rounded-xl bg-teal-50 px-3.5 py-3 text-sm text-[#00295c]">
              <span><span className="font-[650]">{rec.doctor_name} recommends:</span> {rec.tests.join(", ")}. Open any lab below.</span>
              <button type="button" onClick={onClearRec} className="text-xs font-medium text-teal-700 hover:underline">Book other tests instead</button>
            </div>
          )}
          <label className="block text-sm font-medium text-slate-700">
            Find a lab
            <input className="input mt-1" placeholder="Lab name, city or test (e.g. thyroid)" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          {labs === null ? (
            <SkeletonRows rows={2} />
          ) : labs.length === 0 ? (
            <EmptyState icon="flask" title="No labs found" text="Only labs connected with MediConnect are listed." />
          ) : (
            <ul aria-label="Labs" className="space-y-2">
              {labs.map((l) => (
                <li key={l.id} aria-label={l.name} className="flex items-center gap-3 rounded-xl border border-slate-200 p-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-blue-50 text-[#1f4f9e]">
                    {l.logo_url ? <Logo src={l.logo_url} /> : <Icon name="flask" className="h-5 w-5" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-[650] text-[#00295c]">{l.name}</p>
                    <p className="truncate text-xs text-slate-500">
                      {placeLine(l)} · {l.tests.length} test{l.tests.length === 1 ? "" : "s"}
                      {l.home_collection && " · Home collection"}
                    </p>
                  </div>
                  <button type="button" onClick={() => chooseLab(l.id)} aria-label={`Open ${l.name}`}
                          className="btn-outline shrink-0 px-3 py-1.5 text-xs">Open</button>
                </li>
              ))}
            </ul>
          )}
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        </div>
      </Panel>
    );
  }

  // ---- The lab's profile: who they are, their tests, and the booking (owner request 2026-12-23) ----
  const cheapest = lab.tests.length ? Math.min(...lab.tests.map((t) => Number(t.price))) : null;
  const fastest = lab.tests.length ? Math.min(...lab.tests.map((t) => t.turnaround_hours)) : null;
  const shownTests = lab.tests.filter((t) => matchesSearch(testQ, [t.name, t.code, t.sample_type_label, t.preparation]));
  const hoursByDay = DAYS.map((d, i) => [d, lab.collection_hours.filter((h) => h.weekday === i)] as const).filter(([, hs]) => hs.length > 0);
  const directions = directionsUrl(lab.name, { address: lab.address, city: lab.city, latitude: lab.latitude, longitude: lab.longitude, location_verified: lab.location_verified });

  return (
    <form onSubmit={place} id="book-lab-test" aria-label={`Lab: ${lab.name}`} className="space-y-6">
      {/* Profile header */}
      <section aria-label="Lab profile" className="dash-card overflow-hidden p-0">
        <div className="h-20 bg-gradient-to-r from-[#00295c] via-[#1f4f9e] to-[#3b74c9]" />
        <div className="px-6 pb-6">
          <div className="-mt-10 flex flex-wrap items-end justify-between gap-4">
            <span className="flex h-20 w-20 items-center justify-center overflow-hidden rounded-2xl bg-white text-[#1f4f9e] shadow-md ring-4 ring-white">
              {lab.logo_url ? <Logo src={lab.logo_url} /> : <Icon name="flask" className="h-9 w-9" />}
            </span>
            <button type="button" onClick={closeLab} aria-label="Close lab" className="btn-outline bg-white px-4 py-2 text-sm">
              <Icon name="close" className="h-4 w-4" /> Close
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <h2 className="text-2xl font-[650] text-[#00295c]">{lab.name}</h2>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-[650] text-emerald-700 ring-1 ring-emerald-200">
              <Icon name="shield" className="h-3.5 w-3.5" /> On MediConnect
            </span>
          </div>
          <p className="mt-1 text-sm text-slate-600">
            Diagnostic laboratory{lab.hospital_name && <> · Part of <span className="font-medium text-[#00295c]">{lab.hospital_name}</span></>}
            {lab.connected_since && <> · On MediConnect since {new Date(lab.connected_since).toLocaleDateString("en-IN", { month: "long", year: "numeric" })}</>}
          </p>
          <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm text-slate-700">
            <span className="inline-flex items-center gap-1.5"><Icon name="pin" className="h-4 w-4 text-slate-400" /> {placeLine(lab)}</span>
            {lab.phone && (
              <a href={`tel:${lab.phone.replace(/\s/g, "")}`} className="inline-flex items-center gap-1.5 hover:text-[#1f4f9e]">
                <Icon name="phone" className="h-4 w-4 text-slate-400" /> {lab.phone}
              </a>
            )}
            <a href={directions} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 font-medium text-[#1f4f9e] hover:underline">
              <Icon name="map" className="h-4 w-4" /> Directions
            </a>
          </div>
          <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ["Tests available", String(lab.tests.length)],
              ["Prices from", cheapest === null ? "—" : fmtRupees(cheapest)],
              ["Fastest result", fastest === null ? "—" : `${fastest} hours`],
              ["Home collection", lab.home_collection ? "Available" : "Not offered"],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl bg-slate-50 px-4 py-3 ring-1 ring-slate-100">
                <dt className="text-xs text-slate-500">{k}</dt>
                <dd className="mt-0.5 text-base font-[650] text-[#00295c]">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {rec && (
        <div className="rounded-xl bg-teal-50 px-4 py-3 text-sm text-[#00295c]">
          <span className="font-[650]">{rec.doctor_name} recommends:</span> {rec.tests.join(", ")}. The matching tests are ticked.
        </div>
      )}
      {missing.length > 0 && (
        <p role="note" className="rounded-xl bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
          {lab.name} doesn&apos;t list {missing.join(", ")}. Tick the matching test yourself, or close and open another lab.
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        {/* Tests */}
        <section aria-label={`Tests Available in ${lab.name}`} className="dash-card p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-base font-[650] text-[#00295c]">Tests Available in {lab.name}</h3>
            {lab.tests.length > 5 && (
              <input type="search" className="input w-full py-2 sm:w-60" placeholder="Search tests" aria-label="Search tests"
                     value={testQ} onChange={(e) => setTestQ(e.target.value)} />
            )}
          </div>
          {lab.tests.length === 0 ? (
            <p className="text-sm text-slate-500">This lab hasn&apos;t listed its tests yet. Call them: {lab.phone || "no phone listed"}.</p>
          ) : shownTests.length === 0 ? (
            <p className="text-sm text-slate-500">No test matches &quot;{testQ}&quot;.</p>
          ) : (
            <ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-100">
              {shownTests.map((t) => {
                const on = picked.includes(t.id);
                return (
                  <li key={t.id} className={on ? "bg-teal-50/60" : ""}>
                    <label className="flex cursor-pointer items-start gap-3 px-4 py-3">
                      <input type="checkbox" className="mt-1 h-4 w-4 accent-teal-600" checked={on}
                             onChange={(e) => setPicked(e.target.checked ? [...picked, t.id] : picked.filter((x) => x !== t.id))} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-[650] text-[#00295c]">{t.name}</span>
                        <span className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-500">
                          <span>Sample: {t.sample_type_label}</span>
                          <span>Result in about {t.turnaround_hours} h</span>
                          {t.home_collection && lab.home_collection && <span className="font-medium text-teal-700">Home collection</span>}
                        </span>
                        {t.preparation && <span className="mt-1 block text-xs text-amber-800">Before the test: {t.preparation}</span>}
                      </span>
                      <span className="text-sm font-[650] tabular-nums text-[#00295c]">{fmtRupees(t.price)}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Booking + hours */}
        <div className="space-y-6 lg:sticky lg:top-24 lg:self-start">
          <section aria-label="Your booking" className="dash-card p-5">
            <h3 className="mb-3 text-base font-[650] text-[#00295c]">Your booking</h3>
            {chosen.length === 0 ? (
              <p className="text-sm text-slate-500">Tick the tests you need.</p>
            ) : (
              <ul className="space-y-1.5 text-sm">
                {chosen.map((t) => (
                  <li key={t.id} className="flex justify-between gap-3">
                    <span className="min-w-0 truncate text-slate-700">{t.name}</span>
                    <span className="tabular-nums text-slate-700">{fmtRupees(t.price)}</span>
                  </li>
                ))}
                <li className="flex justify-between gap-3 border-t border-slate-100 pt-2 font-[650] text-[#00295c]">
                  <span>Total</span><span className="tabular-nums" data-testid="lab-booking-total">{fmtRupees(total)}</span>
                </li>
              </ul>
            )}
            {homeOk && (
              <div className="mt-4 space-y-3">
                <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
                  <input type="checkbox" className="h-4 w-4 accent-teal-600" checked={atHome} onChange={(e) => setAtHome(e.target.checked)} />
                  Collect the sample at my home
                </label>
                {atHome && <HomePicker labId={lab.id} onChange={pickHome} />}
              </div>
            )}
            <label className="mt-4 block text-sm font-medium text-slate-700">
              Note to the lab <span className="font-normal text-slate-400">(optional)</span>
              <input className="input mt-1" maxLength={500} placeholder="e.g. I can come in the morning"
                     value={notes} onChange={(e) => setNotes(e.target.value)} />
            </label>
            {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
            {done && <p role="status" className="mt-3 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{done}</p>}
            <button className="btn-solid mt-4 w-full rounded-xl px-5 py-2.5" disabled={busy || picked.length === 0 || (homeOk && atHome && !home)}>
              {busy ? "Ordering…" : `Order ${picked.length || ""} test${picked.length === 1 ? "" : "s"}${picked.length ? ` · ${fmtRupees(total)}` : ""}`}
            </button>
            <p className="mt-2 text-xs text-slate-500">The lab sends you the bill (My Payments); your report goes to My Medical Records.</p>
          </section>

          {hoursByDay.length > 0 && (
            <section aria-label="Home collection hours" className="dash-card p-5">
              <h3 className="mb-3 flex items-center gap-2 text-base font-[650] text-[#00295c]">
                <Icon name="clock" className="h-4 w-4 text-slate-400" /> Home collection hours
              </h3>
              <dl className="space-y-1.5 text-sm">
                {hoursByDay.map(([day, hs]) => (
                  <div key={day} className="flex justify-between gap-3">
                    <dt className="text-slate-500">{day}</dt>
                    <dd className="text-right text-[#00295c]">{hs.map((h) => `${clock(h.start)} – ${clock(h.end)}`).join(", ")}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
        </div>
      </div>
    </form>
  );
}

function useOrders() {
  const [orders, setOrders] = useState<LabOrder[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    api<LabOrder[]>("/api/labs/orders/").then(setOrders).catch((e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);
  return { orders, error, load };
}

/* ---------- Patient: Book Lab Test ---------- */

function useRecommendations() {
  const [recs, setRecs] = useState<LabRecommendation[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    api<LabRecommendation[]>("/api/labs/recommendations/").then(setRecs).catch((e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);
  return { recs, error, load };
}

export function PatientLabTestsPage() {
  const { orders, error, load } = useOrders();
  const { recs, load: loadRecs } = useRecommendations();
  const [booking, setBooking] = useState<LabRecommendation | null>(null);
  const [bookKey, setBookKey] = useState(0); // a fresh form for each recommendation picked (not when one is done)
  const [labOpen, setLabOpen] = useState(false); // a lab's profile fills the page (2026-12-23)
  const open = (recs ?? []).filter((r) => r.status === "open");
  useHighlight(orders); // a notification may open one order (#lab-order-<id>)
  useHighlight(recs === null ? null : open); // … or one recommendation (#lab-rec-<id>)
  return (
    <RoleGuard role="patient">
      <PageHeader icon="flask" title="Book Lab Test" subtitle="Book tests at a lab on MediConnect and follow each one until it's completed. Reports go to My Medical Records." />
      <div className="mt-6 space-y-6">
        {open.length > 0 && !labOpen && (
          <Panel title={`Recommended by your doctor (${open.length})`}>
            <ul className="space-y-3">
              {open.map((r) => (
                <RecommendationRow key={r.id} rec={r} onBook={() => {
                  setBooking(r);
                  setBookKey((k) => k + 1);
                  setTimeout(() => document.getElementById("book-lab-test")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
                }} onChange={loadRecs} />
              ))}
            </ul>
          </Panel>
        )}
        <div className={labOpen ? "" : "grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"}>
          <OrderForm key={bookKey} rec={booking} onClearRec={() => setBooking(null)} onOpenChange={setLabOpen}
                     onPlaced={() => { load(); loadRecs(); }} />
          <Panel title={`My lab orders${orders ? ` (${orders.length})` : ""}`} className={labOpen ? "hidden" : undefined}>
            {error && <p role="alert" className="mb-3 text-sm text-red-600">{error}</p>}
            {orders === null ? <SkeletonRows rows={3} /> : orders.length === 0 ? (
              <EmptyState icon="flask" title="No lab orders yet" text="Tests a lab adds for you at its counter appear here too." />
            ) : (
              <ul className="space-y-3">{orders.map((o) => <OrderCard key={o.id} order={o} viewer="patient" onChange={load} />)}</ul>
            )}
          </Panel>
        </div>
      </div>
    </RoleGuard>
  );
}

/** One open recommendation on the patient's Book Lab Test: book it at any lab, or say it was done elsewhere. */
function RecommendationRow({ rec, onBook, onChange }: { rec: LabRecommendation; onBook: () => void; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function close() {
    if (!window.confirm("Mark these tests as done elsewhere or not needed?")) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/labs/recommendations/${rec.id}/close/`, { method: "POST", body: JSON.stringify({}) });
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <li id={`lab-rec-${rec.id}`} aria-label={`Recommended by ${rec.doctor_name}`} className="flex flex-wrap items-start gap-3 rounded-xl border border-slate-100 p-4">
      <IconTile icon="stethoscope" size="sm" />
      <div className="min-w-0 flex-1">
        <p className="font-[650] text-[#00295c]">{rec.tests.join(", ")}</p>
        <p className="text-xs text-slate-500">{rec.doctor_name} · {fmtDate(rec.created_at)}{rec.notes && ` · ${rec.notes}`}</p>
        {error && <p role="alert" className="mt-1 text-sm text-red-600">{error}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <button onClick={onBook} className="btn-solid px-4 py-2 text-sm">Book at a lab</button>
        <button onClick={close} disabled={busy} className="btn-outline px-4 py-2 text-sm">Done elsewhere</button>
      </div>
    </li>
  );
}

/* ---------- Doctor: Patient Prescription & Tests ---------- */

/**
 * One place for what a doctor gives a patient (owner requests 2026-12-01):
 * - the prescription: the doctor's own file, saved in the patient's records as a prescription; pharmacies see
 *   it when the patient gives them their ID;
 * - recommended tests: named like the line on a prescription; the patient books them at a lab they choose.
 * The Patient ID is typed once at the top and used by both.
 */
export function DoctorRecommendTestsPage() {
  const [patientId, setPatientId] = useState("");
  const place = usePlace();
  return (
    <RoleGuard role="doctor">
      <PageHeader icon="file" title="Patient Prescription & Tests"
                  subtitle="Add a patient's prescription and recommend tests. The patient gets both; pharmacies find the prescription by the patient's ID, and the patient books the tests at any lab." />
      <div className="mt-6 space-y-6">
        <Panel title="Patient">
          <label className="block max-w-sm text-sm font-medium text-slate-700">
            Patient ID
            <input className="input mt-1 font-mono uppercase" required maxLength={20} placeholder="e.g. P123456"
                   value={patientId} onChange={(e) => setPatientId(e.target.value)} />
          </label>
          <p className="mt-1 text-xs text-slate-400">The patient finds it on My Medical Records. Used by both forms below.</p>
          <PlaceChoice place={place} />
        </Panel>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <PrescriptionForm patientId={patientId} place={place} />
          <RecommendForm patientId={patientId} place={place} />
        </div>
      </div>
    </RoleGuard>
  );
}

/**
 * Where the doctor is seeing the patient (owner request 2026-12-22: a hospital in the morning, their own clinic in
 * the evening). The doctor's hospital gets the pharmacy's and lab's profit share; their own clinic gives none.
 * Only these two, never another hospital. Used by both the prescription and the recommended tests.
 */
type Place = ReturnType<typeof usePlace>;
function usePlace() {
  const [hospital, setHospital] = useState<string | null | undefined>(undefined); // undefined = loading
  const [place, setPlace] = useState<"hospital" | "clinic">("hospital");
  const [clinicName, setName] = useState("");
  useEffect(() => {
    api<{ hospital_name: string | null }>("/api/doctors/me/").then((d) => setHospital(d.hospital_name)).catch(() => setHospital(null));
    setName(localStorage.getItem("mc-clinic-name") ?? "");
  }, []);
  const setClinicName = (v: string) => { setName(v); localStorage.setItem("mc-clinic-name", v.trim()); };
  const where: "hospital" | "clinic" = hospital ? place : "clinic";
  return { hospital, place, setPlace, where, clinicName, setClinicName };
}

function PlaceChoice({ place }: { place: Place }) {
  return (
    <fieldset className="mt-4 max-w-xl rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
      <legend className="px-1 text-sm font-medium text-slate-700">Where are you seeing this patient?</legend>
      {place.hospital === undefined ? <p className="text-sm text-slate-500">Loading…</p> : (
        <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-700">
          {place.hospital && (
            <label className="inline-flex items-center gap-2">
              <input type="radio" name="rx-place" checked={place.place === "hospital"} onChange={() => place.setPlace("hospital")} /> {place.hospital}
            </label>
          )}
          <label className="inline-flex items-center gap-2">
            <input type="radio" name="rx-place" checked={place.where === "clinic"} onChange={() => place.setPlace("clinic")} /> My own clinic
          </label>
        </div>
      )}
      {place.where === "clinic" && (
        <label className="mt-3 block text-sm font-medium text-slate-700">
          Clinic name <span className="font-normal text-slate-400">(optional, printed on a written prescription)</span>
          <input className="input mt-1" maxLength={120} placeholder="e.g. Asha Family Clinic" value={place.clinicName}
                 onChange={(e) => place.setClinicName(e.target.value)} />
        </label>
      )}
      {place.hospital !== undefined && (
        <p className="mt-2 text-xs text-slate-500">
          {place.where === "hospital" ? `The prescription and tests count towards ${place.hospital}'s profit share with pharmacies and labs.`
            : place.hospital ? `From your own clinic: ${place.hospital} gets no profit share from this prescription or these tests.`
            : "No hospital on your profile, so no hospital gets a profit share."}
        </p>
      )}
    </fieldset>
  );
}

/** One medicine row of a written prescription (2026-12-22). */
type RxItem = { medicine: string; dose: string; morning: boolean; afternoon: boolean; night: boolean; food: "" | "before" | "after"; days: string; instructions: string };
const emptyItem = (): RxItem => ({ medicine: "", dose: "", morning: false, afternoon: false, night: false, food: "", days: "", instructions: "" });

/**
 * The doctor's prescription into the patient's records (type prescription): written here (owner request
 * 2026-12-22, the server makes the PDF) or uploaded as a PDF / photo.
 */
function PrescriptionForm({ patientId, place }: { patientId: string; place: Place }) {
  const { where, clinicName } = place;
  const [mode, setMode] = useState<"write" | "upload">("write");
  const [file, setFile] = useState<File | null>(null);
  const [items, setItems] = useState<RxItem[]>([emptyItem()]);
  const [advice, setAdvice] = useState("");
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [inputKey, setInputKey] = useState(0);
  const written = items.some((i) => i.medicine.trim());

  function change(n: number, patch: Partial<RxItem>) {
    setItems((list) => list.map((item, i) => (i === n ? { ...item, ...patch } : item)));
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setDone("");
    // Say what's missing instead of a greyed-out button (owner report 2026-12-22: "I can't click it").
    const missing = !patientId.trim() ? "Enter the patient's ID at the top of the page first."
      : mode === "write" && !written ? "Write at least one medicine's name."
      : mode === "upload" && !file ? "Choose the prescription file (PDF, JPG or PNG)." : "";
    setError(missing);
    if (missing) return;
    setBusy(true);
    try {
      let body: FormData | string;
      if (mode === "upload" && file) {
        const form = new FormData();
        form.append("patient_id", patientId);
        form.append("file", file);
        form.append("place", where);
        if (title.trim()) form.append("title", title.trim());
        if (notes.trim()) form.append("notes", notes.trim());
        body = form;
      } else {
        body = JSON.stringify({
          patient_id: patientId, advice: advice.trim(), title: title.trim(), notes: notes.trim(),
          place: where, clinic_name: where === "clinic" ? clinicName.trim() : "",
          items: items.filter((i) => i.medicine.trim()).map((i) => ({ ...i, days: i.days.trim() ? Number(i.days) : null })),
        });
      }
      const r = await api<{ patient: { name: string } }>("/api/records/prescriptions/", { method: "POST", body });
      setDone(`Added to ${r.patient.name}'s medical records${mode === "write" ? " as a PDF" : ""}. Pharmacies see it when they enter the patient's ID.`);
      setFile(null);
      setItems([emptyItem()]);
      setAdvice("");
      setTitle("");
      setNotes("");
      setInputKey((k) => k + 1);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Add a prescription">
      <form onSubmit={send} className="space-y-4" aria-label="Add a prescription">
        <div role="group" aria-label="How" className="inline-flex rounded-xl bg-slate-100 p-1">
          {([["write", "Write it"], ["upload", "Upload a file"]] as const).map(([v, label]) => (
            <button key={v} type="button" onClick={() => setMode(v)} aria-pressed={mode === v}
                    className={`rounded-lg px-3 py-1.5 text-sm ${mode === v ? "bg-white font-[650] text-[#00295c] shadow-sm" : "text-slate-600 hover:text-slate-900"}`}>
              {label}
            </button>
          ))}
        </div>

        {mode === "write" ? (
          <>
            <ul className="space-y-3">
              {items.map((item, n) => (
                <li key={n} aria-label={`Medicine ${n + 1}`} className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
                  <div className="grid gap-3 sm:grid-cols-[1fr_8rem_5rem]">
                    <label className="block text-sm font-medium text-slate-700">
                      Medicine
                      <input className="input mt-1" maxLength={120} placeholder="e.g. Paracetamol 650" value={item.medicine}
                             onChange={(e) => change(n, { medicine: e.target.value })} />
                    </label>
                    <label className="block text-sm font-medium text-slate-700">
                      Dose
                      <input className="input mt-1" maxLength={60} placeholder="1 tablet" value={item.dose}
                             onChange={(e) => change(n, { dose: e.target.value })} />
                    </label>
                    <label className="block text-sm font-medium text-slate-700">
                      Days
                      <input className="input mt-1" type="number" min={1} max={365} value={item.days}
                             onChange={(e) => change(n, { days: e.target.value })} />
                    </label>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-slate-700">
                    {(["morning", "afternoon", "night"] as const).map((t) => (
                      <label key={t} className="inline-flex items-center gap-1.5 capitalize">
                        <input type="checkbox" checked={item[t]} onChange={(e) => change(n, { [t]: e.target.checked })} /> {t}
                      </label>
                    ))}
                    <label className="inline-flex items-center gap-2">
                      Food
                      <select className="input w-auto py-1.5" value={item.food} onChange={(e) => change(n, { food: e.target.value as RxItem["food"] })}>
                        <option value="">-</option>
                        <option value="before">Before food</option>
                        <option value="after">After food</option>
                      </select>
                    </label>
                  </div>
                  <div className="mt-3 flex items-end gap-2">
                    <label className="block flex-1 text-sm font-medium text-slate-700">
                      Instructions <span className="font-normal text-slate-400">(optional)</span>
                      <input className="input mt-1" maxLength={200} placeholder="e.g. Only if fever" value={item.instructions}
                             onChange={(e) => change(n, { instructions: e.target.value })} />
                    </label>
                    {items.length > 1 && (
                      <button type="button" className="btn-ghost px-3 py-2 text-sm text-red-600"
                              onClick={() => setItems((list) => list.filter((_, i) => i !== n))}>
                        Remove
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            {items.length < 20 && (
              <button type="button" className="btn-outline px-4 py-2 text-sm" onClick={() => setItems((list) => [...list, emptyItem()])}>
                + Add medicine
              </button>
            )}
            <label className="block text-sm font-medium text-slate-700">
              Advice <span className="font-normal text-slate-400">(optional)</span>
              <textarea className="input mt-1" rows={2} maxLength={1000} placeholder="e.g. Drink plenty of water, rest for 2 days"
                        value={advice} onChange={(e) => setAdvice(e.target.value)} />
            </label>
          </>
        ) : (
          <label className="block text-sm font-medium text-slate-700">
            Prescription file <span className="font-normal text-slate-400">(PDF, JPG or PNG)</span>
            <input key={inputKey} type="file" accept="application/pdf,image/jpeg,image/png" className="input mt-1"
                   onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
        )}

        <label className="block text-sm font-medium text-slate-700">
          Title <span className="font-normal text-slate-400">(optional)</span>
          <input className="input mt-1" maxLength={150} placeholder="Prescription from you, by default" value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="block text-sm font-medium text-slate-700">
          Note <span className="font-normal text-slate-400">(optional)</span>
          <input className="input mt-1" maxLength={1000} placeholder="e.g. Review after 5 days" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        {mode === "write" && <p className="text-xs text-slate-500">MediConnect turns this into a PDF with your name, the patient&apos;s details and today&apos;s date.</p>}
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        {done && <p role="status" className="text-sm text-teal-700">{done}</p>}
        <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy}>
          {busy ? "Adding…" : "Add to the patient's records"}
        </button>
      </form>
    </Panel>
  );
}

function RecommendForm({ patientId, place }: { patientId: string; place: Place }) {
  const [tests, setTests] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const [names, setNames] = useState<string[]>([]);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  useEffect(() => {
    api<string[]>("/api/labs/test-names/").then(setNames).catch(() => setNames([]));
  }, []);

  function add(name: string) {
    const n = name.replace(/\s+/g, " ").trim();
    if (n && !tests.some((t) => t.toLowerCase() === n.toLowerCase())) setTests([...tests, n]);
    setTyped("");
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const all = typed.trim() ? [...tests, typed.trim()] : tests;
    setBusy(true);
    setError("");
    setDone("");
    try {
      const r = await api<LabRecommendation>("/api/labs/recommendations/", {
        method: "POST", body: JSON.stringify({ patient_id: patientId, tests: all, notes, place: place.where }),
      });
      setDone(`Added to ${r.patient.name}'s records. They book the tests at a lab they choose; you can follow it here.`);
      setTests([]);
      setTyped("");
      setNotes("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Recommend tests">
      <form onSubmit={send} className="space-y-4" aria-label="Recommend tests">
        <div>
          <label className="block text-sm font-medium text-slate-700">
            Tests
            <span className="mt-1 flex gap-2">
              <input className="input" list="lab-test-names" maxLength={120} placeholder="e.g. Complete blood count"
                     value={typed} onChange={(e) => setTyped(e.target.value)}
                     onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(typed); } }} />
              <button type="button" onClick={() => add(typed)} disabled={!typed.trim()} className="btn-outline shrink-0 px-4 py-2 text-sm">Add test</button>
            </span>
          </label>
          <datalist id="lab-test-names">{names.map((n) => <option key={n} value={n} />)}</datalist>
          <p className="mt-1 text-xs text-slate-400">Suggestions come from the tests labs on MediConnect offer; any name may be typed.</p>
          {tests.length > 0 && (
            <ul aria-label="Tests to recommend" className="mt-2 flex flex-wrap gap-2">
              {tests.map((t) => (
                <li key={t} className="chip gap-1.5">
                  {t}
                  <button type="button" aria-label={`Remove ${t}`} onClick={() => setTests(tests.filter((x) => x !== t))} className="text-slate-400 hover:text-red-600">×</button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <label className="block text-sm font-medium text-slate-700">
          Note for the patient <span className="font-normal text-slate-400">(optional)</span>
          <input className="input mt-1" maxLength={500} placeholder="e.g. Fasting: nothing to eat for 10 hours before"
                 value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        {done && <p role="status" className="text-sm text-teal-700">{done}</p>}
        <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy || !patientId.trim() || (tests.length === 0 && !typed.trim())}>
          {busy ? "Adding…" : "Add to the patient's records"}
        </button>
      </form>
    </Panel>
  );
}

