import { fmtDate, type LabOrder, type MedicalRecord } from "./types";

/**
 * Search on a page's own list (owner request 2026-12-22: the patient's records, prescriptions and payments).
 * Every typed word must appear somewhere in the item's text, in any order and any case:
 * "apollo cbc" finds a CBC report from Apollo Labs.
 */
export function matchesSearch(q: string, parts: (string | number | null | undefined)[]): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = parts.filter((p) => p !== null && p !== undefined && p !== "").join(" ").toLowerCase();
  return words.every((w) => text.includes(w));
}

/** What a medical record can be found by: title, type, who added it, notes, file name and dates. */
export function recordSearchParts(r: MedicalRecord) {
  return [r.title, r.record_type_label, r.notes, r.original_name, r.uploaded_by_hospital_name, r.uploaded_by_provider_name,
    r.uploaded_by_doctor_name, r.record_date, r.record_date && fmtDate(r.record_date), r.created_at.slice(0, 10), fmtDate(r.created_at)];
}

type Bill = { number: string; issued_on: string; status_label: string; method_label?: string; total: number | string;
  hospital: { name: string }; items: { description: string }[] };

/** What a bill or payment slip can be found by: place, number, items, status, payment method, date and amount. */
export function billSearchParts(b: Bill) {
  return [b.hospital.name, b.number, ...b.items.map((i) => i.description), b.status_label, b.method_label, b.issued_on,
    fmtDate(b.issued_on), String(Number(b.total))];
}

/** " (3)" normally; " (1 of 3)" while searching. */
export const countLabel = (q: string, shown: number, all: number) => (q.trim() ? ` (${shown} of ${all})` : ` (${all})`);

/** What a lab order can be found by (My Lab Orders, 2026-12-23): tests, lab, status, sample ID, bill, date, amount. */
export function labOrderSearchParts(o: LabOrder) {
  return [...o.items.map((i) => i.name), o.lab.name, o.lab.city, o.status_label, o.status === "report_ready" ? "completed" : "",
    o.sample_id, o.source_label, o.ordered_by_name, o.bill?.number, o.created_at.slice(0, 10), fmtDate(o.created_at), String(Number(o.total))];
}
