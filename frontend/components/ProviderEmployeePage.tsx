"use client";

import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { fmtDate, fmtRupees, type ProviderKind, type ProviderStaffMember } from "@/lib/types";
import { EmptyState, IconTile, SkeletonRows } from "./DashboardShell";
import EmployeeDocuments from "./EmployeeDocuments";
import Icon from "./Icons";
import { EmployeeForm } from "./ProviderPages";
import RoleGuard from "./RoleGuard";
import { Details, Row, tenure } from "./StaffMemberPage";

/**
 * One lab or pharmacy employee, built like a hospital's staff member page (owner request 2026-12-22):
 * the Employees list shows each person and "Open" shows all their details here, with Edit, Delete and
 * their ID proofs and certificates.
 */
export default function ProviderEmployeePage({ kind }: { kind: ProviderKind }) {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [s, setS] = useState<ProviderStaffMember | null>(null);
  const [state, setState] = useState<"loading" | "done" | "notfound">("loading");
  const [kinds, setKinds] = useState<{ value: string; label: string }[]>([]);
  const [editing, setEditing] = useState(false);
  const [flash, setFlash] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api<ProviderStaffMember>(`/api/provider/staff/${id}/`)
      .then((m) => { setS(m); setState("done"); })
      .catch((e) => { if (e instanceof ApiError && e.status === 404) setState("notfound"); else setError(errorMessage(e)); });
  }, [id]);
  useEffect(load, [load]);
  useEffect(() => {
    api<{ value: string; label: string }[]>("/api/provider/staff/kinds/").then(setKinds).catch(() => {});
  }, []);

  async function remove() {
    if (!s || !window.confirm(`Delete ${s.full_name}'s record? To keep their history, set a leaving date instead.`)) return;
    try {
      await api(`/api/provider/staff/${s.id}/`, { method: "DELETE" });
      router.push(`/${kind}/staff`);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const role = s ? (s.kind === "other" && s.designation ? s.designation : s.kind_label) : "";

  return (
    <RoleGuard role={kind}>
      {flash && <p role="status" className="mb-4 rounded-xl bg-teal-50 px-4 py-2 text-sm text-teal-800">{flash}</p>}
      {error && <p role="alert" className="mb-4 rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
      {state === "loading" && !error && <SkeletonRows rows={5} />}
      {state === "notfound" && <EmptyState icon="users" title="No employee with this record" />}

      {state === "done" && s && (
        <div className="space-y-6">
          <section aria-label="Employee" className="dash-card flex flex-wrap items-center gap-4 p-5">
            <IconTile icon="user" tone="indigo" />
            <div className="min-w-0 flex-1">
              <h1 className="flex flex-wrap items-center gap-2 text-xl font-bold text-[#00295c]">
                {s.full_name}
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-[650] ring-1 ${s.is_active ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : "bg-slate-100 text-slate-500 ring-slate-200"}`}>
                  {s.is_active ? "Working here" : s.left_on ? `Left ${fmtDate(s.left_on)}` : "Not started yet"}
                </span>
              </h1>
              <p className="text-sm text-slate-600">{[role, s.qualification].filter(Boolean).join(" · ")}</p>
            </div>
            {!editing && (
              <div className="flex flex-wrap gap-2">
                <button onClick={() => { setEditing(true); setFlash(""); }} className="btn-solid rounded-xl px-4 py-2 text-sm">
                  <Icon name="pencil" className="h-4 w-4" /> Edit
                </button>
                <button onClick={remove} className="btn border border-red-200 bg-white px-4 py-2 text-sm text-red-700 hover:bg-red-50">Delete</button>
              </div>
            )}
          </section>

          {editing ? (
            <EmployeeForm member={s} kinds={kinds} onClose={() => setEditing(false)}
                          onSaved={() => { setEditing(false); setFlash("Saved."); load(); }} />
          ) : (
            <>
              <div className="grid gap-6 lg:grid-cols-2">
                <Details title="Work">
                  <Row k="Role" v={s.kind_label} />
                  <Row k="Job title" v={s.designation} />
                  <Row k="Qualification" v={s.qualification} />
                  <Row k="Registration no." v={s.registration_no} />
                  <Row k="Joined" v={fmtDate(s.join_date)} />
                  <Row k="Left on" v={s.left_on ? fmtDate(s.left_on) : s.is_active ? "Still working here" : ""} />
                  <Row k="Time here" v={tenure(s.join_date, s.left_on ? new Date(s.left_on) : new Date())} />
                </Details>
                <Details title="Contact and salary">
                  <Row k="Contact number" v={s.phone} />
                  <Row k="Email" v={s.email} />
                  <Row k="Address" v={s.address} />
                  <Row k="Monthly salary" v={`${fmtRupees(s.monthly_salary)} / month`} />
                  <Row k="Yearly salary" v={fmtRupees(Number(s.monthly_salary) * 12)} />
                </Details>
              </div>
              {/* Aadhaar, PAN and degree certificate copies (owner request 2026-12-22) */}
              <EmployeeDocuments base={`/api/provider/staff/${s.id}/documents/`} name={s.full_name} />
            </>
          )}
        </div>
      )}
    </RoleGuard>
  );
}
