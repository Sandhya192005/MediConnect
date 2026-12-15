"use client";

import { useEffect, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { fmtMoney, PAYMENT_METHODS, RECORD_TYPES, type LabTest } from "@/lib/types";
import type { HospitalLink } from "./HospitalLinks";

/** A lab uploads only its own kinds of report (never prescriptions or discharge summaries). */
const LAB_TYPES = RECORD_TYPES.filter((t) => ["lab_report", "scan", "xray", "other"].includes(t.value));

type Line = { name: string; price: string; test?: number };

/**
 * A walk-in patient (owner request 2026-12-14): the tests done with their prices, the report file and the payment,
 * in one step. The report goes into the patient's My Medical Records, the test shows Completed in their Lab
 * Tests, and the bill is made at once (in Bills and the patient's My Payments).
 */
export default function WalkInReportForm({ patientId, phone: knownPhone = "", address: knownAddress = "", onDone }: {
  patientId: string; phone?: string; address?: string; onDone: (message: string) => void;
}) {
  const [catalog, setCatalog] = useState<LabTest[]>([]);
  const [hospitals, setHospitals] = useState<{ id: number; name: string }[]>([]);
  const [lines, setLines] = useState<Line[]>([{ name: "", price: "" }]);
  const [recordType, setRecordType] = useState("lab_report");
  const [title, setTitle] = useState("");
  const [hospital, setHospital] = useState("");
  const [method, setMethod] = useState("");
  const [discount, setDiscount] = useState("");
  const [notes, setNotes] = useState("");
  const [phone, setPhone] = useState(knownPhone);
  const [address, setAddress] = useState(knownAddress);
  const [file, setFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api<LabTest[]>("/api/lab/tests/?active=1").then(setCatalog).catch(() => {});
    api<HospitalLink[]>("/api/provider/hospital-links/")
      .then((links) => setHospitals(links.filter((l) => l.status === "connected").map((l) => l.hospital)))
      .catch(() => {});
  }, []);

  // The price list may arrive after a test name was typed: fill in the prices still empty.
  useEffect(() => {
    if (!catalog.length) return;
    setLines((ls) => ls.map((l) => {
      const t = !l.price && catalog.find((c) => c.name.toLowerCase() === l.name.trim().toLowerCase());
      return t ? { ...l, price: String(t.price), test: t.id } : l;
    }));
  }, [catalog]);

  const total = Math.max(0, lines.reduce((s, l) => s + (Number(l.price) || 0), 0) - (Number(discount) || 0));
  const setLine = (n: number, patch: Partial<Line>) => setLines(lines.map((l, k) => (k === n ? { ...l, ...patch } : l)));
  function pick(n: number, name: string) {
    const t = catalog.find((c) => c.name.toLowerCase() === name.trim().toLowerCase());
    setLine(n, t ? { name, price: String(t.price), test: t.id } : { name, test: undefined });
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return setError("Choose the report file (PDF, JPG or PNG).");
    setBusy(true);
    setError("");
    const form = new FormData();
    form.append("patient_id", patientId);
    form.append("tests", JSON.stringify(lines.filter((l) => l.name.trim()).map((l) => ({ name: l.name.trim(), price: l.price || "0", ...(l.test && { test: l.test }) }))));
    form.append("record_type", recordType);
    form.append("file", file);
    if (title.trim()) form.append("title", title.trim());
    if (hospital) form.append("hospital", hospital);
    if (method) form.append("method", method);
    if (discount) form.append("discount", discount);
    if (notes.trim()) form.append("notes", notes.trim());
    form.append("phone", phone.trim());
    form.append("address", address.trim());
    try {
      const r = await api<{ bill: { number: string } }>("/api/lab/walk-in-reports/", { method: "POST", body: form });
      setLines([{ name: "", price: "" }]);
      setTitle(""); setHospital(""); setMethod(""); setDiscount(""); setNotes(""); setFile(null); // phone/address stay
      if (fileInput.current) fileInput.current.value = "";
      onDone(`Report saved to the patient's records and bill ${r.bill.number} made${method ? " (paid)" : " (waiting for payment)"}.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} aria-label="Walk-in patient report" className="dash-card space-y-4 p-5">
      <div>
        <p className="text-base font-[650] text-[#00295c]">Walk-in patient: report and bill</p>
        <p className="mt-1 text-xs text-slate-500">The report goes into the patient&apos;s medical records, and the bill into Bills below and their My Payments.</p>
      </div>

      <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
        <label className="block text-sm font-medium text-slate-700">
          Phone <span className="font-normal text-slate-400">(optional)</span>
          <input className="input mt-1" type="tel" maxLength={20} placeholder="98400 12345" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </label>
        <label className="block text-sm font-medium text-slate-700">
          Address <span className="font-normal text-slate-400">(optional)</span>
          <input className="input mt-1" maxLength={300} value={address} onChange={(e) => setAddress(e.target.value)} />
        </label>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-slate-700">Tests done</legend>
        <datalist id="lab-test-names">{catalog.map((t) => <option key={t.id} value={t.name} />)}</datalist>
        {lines.map((l, n) => (
          <div key={n} className="grid grid-cols-[1fr_6.5rem_auto] gap-2">
            <input className="input py-2" list="lab-test-names" required maxLength={120} placeholder="e.g. Ultrasound - hand"
                   aria-label={`Test ${n + 1}`} value={l.name} onChange={(e) => pick(n, e.target.value)} />
            <input className="input py-2" type="number" min={0} step="0.01" required placeholder="₹ Price"
                   aria-label={`Test ${n + 1} price`} value={l.price} onChange={(e) => setLine(n, { price: e.target.value })} />
            <button type="button" onClick={() => setLines(lines.filter((_, k) => k !== n))} disabled={lines.length === 1}
                    className="btn-ghost px-2 text-xs text-red-700" aria-label={`Remove test ${n + 1}`}>Remove</button>
          </div>
        ))}
        <button type="button" onClick={() => setLines([...lines, { name: "", price: "" }])} className="btn-ghost px-0 text-sm text-teal-600">
          + Add another test
        </button>
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-medium text-slate-700">
          Report type
          <select className="input mt-1" value={recordType} onChange={(e) => setRecordType(e.target.value)}>
            {LAB_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </label>
        <label className="block text-sm font-medium text-slate-700">
          Report title <span className="font-normal text-slate-400">(optional)</span>
          <input className="input mt-1" maxLength={150} placeholder="Test names + report" value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
      </div>
      <label className="block text-sm font-medium text-slate-700">
        Report file
        <input ref={fileInput} type="file" required className="input mt-1 py-2" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
               onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </label>
      <label className="block text-sm font-medium text-slate-700">
        Prescription from <span className="font-normal text-slate-400">(only if it names a connected hospital)</span>
        <select className="input mt-1" value={hospital} onChange={(e) => setHospital(e.target.value)}>
          <option value="">No hospital: my own customer</option>
          {hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
        </select>
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-medium text-slate-700">
          Payment
          <select className="input mt-1" value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="">Not paid yet</option>
            {PAYMENT_METHODS.map(([v, label]) => <option key={v} value={v}>Paid by {label}</option>)}
          </select>
        </label>
        <label className="block text-sm font-medium text-slate-700">
          Discount <span className="font-normal text-slate-400">(₹, optional)</span>
          <input className="input mt-1" type="number" min={0} step="0.01" value={discount} onChange={(e) => setDiscount(e.target.value)} />
        </label>
      </div>
      <label className="block text-sm font-medium text-slate-700">
        Note <span className="font-normal text-slate-400">(optional)</span>
        <input className="input mt-1" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy}>{busy ? "Saving…" : "Save report and bill"}</button>
        <span className="text-sm text-slate-600">Bill total: <strong className="text-[#00295c]">{fmtMoney(total)}</strong></span>
      </div>
    </form>
  );
}
