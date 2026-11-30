"use client";

import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { Panel } from "./DashboardShell";

const label = "block text-sm font-medium text-slate-700";

/** Change password (Settings → Sign-in & security), for every role. */
export default function PasswordForm({ onClose }: { onClose: () => void }) {
  const [f, setF] = useState({ current_password: "", new_password: "", confirm: "" });
  const [busy, setBusy] = useState(false);
  const [ok, setOk] = useState("");
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setOk("");
    setError("");
    if (f.new_password !== f.confirm) return setError("The two new passwords don't match.");
    setBusy(true);
    try {
      await api("/api/auth/change-password/", {
        method: "POST",
        body: JSON.stringify({ current_password: f.current_password, new_password: f.new_password }),
      });
      setF({ current_password: "", new_password: "", confirm: "" });
      setOk("Your password has been changed.");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Change password">
      <form onSubmit={submit} className="space-y-3">
        <label className={label}>Current password<input className="input mt-1" type="password" autoComplete="current-password" required value={f.current_password} onChange={(e) => setF({ ...f, current_password: e.target.value })} /></label>
        <label className={label}>New password<input className="input mt-1" type="password" autoComplete="new-password" required minLength={8} value={f.new_password} onChange={(e) => setF({ ...f, new_password: e.target.value })} /></label>
        <label className={label}>Repeat new password<input className="input mt-1" type="password" autoComplete="new-password" required value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></label>
        <p className="text-xs text-slate-500">At least 8 characters, not too similar to your name or email, and not a common password.</p>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        {ok && <p role="status" className="text-sm text-teal-700">{ok}</p>}
        <div className="flex flex-wrap gap-3">
          <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy}>{busy ? "Changing…" : "Change password"}</button>
          <button type="button" onClick={onClose} className="rounded-xl border border-slate-200 px-5 py-2.5 text-sm text-slate-700 hover:bg-slate-50">
            {ok ? "Close" : "Cancel"}
          </button>
        </div>
      </form>
    </Panel>
  );
}
