"use client";

/**
 * Settings → "MediConnect connection" (owner request 2026-12-17) for hospitals, labs and pharmacies:
 * - not connected: the same request box as on the Dashboard (Request connection / Ask again, with documents),
 *   and Withdraw request while MediConnect hasn't answered;
 * - connected: since when, and Leave MediConnect with a reason (patients can't find you until you ask again).
 */

import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { fmtDate, type HospitalConnection, type ProviderConnection } from "@/lib/types";
import ConnectHospital from "./ConnectHospital";
import { IconTile } from "./DashboardShell";
import { ConnectProvider } from "./ProviderPages";

type Role = "hospital" | "lab" | "pharmacy";
const ENDPOINT: Record<Role, string> = {
  hospital: "/api/hospital-admin/connection/",
  lab: "/api/provider/connection/",
  pharmacy: "/api/provider/connection/",
};
const WHAT: Record<Role, { one: string; icon: string; lost: string }> = {
  hospital: { one: "hospital", icon: "hospital", lost: "Patients won't find or book your hospital and doctors" },
  lab: { one: "lab", icon: "flask", lost: "Patients won't find your lab or book tests" },
  pharmacy: { one: "pharmacy", icon: "pill", lost: "Patients won't find your pharmacy or its medicines" },
};

export default function ConnectionSettings({ role }: { role: Role }) {
  const [c, setC] = useState<HospitalConnection | ProviderConnection | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0); // re-mounts the request box after leaving

  const load = useCallback(() => {
    api<HospitalConnection | ProviderConnection>(ENDPOINT[role]).then(setC).catch((e) => setError(errorMessage(e)));
  }, [role]);
  useEffect(load, [load]);

  async function leave(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(`${ENDPOINT[role]}leave/`, { method: "POST", body: JSON.stringify({ reason }) });
      setLeaving(false);
      setReason("");
      setVersion((v) => v + 1);
      load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const w = WHAT[role];
  return (
    <div aria-label="MediConnect connection" role="group" className="space-y-3">
      <h2 className="section-title">MediConnect connection</h2>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {c === null ? null : c.connected ? (
        <section aria-label="Connected" className="dash-card p-5">
          <div className="flex flex-wrap items-center gap-4">
            <IconTile icon={w.icon} tone="teal" />
            <div className="min-w-0 flex-1">
              <p className="font-[650] text-[#00295c]">Connected to MediConnect</p>
              <p className="text-sm text-slate-500">
                {c.connected_since ? `Since ${fmtDate(c.connected_since)}. ` : ""}Patients can find your {w.one} on MediConnect.
              </p>
            </div>
            {!leaving && (
              <button onClick={() => setLeaving(true)} className="btn-outline rounded-xl px-4 py-2.5 text-red-700">Leave MediConnect</button>
            )}
          </div>
          {leaving && (
            <form onSubmit={leave} aria-label="Leave MediConnect" className="mt-5 space-y-3 border-t border-slate-100 pt-5">
              <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
                {w.lost} until you ask again and MediConnect approves it. Your records, bills and employees stay.
              </p>
              <label className="block text-sm font-medium text-slate-700">
                Why are you leaving? <span className="font-normal text-slate-400">(MediConnect sees this)</span>
                <input className="input mt-1" required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
              </label>
              <div className="flex flex-wrap gap-2">
                <button disabled={busy || !reason.trim()} className="btn-solid rounded-xl bg-red-600 px-5 py-2.5 hover:bg-red-700">
                  {busy ? "Leaving…" : "Leave MediConnect"}
                </button>
                <button type="button" onClick={() => { setLeaving(false); setReason(""); }} className="btn-ghost px-4 py-2.5">Cancel</button>
              </div>
            </form>
          )}
        </section>
      ) : role === "hospital" ? (
        <ConnectHospital key={version} onConnected={load} />
      ) : (
        <ConnectProvider key={version} kind={role} onChange={load} />
      )}
    </div>
  );
}
