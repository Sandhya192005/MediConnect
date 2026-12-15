"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { fmtDate, fmtDateTime, fmtMoney, type MedicalRecord } from "@/lib/types";
import { EmptyState, Panel } from "./DashboardShell";
import Icon from "./Icons";
import PageHeader, { Avatar } from "./PageHeader";
import RecordList from "./RecordList";
import RoleGuard from "./RoleGuard";

/**
 * Prescription fill (owner request 2026-11-30, lab & pharmacy Step 8). The pharmacy enters a patient ID and sees
 * only that patient's prescriptions (never other records or health details); every look is in the patient's
 * access history. "Fill this prescription" opens the counter with the patient and the prescription linked.
 */

type Filled = { id: number; number: string; sold_at: string; status: "completed" | "cancelled"; total: number; items: string[] };
type Rx = MedicalRecord & { filled: Filled[] };
type Found = { patient: { patient_id: string; name: string; age: number | null; gender: string }; prescriptions: Rx[] };

export default function PharmacyPrescriptionsPage() {
  const [pid, setPid] = useState("");
  const [data, setData] = useState<Found | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const find = useCallback(async (id: string) => {
    setBusy(true);
    setError("");
    try {
      setData(await api<Found>(`/api/pharmacy/patients/${encodeURIComponent(id.trim().toUpperCase())}/prescriptions/`));
    } catch (e) {
      setData(null);
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }, []);

  return (
    <RoleGuard role="pharmacy">
      <PageHeader icon="file" title="Prescriptions"
                  subtitle="Enter the patient's ID to see the prescriptions in their MediConnect records, then fill one at the counter." />
      <div className="mt-6 space-y-6">
        <form onSubmit={(e) => { e.preventDefault(); find(pid); }} className="dash-card flex flex-col gap-3 p-5 sm:flex-row sm:items-end">
          <label className="block flex-1 text-sm font-medium text-slate-700">
            Patient ID
            <input className="input mt-1 font-mono uppercase" required maxLength={20} placeholder="e.g. P123456" value={pid} onChange={(e) => setPid(e.target.value)} />
          </label>
          <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy}><Icon name="search" className="h-4 w-4" /> {busy ? "Finding…" : "Find prescriptions"}</button>
        </form>
        {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}

        {data && (
          <>
            <section aria-label="Patient" className="dash-card flex flex-wrap items-center gap-4 p-5">
              <Avatar name={data.patient.name} />
              <div className="min-w-0 flex-1">
                <p className="text-lg font-[650] text-[#00295c]">{data.patient.name}</p>
                <p className="text-sm text-slate-500">
                  <span className="font-mono">{data.patient.patient_id}</span>
                  {data.patient.age !== null && ` · ${data.patient.age} years`}{data.patient.gender && ` · ${data.patient.gender}`}
                </p>
              </div>
              <p className="max-w-xs text-xs text-slate-500">You see only this patient&apos;s prescriptions. The patient can see that you looked.</p>
            </section>
            <Panel title={`Prescriptions (${data.prescriptions.length})`}>
              {data.prescriptions.length === 0 ? (
                <EmptyState icon="file" title="No prescriptions in this patient's records"
                            text="Ask them to upload it on My Medical Records (type: Prescription), or sell with a written note at the counter." />
              ) : (
                <ul className="space-y-4">
                  {data.prescriptions.map((r) => (
                    <li key={r.id} aria-label={`Prescription ${r.title}`} className="rounded-xl border border-slate-100 p-4">
                      <RecordList records={[r]} viewer="hospital" empty={{ title: "" }} />
                      {r.filled.length > 0 && (
                        <ul className="mt-3 space-y-1 rounded-xl bg-slate-50 p-3 text-xs text-slate-600" aria-label="Filled here">
                          {r.filled.map((f) => (
                            <li key={f.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span className="min-w-0 flex-1">
                                <span className="font-[650] text-[#00295c]">Filled here {fmtDateTime(f.sold_at)}</span> · <span className="font-mono">{f.number}</span> · {f.items.join(", ")} · {fmtMoney(f.total)}
                                {f.status === "cancelled" && " · cancelled"}
                              </span>
                              {/* Open bill (owner request 2026-12-15), as on Sales & Bills. */}
                              <Link href={`/pharmacy/sales/${f.id}`} className="btn-outline bg-white px-2.5 py-1 text-xs" aria-label={`Open bill ${f.number}`}>
                                <Icon name="rupee" className="h-3.5 w-3.5" /> Open bill
                              </Link>
                            </li>
                          ))}
                        </ul>
                      )}
                      <Link href={`/pharmacy/sales?patient=${encodeURIComponent(data.patient.patient_id)}&prescription=${r.id}&title=${encodeURIComponent(`${r.title}${r.record_date ? ` (${fmtDate(r.record_date)})` : ""}`)}`}
                            className="btn-solid mt-3 inline-flex px-4 py-2 text-sm">
                        <Icon name="pill" className="h-4 w-4" /> Fill this prescription
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </>
        )}
      </div>
    </RoleGuard>
  );
}
