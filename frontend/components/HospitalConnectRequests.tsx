"use client";

/** Platform admin → Connection Requests → Hospitals: hospitals that signed up and ask to connect with MediConnect. */

import Link from "next/link";
import { useState } from "react";
import { ApiError, api, errorMessage } from "@/lib/api";
import { fmtDate, timeAgo, type ConnectionRequest } from "@/lib/types";
import { DocumentList } from "./BusinessDocuments";
import { emptyTitle, useRequestList, type RequestListProps } from "./ConnectRequests";
import { EmptyState, IconTile, Panel, SkeletonRows } from "./DashboardShell";
import { useHighlight } from "@/lib/highlight";

export function HospitalConnectRequests({ show, onCounts }: RequestListProps) {
  const { items, load, error, setError } = useRequestList<ConnectionRequest>("/api/platform/connection-requests/", show, onCounts);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);
  useHighlight(items); // a notification may open one request (#hospital-request-<id>)

  async function decide(r: ConnectionRequest, action: "approve" | "decline" | "ask-changes") {
    setBusy(r.id);
    setError("");
    try {
      await api(`/api/platform/connection-requests/${r.id}/${action}/`, { method: "POST", body: JSON.stringify({ note: notes[r.id] ?? "" }) });
      load();
    } catch (e) {
      // The hospital may have been deleted meanwhile (e.g. a test hospital): say so and refresh the list.
      if (e instanceof ApiError && e.status === 404) {
        setError(`The request from ${r.hospital_name} no longer exists. The list has been refreshed.`);
        load();
      } else {
        setError(errorMessage(e));
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <Panel title={`Hospitals${items ? ` (${items.length})` : ""}`}>
      {error && <p role="alert" className="mb-4 rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
            {items === null ? (
              <SkeletonRows rows={3} />
            ) : items.length === 0 ? (
              <EmptyState icon="check" title={emptyTitle(show, "hospitals")} text="Hospitals ask from their dashboard or Settings after signing up." />
            ) : (
              <ul className="space-y-4">
                {items.map((r) => (
                  <li key={r.id} id={`hospital-request-${r.id}`} aria-label={r.hospital_name} className="rounded-xl border border-slate-100 p-4">
                    <div className="flex flex-wrap items-start gap-3">
                      <IconTile icon="hospital" tone={r.status === "approved" ? "teal" : r.status === "declined" || r.status === "disconnected" ? "rose" : r.status === "changes" ? "orange" : "indigo"} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="font-[650] text-[#00295c]">{r.hospital_name} <span className="font-normal text-slate-500">· {r.hospital_city}</span></p>
                        <p className="text-sm text-slate-600">{r.hospital_address} · {r.hospital_phone}</p>
                        <p className="mt-1 text-xs text-slate-500">
                          Asked {timeAgo(r.created_at)} by {r.requested_by_email ?? "a deleted account"} · {r.doctor_count} doctor
                          {r.doctor_count === 1 ? "" : "s"} and {r.staff_count} staff on record
                          {r.hospital_source !== "account" && " · already on the map"}
                        </p>
                        {r.message && <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">&ldquo;{r.message}&rdquo;</p>}
                        {r.status !== "pending" && (
                          <p className="mt-2 text-sm text-slate-600">
                            <span className="font-[650]">{r.status_label}</span>
                            {r.decided_at && ` on ${fmtDate(r.decided_at)}`}
                            {r.admin_note && `: ${r.admin_note}`}
                          </p>
                        )}
                        <DocumentList docs={r.documents} name={r.hospital_name} />
                      </div>
                      <Link href={`/admin/hospitals/${r.hospital}?from=requests`} aria-label={`View details: ${r.hospital_name}`}
                            className="btn border border-slate-200 bg-white px-3 py-1.5 text-xs text-[#00295c] hover:bg-slate-50">View details</Link>
                    </div>
                    {r.status === "pending" && (
                      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                        <input className="input flex-1" maxLength={500} aria-label={`Note to ${r.hospital_name}`}
                               placeholder="Note to the hospital (needed to ask for changes or decline)"
                               value={notes[r.id] ?? ""} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} />
                        <button onClick={() => decide(r, "approve")} disabled={busy === r.id || r.missing_documents.length > 0}
                                title={r.missing_documents.length ? "A required document is missing: ask for changes" : undefined}
                                className="btn-solid px-4 py-2">Approve</button>
                        <button onClick={() => decide(r, "ask-changes")} disabled={busy === r.id}
                                className="btn border border-amber-200 bg-white px-4 py-2 text-amber-800 hover:bg-amber-50">Ask for changes</button>
                        <button onClick={() => decide(r, "decline")} disabled={busy === r.id}
                                className="btn border border-red-200 bg-white px-4 py-2 text-red-700 hover:bg-red-50">Decline</button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
    </Panel>
  );
}
