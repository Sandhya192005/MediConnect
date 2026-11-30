"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import {
  fmtDate,
  fmtDateTime,
  fmtRupees,
  fmtTime,
  LAB_STEPS,
  type ConnectedLab,
  type LabOrder,
  type LabResult,
  type LabTrend,
} from "@/lib/types";
import { TrendChart } from "./Charts";
import { HomePicker, type HomeChoice } from "./LabHome";
import { EmptyState, IconTile, Panel, SkeletonRows } from "./DashboardShell";
import PageHeader from "./PageHeader";
import RoleGuard from "./RoleGuard";

/**
 * Lab orders for patients and doctors (owner request 2026-11-30, lab & pharmacy Step 3), and the pieces the
 * lab's own pages share: the status steps, the results table and the status pill.
 */

/* ---------- Shared pieces ---------- */

const PILL: Record<LabOrder["status"], string> = {
  ordered: "bg-indigo-50 text-indigo-700 ring-indigo-200",
  sample_collected: "bg-sky-50 text-sky-700 ring-sky-200",
  processing: "bg-amber-50 text-amber-800 ring-amber-200",
  report_ready: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  cancelled: "bg-slate-100 text-slate-500 ring-slate-200",
};

export function LabStatusPill({ order }: { order: LabOrder }) {
  return (
    <span data-testid="lab-status" className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-[650] ring-1 ${PILL[order.status]}`}>
      {order.status_label}
    </span>
  );
}

/** Ordered → Sample collected → Processing → Report ready, with the time of each step done. */
export function LabSteps({ order }: { order: LabOrder }) {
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
    <ol className="grid grid-cols-4 gap-1" aria-label="Progress">
      {LAB_STEPS.map((s, i) => {
        const done = i <= reached;
        return (
          <li key={s.status} aria-current={i === reached ? "step" : undefined} className="min-w-0">
            <span className={`block h-1.5 rounded-full ${done ? "bg-teal-600" : "bg-slate-200"}`} />
            <span className={`mt-1 block truncate text-[11px] ${done ? "font-[650] text-[#00295c]" : "text-slate-400"}`}>{s.label}</span>
            {done && at[s.status] && <span className="block truncate text-[10px] text-slate-400">{fmtDateTime(at[s.status]!)}</span>}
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
    <li aria-label={`Order ${order.id}`} className="space-y-3 rounded-xl border border-slate-100 p-4">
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
          </p>
        </div>
        <LabStatusPill order={order} />
      </div>
      <LabSteps order={order} />
      <HomeVisitLine order={order} />
      {viewer === "patient" && <HomeVisitActions order={order} onChange={onChange} />}
      {order.status === "report_ready" && (
        <div className="space-y-2">
          <ResultsTable order={order} />
          <p className="text-xs text-slate-500">
            {order.verified_by_name && `Checked by ${order.verified_by_name}. `}
            {viewer === "patient" ? "The full report is in My medical records." : "The full report is in the patient's records."}
          </p>
        </div>
      )}
      {order.bill && viewer === "patient" && (
        <p className="text-xs text-slate-500">
          Bill <span className="font-mono">{order.bill.number}</span> · {fmtRupees(order.bill.total)} · {order.bill.status_label} (see My payments)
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

/** Pick a connected lab and its tests (patients book; doctors order for a patient ID). */
function OrderForm({ viewer, onPlaced }: { viewer: "patient" | "doctor"; onPlaced: () => void }) {
  const [labs, setLabs] = useState<ConnectedLab[] | null>(null);
  const [q, setQ] = useState("");
  const [labId, setLabId] = useState<number | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [patientId, setPatientId] = useState("");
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
  const total = useMemo(() => (lab?.tests ?? []).filter((t) => picked.includes(t.id)).reduce((s, t) => s + Number(t.price), 0), [lab, picked]);
  // Step 4: home collection is possible when the lab has hours and every picked test allows it.
  const homeOk = viewer === "patient" && !!lab?.home_collection && picked.length > 0 &&
    (lab?.tests ?? []).filter((t) => picked.includes(t.id)).every((t) => t.home_collection);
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
        body: JSON.stringify({ lab: lab.id, tests: picked, notes, ...(viewer === "doctor" && { patient_id: patientId }),
                               ...(homeOk && atHome && home && { home }) }),
      });
      setDone(`Ordered at ${lab.name}. ${viewer === "doctor" ? "The patient and the lab are told."
        : homeOk && atHome ? "A collector will come at the time you picked." : "Go to the lab with your patient ID; they'll take it from there."}`);
      setAtHome(false);
      setPicked([]);
      setNotes("");
      setPatientId("");
      onPlaced();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title={viewer === "patient" ? "Book a lab test" : "Order lab tests"}>
      <form onSubmit={place} className="space-y-4">
        {viewer === "doctor" && (
          <label className="block text-sm font-medium text-slate-700">
            Patient ID
            <input className="input mt-1 font-mono uppercase" required maxLength={20} placeholder="e.g. P123456"
                   value={patientId} onChange={(e) => setPatientId(e.target.value)} />
          </label>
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
          <div role="radiogroup" aria-label="Lab" className="grid gap-2 sm:grid-cols-2">
            {labs.map((l) => (
              <button key={l.id} type="button" role="radio" aria-checked={labId === l.id}
                      onClick={() => { setLabId(l.id); setPicked([]); }}
                      className={`rounded-xl border p-3 text-left ${labId === l.id ? "border-teal-600 bg-teal-50 ring-1 ring-teal-600" : "border-slate-200 hover:bg-slate-50"}`}>
                <span className="block text-sm font-[650] text-[#00295c]">{l.name}</span>
                <span className="block text-xs text-slate-500">{[l.address, l.city].filter(Boolean).join(", ")} · {l.tests.length} tests</span>
              </button>
            ))}
          </div>
        )}
        {lab && (
          <fieldset>
            <legend className="text-sm font-medium text-slate-700">Tests at {lab.name}</legend>
            {lab.tests.length === 0 ? (
              <p className="mt-1 text-sm text-slate-500">This lab hasn&apos;t listed its tests yet. Call them: {lab.phone || "no phone listed"}.</p>
            ) : (
              <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-100">
                {lab.tests.map((t) => (
                  <li key={t.id}>
                    <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5">
                      <input type="checkbox" className="mt-1 h-4 w-4 accent-teal-600" checked={picked.includes(t.id)}
                             onChange={(e) => setPicked(e.target.checked ? [...picked, t.id] : picked.filter((x) => x !== t.id))} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-[650] text-[#00295c]">{t.name}</span>
                        <span className="block text-xs text-slate-500">
                          {t.sample_type_label} · result in about {t.turnaround_hours} h{t.preparation && ` · ${t.preparation}`}
                        </span>
                      </span>
                      <span className="text-right">
                        <span className="block text-sm font-[650] text-[#00295c]">{fmtRupees(t.price)}</span>
                        {t.home_collection && lab.home_collection && <span className="block text-[10px] text-teal-700">Home collection</span>}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>
        )}
        {homeOk && (
          <div className="space-y-3">
            <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
              <input type="checkbox" className="h-4 w-4 accent-teal-600" checked={atHome} onChange={(e) => setAtHome(e.target.checked)} />
              Collect the sample at my home
            </label>
            {atHome && <HomePicker labId={lab!.id} onChange={pickHome} />}
          </div>
        )}
        {lab && (
          <label className="block text-sm font-medium text-slate-700">
            Note to the lab <span className="font-normal text-slate-400">(optional)</span>
            <input className="input mt-1" maxLength={500} placeholder={viewer === "doctor" ? "e.g. Suspected diabetes" : "e.g. I can come in the morning"}
                   value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
        )}
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        {done && <p role="status" className="text-sm text-teal-700">{done}</p>}
        {lab && (
          <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy || picked.length === 0 || (homeOk && atHome && !home)}>
            {busy ? "Ordering…" : `Order ${picked.length || ""} test${picked.length === 1 ? "" : "s"}${picked.length ? ` · ${fmtRupees(total)}` : ""}`}
          </button>
        )}
      </form>
    </Panel>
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

/* ---------- Patient: Lab tests ---------- */

export function PatientLabTestsPage() {
  const { orders, error, load } = useOrders();
  const [trendsKey, setTrendsKey] = useState(0);
  return (
    <RoleGuard role="patient">
      <PageHeader icon="flask" title="Lab tests" subtitle="Book tests at a lab on MediConnect, follow them, and see your results over time." />
      <div className="mt-6 space-y-6">
        <LabTrends key={trendsKey} />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <OrderForm viewer="patient" onPlaced={() => { load(); setTrendsKey((k) => k + 1); }} />
          <Panel title={`My lab orders${orders ? ` (${orders.length})` : ""}`}>
            {error && <p role="alert" className="mb-3 text-sm text-red-600">{error}</p>}
            {orders === null ? <SkeletonRows rows={3} /> : orders.length === 0 ? (
              <EmptyState icon="flask" title="No lab orders yet" text="Tests a doctor or lab orders for you appear here too." />
            ) : (
              <ul className="space-y-3">{orders.map((o) => <OrderCard key={o.id} order={o} viewer="patient" onChange={load} />)}</ul>
            )}
          </Panel>
        </div>
      </div>
    </RoleGuard>
  );
}

/** The patient's values over time, one chart at a time, with the normal range as a band. */
function LabTrends() {
  const [trends, setTrends] = useState<LabTrend[] | null>(null);
  const [pick, setPick] = useState(0);
  useEffect(() => {
    api<LabTrend[]>("/api/labs/trends/").then(setTrends).catch(() => setTrends([]));
  }, []);
  if (!trends || trends.length === 0) return null; // nothing measured yet: no empty chart
  const t = trends[Math.min(pick, trends.length - 1)];
  const last = t.latest;
  const low = last.normal_low === null ? null : Number(last.normal_low);
  const high = last.normal_high === null ? null : Number(last.normal_high);
  return (
    <Panel title="My results over time">
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Value">
        {trends.slice(0, 12).map((s, i) => (
          <button key={s.name} onClick={() => setPick(i)} aria-pressed={i === pick} className={i === pick ? "chip-active" : "chip"}>
            {s.name}
          </button>
        ))}
      </div>
      <p className="mb-2 text-sm text-slate-600">
        <span className="font-[650] text-[#00295c]">{t.name}</span> · latest {num(last.value)} {t.unit}
        {last.flag === "high" ? " (High)" : last.flag === "low" ? " (Low)" : last.flag === "normal" ? " (Normal)" : ""} on {fmtDate(last.date)}
      </p>
      <TrendChart
        ariaLabel={`${t.name} over time, in ${t.unit}`}
        unit={t.unit}
        low={low}
        high={high}
        points={t.points.map((p) => ({
          label: new Date(p.date).toLocaleDateString("en-IN", { day: "numeric", month: "short" }),
          value: Number(p.value),
          flag: p.flag,
          detail: `${fmtDate(p.date)} · ${p.lab}`,
        }))}
      />
      <p className="mt-2 text-xs text-slate-400">The shaded band is the normal range from your latest report. Ask your doctor what your results mean for you.</p>
    </Panel>
  );
}

/* ---------- Doctor: Lab orders ---------- */

export function DoctorLabOrdersPage() {
  const { orders, error, load } = useOrders();
  return (
    <RoleGuard role="doctor">
      <PageHeader icon="flask" title="Lab orders" subtitle="Order tests for a patient at a lab on MediConnect. You're told when the report is ready." />
      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <OrderForm viewer="doctor" onPlaced={load} />
        <Panel title={`Orders you placed${orders ? ` (${orders.length})` : ""}`}>
          {error && <p role="alert" className="mb-3 text-sm text-red-600">{error}</p>}
          {orders === null ? <SkeletonRows rows={3} /> : orders.length === 0 ? (
            <EmptyState icon="flask" title="No lab orders yet" />
          ) : (
            <ul className="space-y-3">{orders.map((o) => <OrderCard key={o.id} order={o} viewer="doctor" onChange={load} />)}</ul>
          )}
        </Panel>
      </div>
    </RoleGuard>
  );
}

