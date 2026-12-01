"use client";

import { useEffect, useRef, useState } from "react";
import { downloadFile, errorMessage, fetchFile } from "@/lib/api";
import { fmtDate, fmtSize, RECORD_TYPES, type MedicalRecord } from "@/lib/types";
import { EmptyState, IconTile, type Tone } from "./DashboardShell";
import Icon from "./Icons";

const TONE: Record<string, Tone> = { lab_report: "rose", scan: "indigo", xray: "blue", prescription: "teal", discharge: "orange", other: "teal" };

/** A list of medical records with Open (view in the page), Download, and Delete for the owner's own copy. */
export default function RecordList({
  records,
  onDelete,
  empty,
  viewer = "patient",
}: {
  records: MedicalRecord[];
  /** The patient's own list, or a hospital's (it may delete only its own uploads: `can_delete`). */
  onDelete?: (r: MedicalRecord) => Promise<void>;
  empty: { title: string; text?: string };
  /** Who deletes: each side deletes only its own copy of a hospital's or lab's upload (2026-11-21, 2026-11-30). */
  viewer?: "patient" | "hospital" | "lab";
}) {
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [viewing, setViewing] = useState<Viewing | null>(null);

  async function run(id: number, task: () => Promise<void>) {
    setBusy(id);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  if (records.length === 0) return <EmptyState icon="folder" title={empty.title} text={empty.text} />;

  return (
    <>
      {error && <p role="alert" className="mb-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      <ul className="divide-y divide-slate-100">
        {records.map((r) => (
          <li key={r.id} className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <IconTile icon={RECORD_TYPES.find((t) => t.value === r.record_type)?.icon ?? "file"} tone={TONE[r.record_type]} size="sm" />
              <div className="min-w-0">
                <p className="truncate text-sm font-[650] text-[#00295c]">{r.title}</p>
                <p className="truncate text-xs text-slate-500">
                  {r.record_type_label}
                  {r.record_date && ` · ${fmtDate(r.record_date)}`} · {fmtSize(r.size)} · {r.original_name}
                </p>
                {(r.uploaded_by_hospital_name || r.uploaded_by_provider_name || r.uploaded_by_doctor_name) && viewer !== "lab" && (
                  <p className="text-xs font-[650] text-teal-700">Uploaded by {r.uploaded_by_hospital_name ?? r.uploaded_by_provider_name ?? r.uploaded_by_doctor_name}</p>
                )}
                {r.notes && <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">{r.notes}</p>}
              </div>
            </div>
            <div className="flex gap-2">
              {/* Open: see the file inside the page, without saving it (owner request 2026-11-26). */}
              <button
                onClick={() => run(r.id, async () => {
                  const blob = await fetchFile(`/api/records/${r.id}/file/`);
                  setViewing({ record: r, url: URL.createObjectURL(blob), isPdf: blob.type === "application/pdf" });
                })}
                disabled={busy === r.id}
                className="btn-solid px-3 py-1.5 text-xs"
                aria-label={`Open ${r.title}`}
              >
                <Icon name="eye" className="h-3.5 w-3.5" />
                Open
              </button>
              <button
                onClick={() => run(r.id, () => downloadFile(`/api/records/${r.id}/file/`, r.original_name))}
                disabled={busy === r.id}
                className="btn-outline px-3 py-1.5 text-xs"
                aria-label={`Download ${r.title}`}
              >
                <Icon name="arrow" className="h-3.5 w-3.5 rotate-90" />
                Download
              </button>
              {onDelete && r.can_delete !== false && (
                <button
                  onClick={() => window.confirm(deleteQuestion(r, viewer)) && run(r.id, () => onDelete(r))}
                  disabled={busy === r.id}
                  className="btn border border-red-200 bg-white px-3 py-1.5 text-xs text-red-700 hover:bg-red-50"
                  aria-label={`Delete ${r.title}`}
                >
                  Delete
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {viewing && (
        <RecordViewer
          v={viewing}
          onClose={() => { URL.revokeObjectURL(viewing.url); setViewing(null); }}
        />
      )}
    </>
  );
}

type Viewing = { record: MedicalRecord; url: string; isPdf: boolean };

/** The file shown inside the page (PDF in the browser's viewer, JPG/PNG as a picture). Esc or Close shuts it. */
function RecordViewer({ v, onClose }: { v: Viewing; onClose: () => void }) {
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
      <div role="dialog" aria-modal="true" aria-label={v.record.title} onClick={(e) => e.stopPropagation()}
           className="flex h-full max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
        <div className="flex items-center gap-3 border-b border-slate-200 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-[650] text-[#00295c]">{v.record.title}</p>
            <p className="truncate text-xs text-slate-500">{v.record.original_name}</p>
          </div>
          <a href={v.url} download={v.record.original_name} className="btn-outline px-3 py-1.5 text-xs">
            <Icon name="arrow" className="h-3.5 w-3.5 rotate-90" /> Download
          </a>
          <button ref={closeRef} onClick={onClose} className="btn-outline px-3 py-1.5 text-xs" aria-label="Close">Close</button>
        </div>
        <div className="min-h-0 flex-1 bg-slate-100">
          {v.isPdf ? (
            <iframe src={v.url} title={v.record.title} className="h-full w-full" />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- a private file from memory, not a public image
            <img src={v.url} alt={v.record.title} className="mx-auto h-full w-auto max-w-full object-contain" />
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

/** What Delete does, in plain words: a hospital's upload has two copies, one for each side (2026-11-21). */
function deleteQuestion(r: MedicalRecord, viewer: "patient" | "hospital" | "lab") {
  if (viewer === "hospital") return `Delete "${r.title}" from your hospital's records? The patient keeps their copy.`;
  if (viewer === "lab") return `Delete "${r.title}" from your lab's records? The patient keeps their copy.`;
  const uploader = r.uploaded_by_hospital_name ?? r.uploaded_by_provider_name;
  if (uploader) return `Remove "${r.title}" from your records? ${uploader} keeps its copy.`;
  return `Delete "${r.title}"? The file is removed for good.`;
}
