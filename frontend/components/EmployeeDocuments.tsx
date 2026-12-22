"use client";

import { useCallback, useEffect, useState } from "react";
import { api, errorMessage, fetchFile } from "@/lib/api";
import { fmtDate } from "@/lib/types";
import { FileViewer, type ViewedFile } from "./BusinessDocuments";
import { IconTile } from "./DashboardShell";

/**
 * An employee's ID proofs and certificate copies (owner request 2026-12-22): Aadhaar, PAN, degree certificates.
 * Used for a hospital's doctors, nurses and staff (on their page) and a lab's or pharmacy's employees (in Edit).
 * `base` is the API path of the employee's documents, e.g. /api/hospital-admin/staff/12/documents/.
 * Files are private: fetched with the login token and shown in the page, never by a public link.
 */

type EmployeeDoc = {
  id: number; doc_type: string; doc_type_label: string; label: string; name: string;
  original_name: string; content_type: string; size: number; uploaded_at: string;
};

const TYPES = [
  { value: "aadhaar", label: "Aadhaar card" },
  { value: "pan", label: "PAN card" },
  { value: "degree", label: "Degree certificate" },
  { value: "other", label: "Other" },
];
const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

export default function EmployeeDocuments({ base, name }: { base: string; name: string }) {
  const [docs, setDocs] = useState<EmployeeDoc[] | null>(null);
  const [docType, setDocType] = useState("aadhaar");
  const [label, setLabel] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [inputKey, setInputKey] = useState(0); // a new key empties the file input after an upload
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [flash, setFlash] = useState("");
  const [viewing, setViewing] = useState<ViewedFile | null>(null);

  const load = useCallback(() => {
    api<EmployeeDoc[]>(base).then(setDocs).catch((e) => setError(errorMessage(e)));
  }, [base]);
  useEffect(load, [load]);

  async function upload(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setFlash("");
    if (!file) return setError("Choose a file (PDF, JPG or PNG).");
    if (docType === "other" && !label.trim()) return setError("Write what this document is.");
    const body = new FormData();
    body.append("doc_type", docType);
    body.append("label", label.trim());
    body.append("file", file);
    setBusy(true);
    try {
      const d = await api<EmployeeDoc>(base, { method: "POST", body });
      setFlash(`${d.name} added.`);
      setFile(null); setLabel(""); setInputKey((k) => k + 1);
      load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function open(d: EmployeeDoc) {
    setError("");
    try {
      const blob = await fetchFile(`${base}${d.id}/file/`);
      setViewing({ title: d.name, filename: d.original_name, url: URL.createObjectURL(blob), isPdf: blob.type === "application/pdf" });
    } catch (err) {
      setError(errorMessage(err));
    }
  }
  function close() {
    if (viewing) URL.revokeObjectURL(viewing.url);
    setViewing(null);
  }

  async function remove(d: EmployeeDoc) {
    if (!window.confirm(`Remove ${d.name} for ${name}?`)) return;
    setError(""); setFlash("");
    try {
      await api(`${base}${d.id}/`, { method: "DELETE" });
      setFlash(`${d.name} removed.`);
      load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <section aria-label="ID proofs and certificates" className="dash-card p-5">
      <div className="mb-1 flex items-center gap-3">
        <IconTile icon="file" tone="blue" size="sm" />
        <h2 className="text-sm font-[650] text-[#00295c]">ID proofs and certificates{docs ? ` (${docs.length})` : ""}</h2>
      </div>
      <p className="mb-3 text-xs text-slate-500">Copies of {name}&apos;s Aadhaar, PAN and degree certificates. Private: only your account can open them.</p>

      {docs === null ? (
        !error && <p className="py-2 text-sm text-slate-400">Loading…</p>
      ) : docs.length === 0 ? (
        <p className="py-2 text-sm text-slate-500">No documents yet.</p>
      ) : (
        <ul className="mb-3 divide-y divide-slate-100">
          {docs.map((d) => (
            <li key={d.id} aria-label={d.name} className="flex flex-wrap items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-[650] text-[#00295c]">{d.name}</p>
                <p className="truncate text-xs text-slate-500">{d.original_name} · {kb(d.size)} · added {fmtDate(d.uploaded_at)}</p>
              </div>
              <button type="button" onClick={() => open(d)} className="btn-outline px-3 py-1.5 text-xs" aria-label={`Open ${d.name}`}>Open</button>
              <button type="button" onClick={() => remove(d)} aria-label={`Remove ${d.name}`}
                      className="btn border border-red-200 bg-white px-3 py-1.5 text-xs text-red-700 hover:bg-red-50">Remove</button>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={upload} aria-label="Add a document" className="grid gap-3 border-t border-slate-100 pt-3 sm:grid-cols-[12rem_1fr]">
        <label className="text-xs font-[650] text-slate-600">
          Document
          <select className="input mt-1" value={docType} onChange={(e) => setDocType(e.target.value)}>
            {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </label>
        <label className="text-xs font-[650] text-slate-600">
          {docType === "other" ? "What is it?" : <>Which one <span className="font-normal text-slate-400">(optional, e.g. B.Sc Nursing)</span></>}
          <input className="input mt-1" value={label} maxLength={100} onChange={(e) => setLabel(e.target.value)}
                 placeholder={docType === "other" ? "e.g. Experience letter" : ""} />
        </label>
        <label className="text-xs font-[650] text-slate-600 sm:col-span-2">
          File <span className="font-normal text-slate-400">(PDF, JPG or PNG)</span>
          <input key={inputKey} type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                 className="mt-1 block w-full text-sm text-slate-600 file:mr-3 file:rounded-full file:border-0 file:bg-slate-100 file:px-4 file:py-2 file:text-sm file:font-[650] file:text-[#00295c]"
                 onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        {error && <p role="alert" className="text-sm text-red-600 sm:col-span-2">{error}</p>}
        {flash && <p role="status" className="text-sm text-emerald-700 sm:col-span-2">{flash}</p>}
        <div className="sm:col-span-2">
          <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy}>{busy ? "Uploading…" : "Add document"}</button>
        </div>
      </form>
      {viewing && <FileViewer v={viewing} onClose={close} />}
    </section>
  );
}
