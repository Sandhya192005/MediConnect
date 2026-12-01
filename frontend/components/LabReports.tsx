"use client";

import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { fmtDate, RECORD_TYPES, timeAgo, type LabPatient, type LabReport } from "@/lib/types";
import { EmptyState, IconTile, Panel, SkeletonRows } from "./DashboardShell";
import Icon from "./Icons";
import PageHeader, { Avatar } from "./PageHeader";
import RecordList from "./RecordList";
import RecordUploadForm from "./RecordUploadForm";
import RoleGuard from "./RoleGuard";

/** A lab uploads only its own kinds of report (never prescriptions or discharge summaries). */
const LAB_TYPES = RECORD_TYPES.filter((t) => ["lab_report", "scan", "xray", "other"].includes(t.value));

/**
 * Patient Reports (owner request 2026-11-30, lab & pharmacy Step 2): the lab enters a patient ID, checks it's
 * the right person, and uploads a report that appears in the patient's My Medical Records. The lab sees only
 * the reports it uploaded itself; every lookup is in the patient's access history.
 */
export default function LabReportsPage() {
  const [pid, setPid] = useState("");
  const [patient, setPatient] = useState<LabPatient | null>(null);
  const [finding, setFinding] = useState(false);
  const [error, setError] = useState("");
  const [recentKey, setRecentKey] = useState(0); // bump to reload the recent list

  const open = useCallback(async (id: string) => {
    const clean = id.trim().toUpperCase();
    if (!clean) return;
    setFinding(true);
    setError("");
    try {
      setPatient(await api<LabPatient>(`/api/provider/patients/${encodeURIComponent(clean)}/`));
      setPid(clean);
    } catch (e) {
      setPatient(null);
      setError(errorMessage(e));
    } finally {
      setFinding(false);
    }
  }, []);

  const reload = () => {
    if (patient) open(patient.patient.patient_id);
    setRecentKey((k) => k + 1);
  };

  return (
    <RoleGuard role="lab">
      <PageHeader icon="file" title="Patient Reports"
                  subtitle="Enter the patient's ID (they find it on My Medical Records) and upload their report. It appears in their records straight away." />
      <div className="mt-6 space-y-6">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            open(pid);
          }}
          className="dash-card flex flex-col gap-3 p-5 sm:flex-row sm:items-end"
        >
          <label className="block flex-1 text-sm font-medium text-slate-700">
            Patient ID
            <input className="input mt-1 font-mono uppercase" required maxLength={20} placeholder="e.g. P123456"
                   value={pid} onChange={(e) => setPid(e.target.value)} />
          </label>
          <button className="btn-solid rounded-xl px-5 py-2.5" disabled={finding}>
            <Icon name="search" className="h-4 w-4" /> {finding ? "Finding…" : "Find patient"}
          </button>
        </form>
        {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}

        {patient && (
          <>
            <section aria-label="Patient" className="dash-card flex flex-wrap items-center gap-4 p-5">
              <Avatar name={patient.patient.name} />
              <div className="min-w-0 flex-1">
                <p className="text-lg font-[650] text-[#00295c]">{patient.patient.name}</p>
                <p className="text-sm text-slate-500">
                  <span className="font-mono">{patient.patient.patient_id}</span>
                  {patient.patient.age !== null && ` · ${patient.patient.age} years`}
                  {patient.patient.gender && ` · ${patient.patient.gender}`}
                </p>
              </div>
              <p className="max-w-xs text-xs text-slate-500">
                Check the name with the patient before uploading. They are told when you add a report, and your visit is in their access history.
              </p>
            </section>
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,22rem)_1fr]">
              <RecordUploadForm
                title="Upload a report"
                endpoint={`/api/provider/patients/${patient.patient.patient_id}/records/`}
                types={LAB_TYPES}
                onUploaded={reload}
              />
              <Panel title={`Reports from your lab (${patient.records.length})`}>
                <RecordList
                  records={patient.records}
                  viewer="lab"
                  empty={{ title: "No reports from your lab yet", text: "Upload the first one on the left." }}
                  onDelete={async (r) => {
                    await api(`/api/provider/patients/${patient.patient.patient_id}/records/${r.id}/`, { method: "DELETE" });
                    reload();
                  }}
                />
              </Panel>
            </div>
          </>
        )}

        <RecentReports key={recentKey} onOpenPatient={open} />
      </div>
    </RoleGuard>
  );
}

function RecentReports({ onOpenPatient }: { onOpenPatient: (pid: string) => void }) {
  const [q, setQ] = useState("");
  const [data, setData] = useState<{ count: number; results: LabReport[] } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const t = setTimeout(() => {
      api<{ count: number; results: LabReport[] }>(`/api/provider/reports/${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`)
        .then(setData)
        .catch((e) => setError(errorMessage(e)));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  return (
    <Panel title={`Recent uploads${data ? ` (${data.count})` : ""}`}>
      <input className="input mb-4 rounded-xl py-2" placeholder="Search by report title, patient name or patient ID" aria-label="Search uploads"
             value={q} onChange={(e) => setQ(e.target.value)} />
      {error && <p role="alert" className="mb-3 text-sm text-red-600">{error}</p>}
      {data === null ? (
        <SkeletonRows rows={3} />
      ) : data.results.length === 0 ? (
        <EmptyState icon="file" title={q ? "No uploads match" : "No reports uploaded yet"} text="Find a patient by ID above to upload their first report." />
      ) : (
        <ul className="divide-y divide-slate-100">
          {data.results.map((r) => (
            <li key={r.id} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <IconTile icon={RECORD_TYPES.find((t) => t.value === r.record_type)?.icon ?? "file"} tone="rose" size="sm" />
                <div className="min-w-0">
                  <p className="truncate text-sm font-[650] text-[#00295c]">{r.title}</p>
                  <p className="truncate text-xs text-slate-500">
                    {r.patient_name} · <span className="font-mono">{r.patient_id ?? "—"}</span> · {r.record_type_label}
                    {r.record_date && ` · ${fmtDate(r.record_date)}`}
                  </p>
                </div>
              </div>
              <span className="text-xs text-slate-400" title={new Date(r.created_at).toLocaleString()}>Uploaded {timeAgo(r.created_at)}</span>
              {r.patient_id && (
                <button onClick={() => { onOpenPatient(r.patient_id!); window.scrollTo({ top: 0, behavior: "smooth" }); }}
                        className="btn-outline shrink-0 px-3 py-1.5 text-xs" aria-label={`Open patient ${r.patient_name}`}>
                  Open patient
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
