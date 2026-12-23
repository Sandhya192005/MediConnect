"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Panel, SkeletonRows } from "@/components/DashboardShell";
import PageHeader from "@/components/PageHeader";
import RecordList from "@/components/RecordList";
import RoleGuard from "@/components/RoleGuard";
import ListSearch from "@/components/ListSearch";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { matchesSearch, recordSearchParts } from "@/lib/search";
import type { MedicalRecord } from "@/lib/types";

/**
 * My Prescriptions (owner request 2026-12-07): the prescriptions doctors added for you, exactly what a pharmacy
 * sees when you give it your patient ID. Only doctors add prescriptions; the files also stay in My Medical Records.
 */
export default function PatientPrescriptionsPage() {
  return (
    <RoleGuard role="patient">
      <Prescriptions />
    </RoleGuard>
  );
}

function Prescriptions() {
  const { user } = useAuth();
  const [rx, setRx] = useState<MedicalRecord[] | null>(null);
  const [error, setError] = useState("");
  const [q, setQ] = useState(""); // search (owner request 2026-12-22)
  const shown = rx?.filter((r) => matchesSearch(q, recordSearchParts(r))) ?? null;

  useEffect(() => {
    api<MedicalRecord[]>("/api/records/my-prescriptions/").then(setRx).catch((e) => setError(errorMessage(e)));
  }, []);

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader icon="file" title="My Prescriptions"
                  subtitle="Prescriptions your doctors added for you. A pharmacy on MediConnect sees these when you give it your patient ID." />
      {error && <p role="alert" className="mb-4 rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
      <div className="space-y-6">
        <Panel title={`Prescriptions${rx ? (q.trim() ? ` (${shown!.length} of ${rx.length})` : ` (${rx.length})`) : ""}`}>
          {rx && rx.length > 0 && (
            <div className="mb-4">
              <ListSearch value={q} onChange={setQ} label="Search my prescriptions" placeholder="Search by doctor, hospital, title or date" />
            </div>
          )}
          {!rx ? (
            !error && <SkeletonRows rows={3} />
          ) : (
            <RecordList records={shown!}
                        empty={q.trim() ? { title: "No prescriptions match", text: `Nothing matches "${q.trim()}". Try another word.` }
                          : { title: "No prescriptions yet", text: "When a doctor adds a prescription for you, it shows here and in My Medical Records." }} />
          )}
        </Panel>
        {user?.patient_id && (
          <p className="text-sm text-slate-500">
            Your patient ID is <span className="font-mono font-semibold text-[#00295c]">{user.patient_id}</span>. All your files, prescriptions
            included, are in <Link href="/patient/records" className="font-medium text-teal-700 hover:underline">My Medical Records</Link>.
          </p>
        )}
      </div>
    </div>
  );
}
