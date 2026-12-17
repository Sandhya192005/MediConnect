"use client";

/**
 * Platform admin → Connection Requests → Doctors (owner request 2026-12-17): each doctor's request with their
 * documents (medical council registration, degree, photo ID, optional specialist degree). Approve = patients can
 * book the doctor and the doctor may open patients' records. Decline and Ask for changes need a note. A connected
 * doctor's approved request also has Disconnect (with a reason).
 */

import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useHighlight } from "@/lib/highlight";
import { fmtDate, timeAgo, type DoctorConnectionRequest } from "@/lib/types";
import { DocumentList } from "./BusinessDocuments";
import { EmptyState, IconTile, Panel, SkeletonRows } from "./DashboardShell";

type Action = "approve" | "decline" | "ask-changes" | "disconnect";

export function DoctorRequests({ show }: { show: "pending" | "" }) {
  const [items, setItems] = useState<DoctorConnectionRequest[] | null>(null);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api<DoctorConnectionRequest[]>(`/api/platform/doctor-requests/${show ? `?status=${show}` : ""}`)
      .then(setItems).catch((e) => setError(errorMessage(e)));
  }, [show]);
  useEffect(load, [load]);
  useHighlight(items); // a notification may open one request (#doctor-request-<id>)

  async function decide(r: DoctorConnectionRequest, action: Action) {
    setBusy(r.id);
    setError("");
    try {
      await api(`/api/platform/doctor-requests/${r.id}/${action}/`, { method: "POST", body: JSON.stringify({ note: notes[r.id] ?? "" }) });
      load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Panel title={`Doctors${items ? ` (${items.length})` : ""}`}>
      {error && <p role="alert" className="mb-3 rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
      {items === null ? <SkeletonRows rows={2} /> : items.length === 0 ? (
        <EmptyState icon="stethoscope" title={show ? "No doctors waiting" : "No doctor requests yet"} />
      ) : (
        <ul className="space-y-3">
          {items.map((r) => {
            const live = r.status === "approved" && r.connected;
            return (
              <li key={r.id} id={`doctor-request-${r.id}`} aria-label={r.doctor_name} className="rounded-xl border border-slate-100 p-4">
                <div className="flex flex-wrap items-start gap-3">
                  <IconTile icon="stethoscope" size="sm"
                            tone={r.status === "approved" ? "teal" : ["declined", "disconnected", "left"].includes(r.status) ? "rose" : r.status === "changes" ? "orange" : "indigo"} />
                  <div className="min-w-0 flex-1">
                    <p className="font-[650] text-[#00295c]">{r.doctor_name}
                      <span className="font-normal text-slate-500"> · {[r.specialization, r.hospital_name].filter(Boolean).join(" · ") || "No hospital chosen yet"}</span>
                    </p>
                    <p className="text-sm text-slate-600">{r.doctor_email}{r.doctor_phone && ` · ${r.doctor_phone}`}{r.qualification && ` · ${r.qualification}`}</p>
                    <p className="mt-1 text-xs text-slate-500">Asked {timeAgo(r.created_at)}</p>
                    {r.message && <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">&ldquo;{r.message}&rdquo;</p>}
                    {r.status !== "pending" && (
                      <p className="mt-2 text-sm text-slate-600">
                        <span className="font-[650]">{r.status_label}</span>
                        {r.decided_at && ` on ${fmtDate(r.decided_at)}`}
                        {r.admin_note && `: ${r.admin_note}`}
                      </p>
                    )}
                    <DocumentList docs={r.documents} name={r.doctor_name} />
                  </div>
                </div>
                {(r.status === "pending" || live) && (
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                    <input className="input flex-1" maxLength={500} aria-label={`Note to ${r.doctor_name}`}
                           placeholder={live ? "Reason (needed to disconnect)" : "Note to the doctor (needed to ask for changes or decline)"}
                           value={notes[r.id] ?? ""} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} />
                    {live ? (
                      <button onClick={() => decide(r, "disconnect")} disabled={busy === r.id}
                              className="btn border border-red-200 bg-white px-4 py-2 text-red-700 hover:bg-red-50">Disconnect</button>
                    ) : (
                      <>
                        <button onClick={() => decide(r, "approve")} disabled={busy === r.id || r.missing_documents.length > 0}
                                title={r.missing_documents.length ? "A required document is missing: ask for changes" : undefined}
                                className="btn-solid px-4 py-2">Approve</button>
                        <button onClick={() => decide(r, "ask-changes")} disabled={busy === r.id}
                                className="btn border border-amber-200 bg-white px-4 py-2 text-amber-800 hover:bg-amber-50">Ask for changes</button>
                        <button onClick={() => decide(r, "decline")} disabled={busy === r.id}
                                className="btn border border-red-200 bg-white px-4 py-2 text-red-700 hover:bg-red-50">Decline</button>
                      </>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
