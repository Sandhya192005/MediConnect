"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { fmtDate, fmtMoney, type LabPatient } from "@/lib/types";
import { EmptyState, IconTile, Panel, SkeletonRows } from "./DashboardShell";
import Icon from "./Icons";
import { BillsTable, type LabBill } from "./LabBills";
import PageHeader, { Avatar } from "./PageHeader";
import RecordList from "./RecordList";
import RoleGuard from "./RoleGuard";
import WalkInReportForm from "./WalkInReportForm";

/**
 * The lab's Patients (owner request 2026-12-15), like a hospital's Patient Management: one list of every patient
 * the lab worked for, in three tabs, and one page per patient with their reports and bills together. A walk-in's
 * report and bill are added on that page in one step.
 */

type LabPatientRow = {
  patient_id: string | null; name: string; age: number | null; gender: string;
  tests: number; in_progress: number; last_tests: string[]; reports: number; bills: number;
  source: "hospital" | "own"; hospitals: string[]; visit: string; last_visit: string | null;
  payment: "pending" | "completed" | null; pending_amount: number; paid_amount: number;
  last_bill: { id: number; number: string; issued_on: string } | null;
};
type Counts = { all: number; hospital: number; own: number };
type Source = "" | "hospital" | "own";
const SOURCES: { value: Source; label: string; key: keyof Counts }[] = [
  { value: "", label: "All Customers", key: "all" },
  { value: "hospital", label: "Customers from Hospital", key: "hospital" },
  { value: "own", label: "My Own Customers", key: "own" },
];

