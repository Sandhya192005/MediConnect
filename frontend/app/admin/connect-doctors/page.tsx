"use client";

import { useEffect, useState } from "react";
import { EmptyState } from "@/components/DashboardShell";
import { DoctorRequests } from "@/components/DoctorRequests";
import RoleGuard from "@/components/RoleGuard";
import { useAuth } from "@/lib/auth";
import { useHighlight } from "@/lib/highlight";

type Show = "pending" | "";

/**
 * Platform admin → Connect Doctors (owner request 2026-12-17): doctors who ask to connect with MediConnect,
 * on their own page (hospitals, labs and pharmacies stay on Connection Requests). Approve = patients can book
 * the doctor and the doctor may open patients' records.
 */
export default function ConnectDoctorsPage() {
  const { user } = useAuth();
  const [show, setShow] = useState<Show>("pending");

  // A notification opened one request (#doctor-request-<id>): show All, since it may not be waiting any more.
  const target = useHighlight(null);
  useEffect(() => {
    if (target.startsWith("doctor-request-")) setShow("");
  }, [target]);

  return (
    <RoleGuard role="admin">
      {!user?.is_platform_admin ? (
        <EmptyState icon="stethoscope" title="Connect Doctors is for the MediConnect platform admin" />
      ) : (
        <>
          <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="page-title">Connect Doctors</h1>
              <p className="page-subtitle text-sm">
                Doctors who want to connect with MediConnect. Open their medical council registration, degree and photo ID and check they are real before approving. Until then patients can&apos;t book them and they can&apos;t open patients&apos; records.
              </p>
            </div>
            <div role="group" aria-label="Show" className="inline-flex rounded-xl bg-white p-1 shadow-sm ring-1 ring-slate-200">
              {([["pending", "Waiting"], ["", "All"]] as [Show, string][]).map(([v, label]) => (
                <button key={label} onClick={() => setShow(v)} aria-pressed={show === v}
                        className={`rounded-lg px-3 py-1.5 text-sm ${show === v ? "bg-teal-600 font-[650] text-white" : "text-slate-600 hover:bg-slate-100"}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <DoctorRequests show={show} />
        </>
      )}
    </RoleGuard>
  );
}
