"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import {
  fmtDate,
  fmtRupees,
  SAMPLE_TYPES,
  type LabOrder,
  type LabOrderStatus,
  type LabParameter,
  type LabTest,
  type ProviderStaffMember,
} from "@/lib/types";
import Link from "next/link";
import { EmptyState, IconTile, Panel, SkeletonRows } from "./DashboardShell";
import Icon from "./Icons";
import { HomeVisitLine, LabStatusPill, LabSteps, num, ResultsTable } from "./LabOrders";
import type { HospitalLink } from "./HospitalLinks";
import PageHeader from "./PageHeader";
import RoleGuard from "./RoleGuard";

/**
 * The lab's own pages for Step 3 (owner request 2026-11-30): its test catalog, and its orders, moved along
 * ordered → sample collected → processing → report ready. The server checks every step (labs/services.py).
 */

/* ---------- Test Catalog ---------- */

const blankTest = (): LabTest => ({
  id: 0, name: "", code: "", sample_type: "blood", sample_type_label: "", price: "", turnaround_hours: 24,
  home_collection: false, preparation: "", is_active: true, parameters: [],
});

export function LabCatalogPage() {
  const [tests, setTests] = useState<LabTest[] | null>(null);
  const [editing, setEditing] = useState<LabTest | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    api<LabTest[]>("/api/lab/tests/").then(setTests).catch((e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);

  return (
    <RoleGuard role="lab">
      <PageHeader icon="flask" title="Test Catalog" subtitle="The tests your lab offers. Patients and doctors order from this list once your lab is connected.">
        <button onClick={() => setEditing(blankTest())} className="btn-solid rounded-xl px-4 py-2.5">
          <Icon name="flask" className="h-4 w-4" /> Add test
        </button>
      </PageHeader>
      <div className="mt-6 space-y-6">
        {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
        {editing && <TestForm test={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
        <Panel title={`Tests${tests ? ` (${tests.length})` : ""}`}>
          {tests === null ? <SkeletonRows rows={3} /> : tests.length === 0 ? (
            <EmptyState icon="flask" title="No tests yet" text='Use "Add test" and list the values each test measures, with their normal ranges.' />
          ) : (
            <ul className="divide-y divide-slate-100">
              {tests.map((t) => (
                <li key={t.id} aria-label={t.name} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <IconTile icon="flask" tone={t.is_active ? "rose" : "blue"} size="sm" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-[650] text-[#00295c]">
                        {t.name} {t.code && <span className="font-normal text-slate-400">· {t.code}</span>}
                        {!t.is_active && <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-500">Off</span>}
                      </p>
                      <p className="truncate text-xs text-slate-500">
                        {t.sample_type_label} · {t.turnaround_hours} h · {t.parameters?.length ?? 0} value{t.parameters?.length === 1 ? "" : "s"}
                        {t.parameters?.length ? `: ${t.parameters.map((p) => p.name).join(", ")}` : ""}
                      </p>
                    </div>
                  </div>
                  <span className="text-sm font-[650] text-[#00295c]">{fmtRupees(t.price)}</span>
                  <button onClick={() => setEditing(t)} className="btn-outline shrink-0 px-3 py-1.5 text-xs" aria-label={`Edit ${t.name}`}>Edit</button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </RoleGuard>
  );
}

function TestForm({ test, onClose, onSaved }: { test: LabTest; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ ...test, price: test.price ? String(Number(test.price)) : "" });
  const [params, setParams] = useState<LabParameter[]>((test.parameters ?? []).map((p) => ({
    ...p, normal_low: p.normal_low === null ? null : num(p.normal_low), normal_high: p.normal_high === null ? null : num(p.normal_high),
  })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const label = "block text-sm font-medium text-slate-700";
  const setParam = (i: number, key: keyof LabParameter, v: string) =>
    setParams(params.map((p, k) => (k === i ? { ...p, [key]: key === "normal_low" || key === "normal_high" ? (v === "" ? null : v) : v } : p)));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const body = { name: f.name, code: f.code, sample_type: f.sample_type, price: f.price, turnaround_hours: f.turnaround_hours,
      home_collection: f.home_collection, preparation: f.preparation, is_active: f.is_active,
      parameters: params.filter((p) => p.name.trim()) };
    try {
      await api(test.id ? `/api/lab/tests/${test.id}/` : "/api/lab/tests/", { method: test.id ? "PUT" : "POST", body: JSON.stringify(body) });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm(`Delete "${test.name}"? Old orders keep its name and results. To stop new orders only, switch it off instead.`)) return;
    setBusy(true);
    try {
      await api(`/api/lab/tests/${test.id}/`, { method: "DELETE" });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} aria-label={test.id ? `Edit ${test.name}` : "Add test"} className="dash-card space-y-4 p-5">
      <p className="text-base font-[650] text-[#00295c]">{test.id ? `Edit ${test.name}` : "Add test"}</p>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className={`${label} sm:col-span-2`}>
          Test name
          <input className="input mt-1" required maxLength={120} placeholder="e.g. Complete blood count" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </label>
        <label className={label}>
          Short code <span className="font-normal text-slate-400">(optional)</span>
          <input className="input mt-1" maxLength={20} placeholder="e.g. CBC" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} />
        </label>
        <label className={label}>
          Sample
          <select className="input mt-1" value={f.sample_type} onChange={(e) => setF({ ...f, sample_type: e.target.value as LabTest["sample_type"] })}>
            {SAMPLE_TYPES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </label>
        <label className={label}>
          Price (₹)
          <input className="input mt-1" type="number" required min={0} step="1" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} />
        </label>
        <label className={label}>
          Result in (hours)
          <input className="input mt-1" type="number" required min={1} max={2000} value={f.turnaround_hours}
                 onChange={(e) => setF({ ...f, turnaround_hours: Number(e.target.value) })} />
        </label>
        <label className={`${label} sm:col-span-3`}>
          Preparation <span className="font-normal text-slate-400">(optional, shown to patients)</span>
          <input className="input mt-1" maxLength={300} placeholder="e.g. Fasting for 10–12 hours" value={f.preparation} onChange={(e) => setF({ ...f, preparation: e.target.value })} />
        </label>
      </div>
      <div className="flex flex-wrap gap-5 text-sm text-slate-700">
        <label className="flex items-center gap-2">
          <input type="checkbox" className="h-4 w-4 accent-teal-600" checked={!!f.is_active} onChange={(e) => setF({ ...f, is_active: e.target.checked })} />
          Taking orders
        </label>
        <label className="flex items-center gap-2" title="Home sample collection comes in the next step">
          <input type="checkbox" className="h-4 w-4 accent-teal-600" checked={f.home_collection} onChange={(e) => setF({ ...f, home_collection: e.target.checked })} />
          Sample can be collected at home
        </label>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-[650] text-[#00295c]">Values this test measures</legend>
        <p className="text-xs text-slate-500">The normal range is used to mark a result High or Low. Leave a limit empty if there isn&apos;t one.</p>
        {params.map((p, i) => (
          <div key={p.id ?? `new-${i}`} className="grid grid-cols-2 gap-2 sm:grid-cols-[2fr_1fr_1fr_1fr_auto]">
            <input className="input col-span-2 sm:col-span-1" aria-label={`Value ${i + 1} name`} placeholder="e.g. Haemoglobin" maxLength={80}
                   value={p.name} onChange={(e) => setParam(i, "name", e.target.value)} />
            <input className="input" aria-label={`Value ${i + 1} unit`} placeholder="Unit, e.g. g/dL" maxLength={20} value={p.unit} onChange={(e) => setParam(i, "unit", e.target.value)} />
            <input className="input" aria-label={`Value ${i + 1} normal from`} placeholder="Normal from" type="number" step="any"
                   value={p.normal_low ?? ""} onChange={(e) => setParam(i, "normal_low", e.target.value)} />
            <input className="input" aria-label={`Value ${i + 1} normal to`} placeholder="Normal to" type="number" step="any"
                   value={p.normal_high ?? ""} onChange={(e) => setParam(i, "normal_high", e.target.value)} />
            <button type="button" onClick={() => setParams(params.filter((_, k) => k !== i))} className="btn-ghost px-3 py-2 text-xs text-red-700" aria-label={`Remove value ${i + 1}`}>
              Remove
            </button>
          </div>
        ))}
        <button type="button" onClick={() => setParams([...params, { name: "", unit: "", normal_low: null, normal_high: null }])} className="btn-outline px-3 py-1.5 text-xs">
          + Add a value
        </button>
      </fieldset>

      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy}>{busy ? "Saving…" : test.id ? "Save changes" : "Add test"}</button>
        <button type="button" onClick={onClose} className="btn-ghost px-4 py-2.5">Cancel</button>
        {test.id > 0 && (
          <button type="button" onClick={remove} disabled={busy} className="btn ml-auto border border-red-200 bg-white px-4 py-2.5 text-red-700 hover:bg-red-50">Delete</button>
        )}
      </div>
    </form>
  );
}

/* ---------- Orders ---------- */

type Tab = "open" | "report_ready" | "cancelled" | "all";
const TABS: { key: Tab; label: string; status: string }[] = [
  { key: "open", label: "To do", status: "ordered,sample_collected,processing" },
  { key: "report_ready", label: "Report ready", status: "report_ready" },
  { key: "cancelled", label: "Cancelled", status: "cancelled" },
  { key: "all", label: "All", status: "" },
];

export function LabOrdersPage() {
  const [tab, setTab] = useState<Tab>("open");
  const [q, setQ] = useState("");
  const [orders, setOrders] = useState<LabOrder[] | null>(null);
  const [staff, setStaff] = useState<ProviderStaffMember[]>([]);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    const status = TABS.find((t) => t.key === tab)!.status;
    const params = new URLSearchParams({ ...(status && { status }), ...(q.trim() && { q: q.trim() }) });
    api<LabOrder[]>(`/api/lab/orders/?${params}`).then(setOrders).catch((e) => setError(errorMessage(e)));
  }, [tab, q]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);
  useEffect(() => {
    api<ProviderStaffMember[]>("/api/provider/staff/?status=active").then(setStaff).catch(() => {});
  }, []);

  return (
    <RoleGuard role="lab">
      <PageHeader icon="flask" title="Test Orders" subtitle="Orders from patients, doctors and walk-ins. Move each one along; the patient is told at each step.">
        <button onClick={() => setAdding(true)} className="btn-solid rounded-xl px-4 py-2.5">
          <Icon name="user" className="h-4 w-4" /> New walk-in order
        </button>
      </PageHeader>
      <div className="mt-6 space-y-6">
        {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
        {adding && <WalkInForm onClose={() => setAdding(false)} onSaved={() => { setAdding(false); setTab("open"); load(); }} />}
        <Panel title={`Orders${orders ? ` (${orders.length})` : ""}`}>
          <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
            <div role="group" aria-label="Show" className="inline-flex rounded-xl bg-white p-1 shadow-sm ring-1 ring-slate-200">
              {TABS.map((t) => (
                <button key={t.key} onClick={() => setTab(t.key)} aria-pressed={tab === t.key}
                        className={`rounded-lg px-3 py-1.5 text-sm ${tab === t.key ? "bg-teal-600 font-[650] text-white" : "text-slate-600 hover:bg-slate-100"}`}>
                  {t.label}
                </button>
              ))}
            </div>
            <input className="input flex-1 rounded-xl py-2" placeholder="Search by patient name, patient ID or sample ID" aria-label="Search orders"
                   value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          {orders === null ? <SkeletonRows rows={3} /> : orders.length === 0 ? (
            <EmptyState icon="flask" title={q ? "No orders match" : tab === "open" ? "Nothing to do" : "No orders here"} />
          ) : (
            <ul className="space-y-3">{orders.map((o) => <LabOrderRow key={o.id} order={o} staff={staff} onChange={load} />)}</ul>
          )}
        </Panel>
      </div>
    </RoleGuard>
  );
}

function WalkInForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [tests, setTests] = useState<LabTest[]>([]);
  const [pid, setPid] = useState("");
  const [picked, setPicked] = useState<number[]>([]);
  const [notes, setNotes] = useState("");
  // The connected hospital the patient's prescription names (owner request 2026-12-02): the order joins its report.
  const [hospitals, setHospitals] = useState<{ id: number; name: string }[]>([]);
  const [hospital, setHospital] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    api<LabTest[]>("/api/lab/tests/?active=1").then(setTests).catch((e) => setError(errorMessage(e)));
    api<HospitalLink[]>("/api/provider/hospital-links/")
      .then((links) => setHospitals(links.filter((l) => l.status === "connected").map((l) => l.hospital)))
      .catch((e) => setError(errorMessage(e)));
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/lab/orders/", { method: "POST", body: JSON.stringify({ patient_id: pid, tests: picked, notes, ...(hospital && { hospital: Number(hospital) }) }) });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} aria-label="New walk-in order" className="dash-card space-y-4 p-5">
      <p className="text-base font-[650] text-[#00295c]">New walk-in order</p>
      <label className="block text-sm font-medium text-slate-700">
        Patient ID
        <input className="input mt-1 font-mono uppercase sm:max-w-xs" required maxLength={20} placeholder="e.g. P123456" value={pid} onChange={(e) => setPid(e.target.value)} />
      </label>
      <fieldset>
        <legend className="text-sm font-medium text-slate-700">Tests</legend>
        {tests.length === 0 ? (
          <p className="mt-1 text-sm text-slate-500">Add tests on the Test Catalog page first.</p>
        ) : (
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {tests.map((t) => (
              <label key={t.id} className="flex items-center gap-2 rounded-xl border border-slate-100 px-3 py-2 text-sm">
                <input type="checkbox" className="h-4 w-4 accent-teal-600" checked={picked.includes(t.id)}
                       onChange={(e) => setPicked(e.target.checked ? [...picked, t.id] : picked.filter((x) => x !== t.id))} />
                <span className="flex-1 text-[#00295c]">{t.name}</span>
                <span className="text-slate-500">{fmtRupees(t.price)}</span>
              </label>
            ))}
          </div>
        )}
      </fieldset>
      <label className="block text-sm font-medium text-slate-700">
        Prescription from <span className="font-normal text-slate-400">(only if it names the hospital)</span>
        <select className="input mt-1" value={hospital} onChange={(e) => setHospital(e.target.value)}>
          <option value="">No connected hospital</option>
          {hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
        </select>
      </label>
      <p className="text-xs text-slate-400">That hospital will see this test, its report and payment status. Only your connected hospitals are listed.</p>
      <label className="block text-sm font-medium text-slate-700">
        Note <span className="font-normal text-slate-400">(optional)</span>
        <input className="input mt-1" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div className="flex gap-2">
        <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy || picked.length === 0}>{busy ? "Saving…" : "Create order"}</button>
        <button type="button" onClick={onClose} className="btn-ghost px-4 py-2.5">Cancel</button>
      </div>
    </form>
  );
}

const NEXT: Partial<Record<LabOrderStatus, string>> = {
  ordered: "Sample collected", sample_collected: "Start processing", processing: "Upload report",
};

function LabOrderRow({ order, staff, onChange }: { order: LabOrder; staff: ProviderStaffMember[]; onChange: () => void }) {
  const [open, setOpen] = useState(order.status !== "report_ready" && order.status !== "cancelled");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [collector, setCollector] = useState("");
  const [verifier, setVerifier] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const [homeCancelling, setHomeCancelling] = useState(false);
  const [homeReason, setHomeReason] = useState("");
  const file = useRef<HTMLInputElement>(null);

  async function step(task: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await task();
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const post = (path: string, body?: object) => api(`/api/lab/orders/${order.id}/${path}/`, { method: "POST", body: JSON.stringify(body ?? {}) });

  function ready() {
    const f = file.current?.files?.[0];
    if (!f) return setError("Choose the report file (PDF, JPG or PNG).");
    const form = new FormData();
    form.append("file", f);
    if (verifier) form.append("verified_by", verifier);
    step(() => api(`/api/lab/orders/${order.id}/ready/`, { method: "POST", body: form }));
  }

  return (
    <li aria-label={`Order for ${order.patient.name}`} className="rounded-xl border border-slate-100 p-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-[650] text-[#00295c]">
            {order.patient.name} <span className="font-mono text-sm font-normal text-slate-500">{order.patient.patient_id}</span>
          </p>
          <p className="text-xs text-slate-500">
            {order.items.map((i) => i.name).join(", ")} · {fmtRupees(order.total)}
            {order.sample_id && <> · Sample <span className="font-mono">{order.sample_id}</span></>}
          </p>
          <p className="text-xs text-slate-400">
            {order.source_label}{order.ordered_by_name && order.source !== "lab" && ` (${order.ordered_by_name})`} · {fmtDate(order.created_at)}
            {order.notes && ` · “${order.notes}”`}
          </p>
        </div>
        <LabStatusPill order={order} />
        <button onClick={() => setOpen(!open)} aria-expanded={open} className="btn-outline px-3 py-1.5 text-xs">{open ? "Close" : "Open"}</button>
      </div>

      {open && (
        <div className="mt-4 space-y-4 border-t border-slate-100 pt-4">
          <LabSteps order={order} />
          <HomeVisitLine order={order} />
          {order.home_visit?.status === "booked" && order.status === "ordered" && !homeCancelling && (
            <button onClick={() => setHomeCancelling(true)} className="text-xs font-medium text-red-700 hover:underline">Can&apos;t make the home visit</button>
          )}
          {homeCancelling && (
            <div className="flex flex-col gap-2 sm:flex-row">
              <input className="input flex-1" maxLength={300} aria-label="Reason for cancelling the home visit" placeholder="Reason (the patient sees it; the order stays open)"
                     value={homeReason} onChange={(e) => setHomeReason(e.target.value)} />
              <button disabled={busy || !homeReason.trim()} onClick={() => step(() => post("home-cancel", { reason: homeReason }))}
                      className="btn border border-red-200 bg-white px-4 py-2 text-red-700 hover:bg-red-50">Cancel home visit</button>
              <button onClick={() => setHomeCancelling(false)} className="btn-ghost px-4 py-2">Keep it</button>
            </div>
          )}
          {(order.collected_by_name || order.verified_by_name) && (
            <p className="text-xs text-slate-500">
              {order.collected_by_name && `Sample by ${order.collected_by_name}. `}{order.verified_by_name && `Checked by ${order.verified_by_name}.`}
            </p>
          )}

          {(order.status === "sample_collected" || order.status === "processing") && <ResultsForm order={order} onSaved={onChange} />}
          {order.status === "report_ready" && <ResultsTable order={order} />}

          {order.status === "ordered" && (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <label className="block text-sm font-medium text-slate-700 sm:w-64">
                Collected by <span className="font-normal text-slate-400">(optional)</span>
                <select className="input mt-1" value={collector} onChange={(e) => setCollector(e.target.value)}>
                  <option value="">{order.home_visit?.status === "booked" ? `${order.home_visit.collector_name} (home visit)` : "Not recorded"}</option>
                  {staff.map((s) => <option key={s.id} value={s.id}>{s.full_name} · {s.kind_label}</option>)}
                </select>
              </label>
              <button disabled={busy} onClick={() => step(() => post("collect", { collected_by: collector ? Number(collector) : null }))} className="btn-solid px-4 py-2.5">
                {NEXT.ordered}
              </button>
            </div>
          )}
          {order.status === "sample_collected" && (
            <button disabled={busy} onClick={() => step(() => post("process"))} className="btn-solid px-4 py-2.5">{NEXT.sample_collected}</button>
          )}
          {order.status === "processing" && (
            <div className="grid gap-3 rounded-xl bg-slate-50 p-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <label className="block text-sm font-medium text-slate-700">
                Report file
                <input ref={file} type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                       className="mt-1 block w-full text-sm text-slate-600 file:mr-3 file:rounded-full file:border-0 file:bg-teal-50 file:px-4 file:py-2 file:text-sm file:font-[650] file:text-teal-700" />
              </label>
              <label className="block text-sm font-medium text-slate-700">
                Checked by <span className="font-normal text-slate-400">(optional)</span>
                <select className="input mt-1" value={verifier} onChange={(e) => setVerifier(e.target.value)}>
                  <option value="">Not recorded</option>
                  {staff.map((s) => <option key={s.id} value={s.id}>{s.full_name} · {s.kind_label}</option>)}
                </select>
              </label>
              <button disabled={busy} onClick={ready} className="btn-solid px-4 py-2.5">
                <Icon name="check" className="h-4 w-4" /> {busy ? "Saving…" : "Report ready"}
              </button>
              <p className="text-xs text-slate-500 sm:col-span-3">The report goes into the patient&apos;s medical records, and the patient (and the doctor who ordered) is told.</p>
            </div>
          )}

          {order.status !== "cancelled" && (
            order.bill ? (
              <p className="text-sm text-slate-600">
                Bill <Link href="/lab/bills" className="font-mono font-[650] text-teal-700 hover:underline">{order.bill.number}</Link>
                {" "}· {fmtRupees(order.bill.total)} · {order.bill.status_label}
              </p>
            ) : (
              <button disabled={busy} onClick={() => step(() => api("/api/lab/bills/", { method: "POST", body: JSON.stringify({ order: order.id }) }))}
                      className="btn-outline px-3 py-1.5 text-xs">
                <Icon name="rupee" className="h-3.5 w-3.5" /> Make bill
              </button>
            )
          )}
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
          {order.can_cancel && !cancelling && (
            <button onClick={() => setCancelling(true)} className="text-xs font-medium text-red-700 hover:underline">Cancel this order</button>
          )}
          {cancelling && (
            <div className="flex flex-col gap-2 sm:flex-row">
              <input className="input flex-1" maxLength={300} aria-label="Reason for cancelling" placeholder="Reason (the patient sees it)"
                     value={reason} onChange={(e) => setReason(e.target.value)} />
              <button disabled={busy || !reason.trim()} onClick={() => step(() => post("cancel", { reason }))}
                      className="btn border border-red-200 bg-red-600 px-4 py-2 text-white hover:bg-red-700">Cancel order</button>
              <button onClick={() => setCancelling(false)} className="btn-ghost px-4 py-2">Keep it</button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/** Enter values: each catalog value gets a box; extra values can be added by name. Saved as a whole list. */
function ResultsForm({ order, onSaved }: { order: LabOrder; onSaved: () => void }) {
  type Row = { item: number; parameter?: number; name: string; unit: string; low: string; high: string; value: string; extra: boolean };
  const initial = (): Row[] =>
    order.items.flatMap((i) => {
      const saved = i.results ?? [];
      const fromCatalog = (i.parameters ?? []).map((p) => {
        const r = saved.find((s) => s.parameter === p.id);
        return { item: i.id, parameter: p.id, name: p.name, unit: p.unit, low: p.normal_low ? num(p.normal_low) : "",
                 high: p.normal_high ? num(p.normal_high) : "",
                 value: r ? num(r.value) : "", extra: false };
      });
      const extras = saved.filter((s) => !s.parameter || !(i.parameters ?? []).some((p) => p.id === s.parameter)).map((s) => ({
        item: i.id, name: s.name, unit: s.unit, low: s.normal_low ? num(s.normal_low) : "", high: s.normal_high ? num(s.normal_high) : "",
        value: num(s.value), extra: true,
      }));
      return [...fromCatalog, ...extras];
    });
  const [rows, setRows] = useState<Row[]>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const set = (i: number, patch: Partial<Row>) => { setSaved(false); setRows(rows.map((r, k) => (k === i ? { ...r, ...patch } : r))); };

  async function save() {
    setBusy(true);
    setError("");
    try {
      const results = rows.filter((r) => r.value.trim() !== "").map((r) =>
        r.extra ? { item: r.item, name: r.name, unit: r.unit, low: r.low, high: r.high, value: r.value } : { item: r.item, parameter: r.parameter, value: r.value });
      await api(`/api/lab/orders/${order.id}/results/`, { method: "PUT", body: JSON.stringify({ results }) });
      setSaved(true);
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-[650] text-[#00295c]">Results</legend>
      {order.items.map((item) => (
        <div key={item.id} className="space-y-2">
          <p className="text-xs font-[650] uppercase tracking-wide text-slate-400">{item.name}</p>
          {rows.map((r, i) => r.item !== item.id ? null : (
            <div key={i} className="grid grid-cols-2 items-center gap-2 sm:grid-cols-[2fr_1fr_1fr_1fr_1fr]">
              {r.extra ? (
                <input className="input col-span-2 sm:col-span-1" aria-label="Value name" placeholder="Value name" value={r.name} onChange={(e) => set(i, { name: e.target.value })} />
              ) : (
                <span className="col-span-2 text-sm text-[#00295c] sm:col-span-1">{r.name}</span>
              )}
              <input className="input" type="number" step="any" aria-label={`${r.name || "Value"} result`} placeholder="Result" value={r.value} onChange={(e) => set(i, { value: e.target.value })} />
              {r.extra ? (
                <>
                  <input className="input" aria-label="Unit" placeholder="Unit" value={r.unit} onChange={(e) => set(i, { unit: e.target.value })} />
                  <input className="input" type="number" step="any" aria-label="Normal from" placeholder="Normal from" value={r.low} onChange={(e) => set(i, { low: e.target.value })} />
                  <input className="input" type="number" step="any" aria-label="Normal to" placeholder="Normal to" value={r.high} onChange={(e) => set(i, { high: e.target.value })} />
                </>
              ) : (
                <span className="text-xs text-slate-500 sm:col-span-3">
                  {r.unit}{(r.low || r.high) && ` · normal ${r.low || "…"}–${r.high || "…"}`}
                </span>
              )}
            </div>
          ))}
          <button type="button" onClick={() => setRows([...rows, { item: item.id, name: "", unit: "", low: "", high: "", value: "", extra: true }])}
                  className="text-xs font-medium text-teal-700 hover:underline">
            + Another value for {item.name}
          </button>
        </div>
      ))}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {saved && <p role="status" className="text-sm text-teal-700">Results saved.</p>}
      <button type="button" onClick={save} disabled={busy} className="btn-outline px-4 py-2">{busy ? "Saving…" : "Save results"}</button>
    </fieldset>
  );
}
