"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage, fetchFile } from "@/lib/api";
import { fmtDate, type BusinessDocRow, type BusinessDocuments as DocList } from "@/lib/types";
import Icon from "./Icons";

/**
 * The documents a hospital, lab or pharmacy sends with its connection request (owner request 2026-12-04):
 * its licence and registrations. `DocumentUploads` is the business's side (upload, replace, remove while
 * the request isn't waiting), `DocumentList` the platform admin's (open each one before approving).
 * Files are private: they're fetched with the login token and shown in the page, never by a public link.
 */

const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

export type ViewedFile = { title: string; filename: string; url: string; isPdf: boolean };

/** A private file shown inside the page (PDF in the browser's viewer, JPG/PNG as a picture). Esc or Close shuts it. */
export function FileViewer({ v, onClose }: { v: ViewedFile; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose); // the parent re-renders often; focus only once, when the viewer opens
  close.current = onClose;
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-2 sm:p-6" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={v.title} onClick={(e) => e.stopPropagation()}
           className="flex h-full max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
        <div className="flex items-center gap-3 border-b border-slate-200 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-[650] text-[#00295c]">{v.title}</p>
            <p className="truncate text-xs text-slate-500">{v.filename}</p>
          </div>
          <a href={v.url} download={v.filename} className="btn-outline px-3 py-1.5 text-xs">
            <Icon name="arrow" className="h-3.5 w-3.5 rotate-90" /> Download
          </a>
          <button ref={closeRef} onClick={onClose} className="btn-outline px-3 py-1.5 text-xs" aria-label="Close">Close</button>
        </div>
        <div className="min-h-0 flex-1 bg-slate-100">
          {v.isPdf ? (
            <iframe src={v.url} title={v.title} className="h-full w-full" />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- a private file from memory, not a public image
            <img src={v.url} alt={v.title} className="mx-auto h-full w-auto max-w-full object-contain" />
          )}
        </div>
        {v.isPdf && (
          <p className="border-t border-slate-200 px-4 py-2 text-xs text-slate-500">
            If the PDF doesn&apos;t show (some phones can&apos;t show PDFs inside a page), use Download.
          </p>
        )}
      </div>
    </div>
  );
}

/** Opens one document in the viewer: fetched with the token, kept in memory only while it's shown. */
function useOpenDocument() {
  const [viewing, setViewing] = useState<ViewedFile | null>(null);
  const [error, setError] = useState("");
  async function open(d: BusinessDocRow) {
    if (!d.document) return;
    setError("");
    try {
      const blob = await fetchFile(`/api/business-documents/${d.document.id}/file/`);
      setViewing({ title: d.label, filename: d.document.original_name, url: URL.createObjectURL(blob), isPdf: blob.type === "application/pdf" });
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  function close() {
    if (viewing) URL.revokeObjectURL(viewing.url);
    setViewing(null);
  }
  const viewer = viewing ? <FileViewer v={viewing} onClose={close} /> : null;
  return { open, viewer, error };
}

function RequiredTag({ required }: { required: boolean }) {
  return required
    ? <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-[650] text-rose-700">Required</span>
    : <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-500">Optional</span>;
}

/** The business's side: one row per document; Upload / Replace / Remove while it may change them. */
export function DocumentUploads({ onMissing }: { onMissing?: (missing: string[]) => void }) {
  const [data, setData] = useState<DocList | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const { open, viewer, error: openError } = useOpenDocument();
  const report = useRef(onMissing);
  report.current = onMissing;

  const show = useCallback((d: DocList) => {
    setData(d);
    report.current?.(d.missing);
  }, []);
  useEffect(() => {
    api<DocList>("/api/business-documents/").then(show).catch((e) => setError(errorMessage(e)));
  }, [show]);

  async function upload(type: string, file: File | undefined) {
    if (!file) return;
    setBusy(type);
    setError("");
    try {
      const body = new FormData();
      body.append("doc_type", type);
      body.append("file", file);
      show(await api<DocList>("/api/business-documents/", { method: "POST", body }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy("");
    }
  }
  async function remove(d: BusinessDocRow) {
    if (!d.document || !window.confirm(`Remove "${d.label}"?`)) return;
    setBusy(d.type);
    setError("");
    try {
      show(await api<DocList>(`/api/business-documents/${d.document.id}/`, { method: "DELETE" }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy("");
    }
  }

  if (!data) return error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null;
  return (
    <section aria-label="Documents" className="space-y-2">
      <p className="text-sm font-medium text-slate-700">Documents</p>
      <p className="text-xs text-slate-500">
        {data.editable
          ? "MediConnect checks these before connecting you. PDF, JPG or PNG. Only you and the MediConnect team can open them; patients never see them."
          : "Locked while MediConnect checks your request."}
      </p>
      <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
        {data.documents.map((d) => (
          <li key={d.type} aria-label={d.label} className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-sm">
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-[650] text-[#00295c]">{d.label}</span>
                <RequiredTag required={d.required} />
              </span>
              <span className="block text-xs text-slate-500">
                {d.document ? `${d.document.original_name} · ${kb(d.document.size)} · ${fmtDate(d.document.uploaded_at)}`
                  : busy === d.type ? "Uploading…" : "Not uploaded yet"}
              </span>
            </span>
            {d.document && (
              <button type="button" onClick={() => open(d)} className="btn-outline px-3 py-1.5 text-xs">Open</button>
            )}
            {data.editable && (
              <>
                <label className={`btn-outline cursor-pointer px-3 py-1.5 text-xs ${busy ? "pointer-events-none opacity-60" : ""}`}>
                  {d.document ? "Replace" : "Upload"}
                  <input type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" className="sr-only"
                         aria-label={`${d.document ? "Replace" : "Upload"} ${d.label}`}
                         onChange={(e) => { upload(d.type, e.target.files?.[0]); e.target.value = ""; }} />
                </label>
                {d.document && (
                  <button type="button" onClick={() => remove(d)} disabled={!!busy}
                          className="px-2 py-1.5 text-xs font-medium text-red-700 hover:underline">Remove</button>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      {(error || openError) && <p role="alert" className="text-sm text-red-600">{error || openError}</p>}
      {viewer}
    </section>
  );
}

/** The platform admin's side: what the business sent, each one opened in the page; missing required ones in red. */
export function DocumentList({ docs, name }: { docs: BusinessDocRow[]; name: string }) {
  const { open, viewer, error } = useOpenDocument();
  const sent = docs.filter((d) => d.document);
  const missing = docs.filter((d) => d.required && !d.document);
  return (
    <div className="mt-3">
      <p className="text-xs font-[650] uppercase tracking-wide text-slate-500">Documents ({sent.length})</p>
      <ul aria-label={`Documents from ${name}`} className="mt-1.5 flex flex-wrap gap-2">
        {sent.map((d) => (
          <li key={d.type}>
            <button type="button" onClick={() => open(d)} aria-label={`Open ${d.label}`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:border-teal-300 hover:bg-teal-50">
              <Icon name="file" className="h-3.5 w-3.5 text-teal-700" /> {d.label}
              {!d.required && <span className="text-slate-400">(optional)</span>}
            </button>
          </li>
        ))}
        {missing.map((d) => (
          <li key={d.type} className="inline-flex items-center rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs text-rose-700">Missing: {d.label}</li>
        ))}
        {sent.length === 0 && missing.length === 0 && <li className="text-xs text-slate-500">None sent.</li>}
      </ul>
      {error && <p role="alert" className="mt-1 text-xs text-red-600">{error}</p>}
      {viewer}
    </div>
  );
}