export function LabPatientsPage() {
  const router = useRouter();
  const [source, setSource] = useState<Source>("");
  const [q, setQ] = useState("");
  const [data, setData] = useState<{ counts: Counts; patients: LabPatientRow[] } | null>(null);
  const [pid, setPid] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const t = setTimeout(() => {
      const p = new URLSearchParams({ ...(source && { source }), ...(q.trim() && { q: q.trim() }) });
      api<{ counts: Counts; patients: LabPatientRow[] }>(`/api/lab/patients/?${p}`).then(setData).catch((e) => setError(errorMessage(e)));
    }, 250);
    return () => clearTimeout(t);
  }, [source, q]);

  return (
    <RoleGuard role="lab">
      <PageHeader icon="users" title="Patients"
                  subtitle="Every patient your lab has worked for: their tests, reports and bills in one place. A walk-in patient: enter their ID below." />
      <div className="mt-6 space-y-6">
        <form onSubmit={(e) => { e.preventDefault(); if (pid.trim()) router.push(`/lab/patients/${pid.trim().toUpperCase()}`); }}
              aria-label="Add a patient" className="dash-card flex flex-col gap-3 p-5 sm:flex-row sm:items-end">
          <label className="block flex-1 text-sm font-medium text-slate-700">
            Add a patient: Patient ID <span className="font-normal text-slate-400">(they find it on My Medical Records)</span>
            <input className="input mt-1 font-mono uppercase" required maxLength={20} placeholder="e.g. P123456"
                   value={pid} onChange={(e) => setPid(e.target.value)} />
          </label>
          <button className="btn-solid rounded-xl px-5 py-2.5"><Icon name="search" className="h-4 w-4" /> Find patient</button>
        </form>
        {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}

        <div role="tablist" aria-label="Customers" className="flex flex-wrap gap-2">
          {SOURCES.map((s) => (
            <button key={s.key} role="tab" aria-selected={source === s.value} onClick={() => setSource(s.value)}
                    className={`rounded-full px-4 py-2 text-sm ${source === s.value ? "bg-teal-600 font-[650] text-white" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"}`}>
              {s.label}{data ? ` (${data.counts[s.key]})` : ""}
            </button>
          ))}
        </div>

        <Panel title={`${SOURCES.find((s) => s.value === source)!.label}${data ? ` (${data.patients.length})` : ""}`}>
          <input className="input mb-4 rounded-xl py-2" placeholder="Search by name, patient ID or hospital" aria-label="Search patients"
                 value={q} onChange={(e) => setQ(e.target.value)} />
          {data === null ? <SkeletonRows rows={4} /> : data.patients.length === 0 ? (
            <EmptyState icon="users" title={q ? "No patients match" : "No patients here yet"}
                        text="Enter a walk-in patient's ID above, or patients appear when they book a test online." />
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.patients.map((p) => (
                <li key={p.patient_id ?? p.name} aria-label={p.name} className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 md:flex-row md:items-center">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <IconTile icon="user" tone="teal" size="sm" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-[650] text-[#00295c]">
                        {p.name} <span className="ml-1 font-mono text-xs font-normal text-slate-500">{p.patient_id}</span>
                      </p>
                      <p className="truncate text-xs text-slate-500">
                        {[p.age !== null ? `${p.age} years` : "", p.gender, p.last_visit ? `last visit ${fmtDate(p.last_visit)}` : ""].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                  </div>
                  <dl className="grid grid-cols-2 gap-4 text-xs sm:grid-cols-4 md:w-[38rem]">
                    <div><dt className="text-slate-400">Customer</dt>
                      <dd>{p.source === "hospital"
                        ? <span className="inline-block rounded-xl bg-indigo-50 px-2 py-0.5 font-[650] text-indigo-700">From {p.hospitals.join(", ")}</span>
                        : <span className="inline-block whitespace-nowrap rounded-full bg-slate-100 px-2 py-0.5 font-[650] text-slate-600">Own · {p.visit}</span>}</dd></div>
                    <div><dt className="text-slate-400">Tests</dt>
                      <dd className="text-[#00295c]" title={p.last_tests.join(", ")}>
                        <span className="font-[650]">{p.tests}</span>{p.in_progress > 0 && <span className="text-amber-800"> · {p.in_progress} in progress</span>}
                        {p.last_tests.length > 0 && <span className="block truncate text-slate-500">{p.last_tests.join(", ")}</span>}
                      </dd></div>
                    <div><dt className="text-slate-400">Reports</dt><dd className="font-[650] text-[#00295c]">{p.reports}</dd></div>
                    <div><dt className="text-slate-400">Payment</dt>
                      <dd className={`font-[650] tabular-nums ${p.payment === "pending" ? "text-amber-800" : p.payment === "completed" ? "text-emerald-700" : "text-slate-400"}`}>
                        {p.payment === "pending" ? `Pending ${fmtMoney(p.pending_amount)}` : p.payment === "completed" ? `Paid ${fmtMoney(p.paid_amount)}` : "No bill"}
                      </dd></div>
                  </dl>
                  <div className="flex shrink-0 gap-2">
                    {p.last_bill && (
                      <Link href={`/lab/bills/${p.last_bill.id}`} className="btn-outline px-3 py-1.5 text-xs"
                            aria-label={`Open bill ${p.last_bill.number} of ${p.name}`} title={`Bill ${p.last_bill.number}`}>
                        <Icon name="rupee" className="h-3.5 w-3.5" /> Open bill
                      </Link>
                    )}
                    {p.patient_id && (
                      <Link href={`/lab/patients/${p.patient_id}`} className="btn-outline px-3 py-1.5 text-xs" aria-label={`Open ${p.name}`}>Open</Link>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </RoleGuard>
  );
}

/** One patient: details, "Add report and bill" (walk-in), the lab's reports and the bills. */
export function LabPatientPage({ patientId }: { patientId: string }) {
  const [patient, setPatient] = useState<LabPatient | null>(null);
  const [bills, setBills] = useState<LabBill[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  const pid = patientId.toUpperCase();

  const load = useCallback(() => {
    api<LabPatient>(`/api/provider/patients/${encodeURIComponent(pid)}/`).then(setPatient).catch((e) => setError(errorMessage(e)));
    api<{ bills: LabBill[] }>(`/api/lab/bills/?q=${encodeURIComponent(pid)}`)
      .then((d) => setBills(d.bills.filter((b) => b.patient.patient_id === pid))).catch((e) => setError(errorMessage(e)));
  }, [pid]);
  useEffect(load, [load]);

  const pending = (bills ?? []).filter((b) => b.status === "pending").reduce((s, b) => s + Number(b.total), 0);

  return (
    <RoleGuard role="lab">
      <Link href="/lab/patients" className="text-sm text-teal-700 hover:underline">← Patients</Link>
      {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
      {patient === null ? (!error && <div className="mt-4"><SkeletonRows rows={3} /></div>) : (
        <div className="mt-4 space-y-6">
          <section aria-label="Patient" className="dash-card flex flex-wrap items-center gap-4 p-5">
            <Avatar name={patient.patient.name} />
            <div className="min-w-0 flex-1">
              <h1 className="text-lg font-[650] text-[#00295c]">{patient.patient.name}</h1>
              <p className="text-sm text-slate-500">
                <span className="font-mono">{patient.patient.patient_id}</span>
                {patient.patient.age !== null && ` · ${patient.patient.age} years`}
                {patient.patient.gender && ` · ${patient.patient.gender}`}
              </p>
            </div>
            <dl className="flex gap-6 text-sm">
              <div><dt className="text-xs text-slate-400">Reports</dt><dd className="font-[650] text-[#00295c]">{patient.records.length}</dd></div>
              <div><dt className="text-xs text-slate-400">Waiting to be paid</dt><dd className="font-[650] tabular-nums text-amber-800">{fmtMoney(pending)}</dd></div>
            </dl>
            {!adding && (
              <button onClick={() => { setAdding(true); setDone(""); }} className="btn-solid rounded-xl px-4 py-2.5">
                <Icon name="file" className="h-4 w-4" /> Add report and bill
              </button>
            )}
          </section>
          <p className="-mt-3 text-xs text-slate-500">Check the name with the patient. They are told when you add a report, and your visit is in their access history.</p>
          {done && <p role="status" className="rounded-xl bg-emerald-50 px-4 py-2 text-sm text-emerald-800">{done}</p>}
          {adding && (
            <div>
              <WalkInReportForm patientId={patient.patient.patient_id} onDone={(m) => { setDone(m); setAdding(false); load(); }} />
              <button onClick={() => setAdding(false)} className="btn-ghost mt-2 px-4 py-2 text-sm">Close the form</button>
            </div>
          )}

          <Panel title={`Reports from your lab (${patient.records.length})`}>
            <RecordList records={patient.records} viewer="lab"
                        empty={{ title: "No reports from your lab yet", text: 'Press "Add report and bill" above.' }}
                        onDelete={async (r) => {
                          await api(`/api/provider/patients/${patient.patient.patient_id}/records/${r.id}/`, { method: "DELETE" });
                          load();
                        }} />
          </Panel>

          <Panel title={`Bills${bills ? ` (${bills.length})` : ""}`}>
            {bills === null ? <SkeletonRows rows={2} /> : bills.length === 0 ? (
              <EmptyState icon="rupee" title="No bills yet" text="A bill is made when you add a report here, or with Make bill on an online order." />
            ) : (
              <BillsTable bills={bills} source="" forPatient open={open} onToggle={(id) => setOpen(open === id ? null : id)} onChange={load} />
            )}
          </Panel>
        </div>
      )}
    </RoleGuard>
  );
}
