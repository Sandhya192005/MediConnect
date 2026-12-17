"use client";

/**
 * Settings → "MediConnect connection" (owner request 2026-12-17) for hospitals, labs, pharmacies and doctors:
 * - not connected: the same request box as on the Dashboard (Request connection / Ask again, with documents),
 *   and Withdraw request while MediConnect hasn't answered;
 * - connected: since when, and Leave MediConnect with a reason (patients can't find you until you ask again).
 */

import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { fmtDate, type DoctorConnection, type HospitalConnection, type ProviderConnection } from "@/lib/types";
import { DocumentUploads } from "./BusinessDocuments";
import ConnectHospital from "./ConnectHospital";
import { IconTile } from "./DashboardShell";
import Icon from "./Icons";
import { ConnectProvider } from "./ProviderPages";

type Role = "hospital" | "lab" | "pharmacy" | "doctor";
const ENDPOINT: Record<Role, string> = {
  doctor: "/api/doctors/me/connection/",
  hospital: "/api/hospital-admin/connection/",
  lab: "/api/provider/connection/",
  pharmacy: "/api/provider/connection/",
};
const WHAT: Record<Role, { one: string; icon: string; lost: string }> = {
  doctor: { one: "account", icon: "stethoscope", lost: "Patients won't be able to book you, and you won't open patients' records," },
  hospital: { one: "hospital", icon: "hospital", lost: "Patients won't find or book your hospital and doctors" },
  lab: { one: "lab", icon: "flask", lost: "Patients won't find your lab or book tests" },
  pharmacy: { one: "pharmacy", icon: "pill", lost: "Patients won't find your pharmacy or its medicines" },
};

export default function ConnectionSettings({ role }: { role: Role }) {
  const [c, setC] = useState<HospitalConnection | ProviderConnection | DoctorConnection | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0); // re-mounts the request box after leaving

  const load = useCallback(() => {
    api<HospitalConnection | ProviderConnection | DoctorConnection>(ENDPOINT[role]).then(setC).catch((e) => setError(errorMessage(e)));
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
                {c.connected_since ? `Since ${fmtDate(c.connected_since)}. ` : ""}
                {role === "doctor" ? "Patients can book you, and you can open patients' records." : `Patients can find your ${w.one} on MediConnect.`}
              </p>
            </div>
            {!leaving && (
              <button onClick={() => setLeaving(true)} className="btn-outline rounded-xl px-4 py-2.5 text-red-700">Leave MediConnect</button>
            )}
          </div>
          {leaving && (
            <form onSubmit={leave} aria-label="Leave MediConnect" className="mt-5 space-y-3 border-t border-slate-100 pt-5">
              <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
                {w.lost} until you ask again and MediConnect approves it.{" "}
                {role === "doctor" ? "Your profile, schedule and appointments stay." : "Your records, bills and employees stay."}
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
      ) : role === "doctor" ? (
        <ConnectDoctor key={version} onChange={load} />
      ) : role === "hospital" ? (
        <ConnectHospital key={version} onConnected={load} />
      ) : (
        <ConnectProvider key={version} kind={role} onChange={load} />
      )}
    </div>
  );
}

/**
 * A doctor who isn't connected yet: upload the documents and ask MediConnect (2026-12-17); while it waits,
 * Withdraw request; after a decline / changes / leaving, the reason and Ask again.
 */
function ConnectDoctor({ onChange }: { onChange: () => void }) {
  const [c, setC] = useState<DoctorConnection | null>(null);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [missing, setMissing] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const URL = ENDPOINT.doctor;

  const load = useCallback(() => {
    api<DoctorConnection>(URL).then(setC).catch((e) => setError(errorMessage(e)));
  }, [URL]);
  useEffect(load, [load]);

  async function run(path: string, body?: object) {
    setBusy(true);
    setError("");
    try {
      await api(`${URL}${path}`, { method: "POST", body: body ? JSON.stringify(body) : undefined });
      setOpen(false);
      setMessage("");
      load();
      onChange();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!c || c.connected) return error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null;
  const req = c.request;
  const status = req?.status;
  const pending = status === "pending";
  const changes = status === "changes";
  const note = status === "declined" || status === "disconnected" || changes;
  return (
    <section aria-label="Connection" className="dash-card p-5">
      <div className="flex flex-wrap items-center gap-4">
        <IconTile icon="stethoscope" tone={pending ? "orange" : "indigo"} />
        <div className="min-w-0 flex-1">
          <p className="font-[650] text-[#00295c]">
            {pending ? "Waiting for MediConnect to check your documents"
              : status === "disconnected" ? "Disconnected from MediConnect" : status === "left" ? "You left MediConnect" : "Not connected to MediConnect yet"}
          </p>
          <p className="text-sm text-slate-500">
            {pending
              ? `You asked on ${fmtDate(req!.created_at)}. You'll get a notification when MediConnect answers.`
              : "Until you're connected, patients can't book you and you can't open patients' records. Upload your documents and ask MediConnect to connect you."}
          </p>
          {note && (
            <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <span className="font-[650]">
                {changes ? "MediConnect asked for changes" : status === "disconnected" ? "Disconnected" : "Declined"} on {fmtDate(req!.decided_at ?? req!.created_at)}:
              </span>{" "}{req!.admin_note}
            </p>
          )}
        </div>
        {pending ? (
          <button onClick={() => run("withdraw/")} disabled={busy} className="btn-outline rounded-xl px-4 py-2.5">{busy ? "Withdrawing…" : "Withdraw request"}</button>
        ) : !open && (
          <button onClick={() => setOpen(true)} className="btn-solid rounded-xl px-4 py-2.5">
            <Icon name="arrow" className="h-4 w-4" /> {changes ? "Fix and send again" : req ? "Ask again" : "Request connection"}
          </button>
        )}
      </div>
      {open && (
        <form onSubmit={(e) => { e.preventDefault(); if (missing.length) { setError(`Upload these documents first: ${missing.join(", ")}.`); return; } run("", { message }); }}
              aria-label="Request connection" className="mt-5 space-y-3 border-t border-slate-100 pt-5">
          <p className="text-sm text-slate-600">MediConnect checks your documents before connecting you. Only you and MediConnect can open them.</p>
          <DocumentUploads onMissing={setMissing} />
          <label className="block text-sm font-medium text-slate-700">
            Message to MediConnect <span className="font-normal text-slate-400">(optional)</span>
            <input className="input mt-1" maxLength={500} value={message} onChange={(e) => setMessage(e.target.value)} />
          </label>
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy}>{busy ? "Sending…" : changes ? "Send again" : "Send request"}</button>
            <button type="button" onClick={() => setOpen(false)} className="btn-ghost px-4 py-2.5">Cancel</button>
          </div>
        </form>
      )}
      {!open && error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
    </section>
  );
}
