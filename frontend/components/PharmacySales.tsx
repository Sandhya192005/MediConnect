"use client";

import Link from "next/link";
import { Fragment, useEffect, useState } from "react";
import { billSearchParts, countLabel, matchesSearch } from "@/lib/search";
import { api, errorMessage } from "@/lib/api";
import { fmtDate, fmtDateTime, fmtMoney, PAYMENT_METHODS, type FoundMedicine, type PaymentMethod, type PaymentSlip } from "@/lib/types";
import { EmptyState, Panel, SkeletonRows, StatCard } from "./DashboardShell";
import Icon from "./Icons";
import { SlipStatus } from "./PaymentSlipView";
import PlaceBadge from "./PlaceBadge";

/**
 * Counter sales (owner request 2026-11-30, lab & pharmacy Step 7). The server takes stock from the batch that
 * expires first and refuses a sale it can't cover; a cancelled sale puts the units back into the same batches.
 * Sales come back in the hospital slip's shape, so the slip page prints them.
 */

export type PharmacySale = Omit<PaymentSlip, "patient" | "items"> & {
  sold_at: string;
  patient: PaymentSlip["patient"] & { address: string };
  // Where the customer came from (2026-12-14): a sale on a prescription from a hospital or its doctors is a
  // "Customer from Hospital"; every other sale is the pharmacy's own customer.
  source: "hospital" | "own";
  rx_hospital: string | null;
  rx_doctor: string;
  rx_title: string;
  rx_date: string | null;
  rx_note: string;
  items: (PaymentSlip["items"][number] & { prescription_required: boolean; batches: { batch_no: string; expiry_date: string; quantity: number }[] })[];
};
export type Source = "" | "hospital" | "own";

export const SOURCES: { value: Source; label: string; key: "all" | "hospital" | "own" }[] = [
  { value: "", label: "All Customers", key: "all" },
  { value: "hospital", label: "Customers from Hospital", key: "hospital" },
  { value: "own", label: "My Own Customers", key: "own" },
];
type Line = { med: FoundMedicine; price: number; quantity: number };

/** Columns per list (owner request 2026-12-14): each list shows what matters for that kind of customer. */
export function SalesTable({ sales, source, cancelling, reason, onCancelStart, onCancelStop, onReason, onCancel }: {
  sales: PharmacySale[]; source: Source; cancelling: number | null; reason: string;
  onCancelStart: (id: number) => void; onCancelStop: () => void; onReason: (r: string) => void; onCancel: (id: number) => void;
}) {
  const th = "whitespace-nowrap px-3 py-2 text-left text-xs font-[650] uppercase tracking-wide text-slate-500";
  const td = "px-3 py-2.5 align-top text-sm";
  // Bill no. carries the date and time; Amount carries how it was paid; Status carries the actions.
  const heads = source === "hospital"
    ? ["Bill no.", "Patient", "Phone", "Hospital", "Doctor", "Prescription", "Medicines", "Amount", "Status"]
    : source === "own"
      ? ["Bill no.", "Customer", "Phone", "Address", "Prescription", "Medicines", "Amount", "Status"]
      : ["Bill no.", "Customer", "Phone", "Customer type", "Medicines", "Amount", "Status"];
  const dash = <span className="text-slate-400">—</span>;
  const who = (s: PharmacySale) => (
    <>
      <span className="block font-[650] text-[#00295c]">{s.patient.name}</span>
      {s.patient.patient_id && <span className="block font-mono text-xs text-slate-500">{s.patient.patient_id}</span>}
    </>
  );
  const medicines = (s: PharmacySale) => (
    <ul className="space-y-0.5">{s.items.map((i, k) => <li key={k}>{i.description} <span className="text-slate-500">×{i.quantity}</span></li>)}</ul>
  );
  const prescription = (s: PharmacySale) =>
    s.rx_title ? <><span className="block">{s.rx_title}</span>{s.rx_date && <span className="block text-xs text-slate-500">{fmtDate(s.rx_date)}</span>}</>
    : s.rx_note ? <span>Seen: {s.rx_note}</span>
    : s.items.some((i) => i.prescription_required) ? dash : <span className="text-slate-400">Not needed</span>;

  return (
    <div className="-mx-2 overflow-x-auto">
      <table className="w-full min-w-[760px] border-collapse">
        <thead><tr className="border-b border-slate-200">{heads.map((h, k) => <th key={k} className={th}>{h}</th>)}</tr></thead>
        <tbody>
          {sales.map((s) => (
            <Fragment key={s.id}>
              <tr aria-label={`Sale ${s.number}`} className="border-b border-slate-100">
                <td className={`${td} whitespace-nowrap`}>
                  <span className="block font-mono font-[650] text-[#00295c]">{s.number}</span>
                  <span className="block text-xs text-slate-500">{fmtDateTime(s.sold_at)}</span>
                </td>
                <td className={td}>{who(s)}</td>
                <td className={`${td} whitespace-nowrap`}>{s.patient.phone || dash}</td>
                {source === "hospital" && <>
                  <td className={td}>{s.rx_hospital || dash}</td>
                  <td className={td}>{s.rx_doctor || dash}</td>
                  <td className={td}>{prescription(s)}</td>
                </>}
                {source === "own" && <>
                  <td className={td}>{s.patient.address || dash}</td>
                  <td className={td}>{prescription(s)}</td>
                </>}
                {source === "" && (
                  <td className={td}>
                    {s.source === "hospital"
                      ? <span className="inline-block rounded-xl bg-indigo-50 px-2 py-0.5 text-xs font-[650] text-indigo-700">From {s.rx_hospital}</span>
                      : <span className="inline-block whitespace-nowrap rounded-full bg-slate-100 px-2 py-0.5 text-xs font-[650] text-slate-600">Own customer</span>}
                  </td>
                )}
                <td className={td}>{medicines(s)}</td>
                <td className={`${td} whitespace-nowrap`}>
                  <span className="block font-bold tabular-nums text-[#00295c]">{fmtMoney(s.total)}</span>
                  <span className="block text-xs text-slate-500">{s.method_label}</span>
                </td>
                <td className={td}>
                  <SlipStatus s={s as unknown as PaymentSlip} />
                  {s.status === "cancelled" && s.cancel_reason && <span className="mt-1 block text-xs text-slate-500">Cancelled: {s.cancel_reason}</span>}
                  <span className="mt-2 flex items-center gap-2 whitespace-nowrap">
                    <Link href={`/pharmacy/sales/${s.id}`} className="btn-outline px-3 py-1.5 text-xs" aria-label={`Open bill ${s.number}`}>
                      <Icon name="rupee" className="h-3.5 w-3.5" /> Open bill
                    </Link>
                    {s.status === "completed" && cancelling !== s.id && (
                      <button onClick={() => onCancelStart(s.id)} className="text-xs font-medium text-red-700 hover:underline">Cancel</button>
                    )}
                  </span>
                </td>
              </tr>
              {cancelling === s.id && (
                <tr className="border-b border-slate-100">
                  <td colSpan={heads.length} className="px-3 pb-3">
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <input className="input flex-1 py-2" maxLength={300} aria-label="Reason for cancelling" placeholder="Reason (e.g. returned unopened)"
                             value={reason} onChange={(e) => onReason(e.target.value)} />
                      <button disabled={!reason.trim()} onClick={() => onCancel(s.id)} className="btn border border-red-200 bg-white px-4 py-2 text-sm text-red-700 hover:bg-red-50">
                        Cancel sale (stock goes back)
                      </button>
                      <button onClick={onCancelStop} className="btn-ghost px-4 py-2 text-sm">Keep it</button>
                    </div>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export type CounterCustomer = { patientId?: string; name?: string; phone?: string; address?: string };

/**
 * The counter: find a medicine (with its shelf place and stock), add it, set quantities, take payment.
 * On a customer's page (2026-12-15) it starts with that customer's details, and `rx` is the prescription being filled.
 */
export function Counter({ onSold, customer = {}, rx = null, onClearRx }: {
  onSold: (sale: PharmacySale) => void; customer?: CounterCustomer; rx?: { id: number; title: string } | null; onClearRx?: () => void;
}) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<FoundMedicine[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [prices, setPrices] = useState<Record<number, number>>({});
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [discount, setDiscount] = useState("");
  const [patientId, setPatientId] = useState(customer.patientId ?? "");
  const [name, setName] = useState(customer.name ?? "");
  const [phone, setPhone] = useState(customer.phone ?? "");
  const [address, setAddress] = useState(customer.address ?? "");
  const [rxNote, setRxNote] = useState("");
  // The patient a typed ID belongs to (2026-12-15): their name confirms it, and empty fields fill in from it.
  const [who, setWho] = useState<{ ok: boolean; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<PharmacySale | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      if (q.trim().length < 2) return setFound([]);
      api<FoundMedicine[]>(`/api/pharmacy/find/?q=${encodeURIComponent(q.trim())}`).then((f) => setFound(f.filter((m) => m.active))).catch(() => setFound([]));
    }, 200);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    const id = patientId.trim().toUpperCase();
    if (!/^P\d{6}$/.test(id)) return setWho(null);
    const t = setTimeout(() => {
      api<{ patient: { name: string; phone: string; address: string } }>(`/api/pharmacy/patients/${id}/prescriptions/`)
        .then(({ patient: p }) => {
          setWho({ ok: true, name: p.name });
          setName((v) => v || p.name);
          setPhone((v) => v || p.phone);
          setAddress((v) => v || p.address);
        })
        .catch(() => setWho({ ok: false, name: "" }));
    }, 400);
    return () => clearTimeout(t);
  }, [patientId]);

  async function add(m: FoundMedicine) {
    setDone(null);
    setQ(""); // clear first, so whatever is typed next isn't wiped when the price arrives
    setFound([]);
    let price = prices[m.id];
    if (price === undefined) {
      try {
        price = Number((await api<{ sale_price: number | string }>(`/api/pharmacy/medicines/${m.id}/`)).sale_price);
      } catch (e) {
        return setError(errorMessage(e));
      }
      setPrices((p) => ({ ...p, [m.id]: price }));
    }
    setLines((ls) => (ls.some((l) => l.med.id === m.id) ? ls : [...ls, { med: m, price, quantity: 1 }]));
  }

  const subtotal = lines.reduce((s, l) => s + l.price * l.quantity, 0);
  const total = Math.max(0, subtotal - (Number(discount) || 0));
  const needsRx = lines.some((l) => l.med.prescription_required) && !rx;

  async function sell() {
    setBusy(true);
    setError("");
    try {
      const sale = await api<PharmacySale>("/api/pharmacy/sales/", {
        method: "POST",
        body: JSON.stringify({ items: lines.map((l) => ({ medicine: l.med.id, quantity: l.quantity })), method, discount: discount || 0,
                               patient_id: patientId, customer_name: name,
                               customer_phone: phone, customer_address: address, rx_note: rxNote, ...(rx && { prescription: rx.id }) }),
      });
      setDone(sale);
      setLines([]);
      setDiscount("");
      setRxNote("");
      // Back to this page's customer (blank on the Customers list, for the next walk-in).
      setPatientId(customer.patientId ?? "");
      setName(customer.name ?? "");
      setPhone(customer.phone ?? "");
      setAddress(customer.address ?? "");
      onClearRx?.();
      onSold(sale);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Counter">
      <div className="space-y-4">
        {rx && (
          <p role="note" className="flex flex-wrap items-center gap-2 rounded-xl bg-indigo-50 px-4 py-2.5 text-sm text-indigo-900">
            <Icon name="file" className="h-4 w-4" />
            <span className="min-w-0 flex-1">Filling <span className="font-[650]">{rx.title}</span> for patient <span className="font-mono">{patientId}</span>. Rx medicines need no note.</span>
            {onClearRx && <button type="button" onClick={onClearRx} className="text-xs font-medium underline">Unlink</button>}
          </p>
        )}
        <div className="relative">
          <input className="input rounded-xl py-2.5" placeholder="Add a medicine: type a brand or generic name" aria-label="Add a medicine"
                 value={q} onChange={(e) => setQ(e.target.value)} />
          {found.length > 0 && (
            <ul className="absolute z-10 mt-1 max-h-72 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg" aria-label="Matches">
              {found.map((m) => (
                <li key={m.id}>
                  <button type="button" onClick={() => add(m)} disabled={m.stock === 0}
                          className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-slate-50 disabled:opacity-50">
                    <span className="min-w-0 flex-1">
                      <span className="font-[650] text-[#00295c]">{m.name}</span>
                      {m.prescription_required && <span className="ml-1 rounded-full bg-indigo-50 px-1.5 text-[10px] font-[650] text-indigo-700">Rx</span>}
                      <span className="block text-xs text-slate-500">{m.generic_name || m.form} · {m.stock} {m.unit}s in stock</span>
                    </span>
                    <PlaceBadge place={m.place} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {lines.length === 0 ? (
          done ? (
            <p role="status" className="rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
              Sold: <span className="font-mono font-[650]">{done.number}</span> · {fmtMoney(done.total)} · {done.method_label}.{" "}
              <Link href={`/pharmacy/sales/${done.id}`} className="font-[650] underline">Open bill</Link>
            </p>
          ) : <p className="text-sm text-slate-500">Search above and add medicines to the bill.</p>
        ) : (
          <>
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-100" aria-label="Bill">
              {lines.map((l, n) => (
                <li key={l.med.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                  <span className="min-w-0 flex-1 text-sm">
                    <span className="font-[650] text-[#00295c]">{l.med.name}</span>
                    {l.med.prescription_required && <span className="ml-1 rounded-full bg-indigo-50 px-1.5 text-[10px] font-[650] text-indigo-700">Rx</span>}
                    <span className="block text-xs text-slate-500">{fmtMoney(l.price)} per {l.med.unit} · {l.med.stock} in stock · shelf {l.med.place || "—"}</span>
                  </span>
                  <input className="input w-20 py-1.5" type="number" min={1} max={l.med.stock} aria-label={`Quantity of ${l.med.name}`} value={l.quantity}
                         onChange={(e) => setLines(lines.map((x, k) => (k === n ? { ...x, quantity: Math.max(1, Number(e.target.value) || 1) } : x)))} />
                  <span className="w-24 text-right text-sm font-[650] tabular-nums text-[#00295c]">{fmtMoney(l.price * l.quantity)}</span>
                  <button onClick={() => setLines(lines.filter((_, k) => k !== n))} className="btn-ghost px-2 text-xs text-red-700" aria-label={`Remove ${l.med.name}`}>Remove</button>
                </li>
              ))}
            </ul>
            {needsRx && (
              <label className="block text-sm font-medium text-slate-700">
                Prescription seen <span className="font-normal text-slate-400">(needed for Rx medicines)</span>
                <input className="input mt-1" maxLength={300} placeholder="e.g. Dr. Asha, Lake Hospital, 29 Nov" value={rxNote} onChange={(e) => setRxNote(e.target.value)} />
              </label>
            )}
            <div className="grid gap-3 sm:grid-cols-4">
              <label className="block text-sm font-medium text-slate-700">Patient ID <span className="font-normal text-slate-400">(optional)</span>
                <input className="input mt-1 font-mono uppercase" maxLength={20} placeholder="P123456" value={patientId} onChange={(e) => setPatientId(e.target.value)} />
                {who && (
                  <span data-testid="patient-found" className={`mt-1 block text-xs font-normal ${who.ok ? "text-emerald-700" : "text-red-600"}`}>
                    {who.ok ? `✓ ${who.name}: details filled in` : "No patient with this ID"}
                  </span>
                )}
              </label>
              <label className="block text-sm font-medium text-slate-700">Customer name <span className="font-normal text-slate-400">(optional)</span>
                <input className="input mt-1" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <label className="block text-sm font-medium text-slate-700">Phone <span className="font-normal text-slate-400">(optional)</span>
                <input className="input mt-1" type="tel" maxLength={20} placeholder="98400 12345" value={phone} onChange={(e) => setPhone(e.target.value)} />
              </label>
              <label className="block text-sm font-medium text-slate-700 sm:col-span-2">Address <span className="font-normal text-slate-400">(optional)</span>
                <input className="input mt-1" maxLength={300} value={address} onChange={(e) => setAddress(e.target.value)} />
              </label>
              <label className="block text-sm font-medium text-slate-700">Discount (₹)
                <input className="input mt-1" type="number" min={0} step="0.01" value={discount} onChange={(e) => setDiscount(e.target.value)} />
              </label>
              <label className="block text-sm font-medium text-slate-700">Paid by
                <select className="input mt-1" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
                  {PAYMENT_METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
            </div>
            <p className="text-xs text-slate-500">With a patient ID, the bill also appears in the patient&apos;s My Payments.</p>
            {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
            <div className="flex flex-wrap items-center gap-3">
              <button onClick={sell} disabled={busy || (needsRx && rxNote.trim().length < 3)} className="btn-solid rounded-xl px-5 py-2.5">
                <Icon name="check" className="h-4 w-4" /> {busy ? "Selling…" : `Sell · ${fmtMoney(total)}`}
              </button>
              <button onClick={() => setLines([])} className="btn-ghost px-4 py-2.5">Clear</button>
            </div>
          </>
        )}
      </div>
    </Panel>
  );
}

/* ---------- The patient's pharmacy bills (on My Payments) ---------- */

/** The patient's pharmacy bills; `q` filters them (My Payments search, 2026-12-22). */
export function PatientPharmacyBills({ q = "" }: { q?: string }) {
  const [sales, setSales] = useState<PharmacySale[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<{ sales: PharmacySale[] }>("/api/pharmacy/my-bills/").then((d) => setSales(d.sales)).catch((e) => setError(errorMessage(e)));
  }, []);
  const shown = sales?.filter((s) => matchesSearch(q, billSearchParts(s))) ?? [];
  return (
    <Panel title={`Pharmacy bills${sales ? countLabel(q, shown.length, sales.length) : ""}`}>
      {error && <p role="alert" className="mb-3 text-sm text-red-600">{error}</p>}
      {sales === null ? <SkeletonRows rows={2} /> : sales.length === 0 ? (
        <EmptyState icon="pill" title="No pharmacy bills yet" text="When you give your patient ID at a pharmacy on MediConnect, the bill appears here." />
      ) : shown.length === 0 ? (
        <EmptyState icon="search" title="No pharmacy bills match" text={`Nothing matches "${q.trim()}".`} />
      ) : (
        <ul className="divide-y divide-slate-100">
          {shown.map((s) => (
            <li key={s.id} aria-label={`Pharmacy bill ${s.number}`} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-[650] text-[#00295c]">{s.hospital.name} <SlipStatus s={s} /></p>
                <p className="text-xs text-slate-500"><span className="font-mono">{s.number}</span> · {fmtDate(s.issued_on)} · {s.items.map((i) => i.description).join(", ")}</p>
              </div>
              <span className="text-sm font-bold tabular-nums text-[#00295c]">{fmtMoney(s.total)}</span>
              <Link href={`/patient/payments/pharmacy/${s.id}`} className="btn-outline px-3 py-1.5 text-xs" aria-label={`Open pharmacy bill ${s.number}`}>
                <Icon name="file" className="h-3.5 w-3.5" /> Bill
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** Sales numbers for the pharmacy dashboard. */
export function PharmacySalesCards({ today, month }: { today: { count: number; total: number }; month: { count: number; total: number } }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <StatCard icon="rupee" tone="teal" label="Sales today" value={fmtMoney(today.total)} detail={`${today.count} bill${today.count === 1 ? "" : "s"}`}
                link={{ href: "/pharmacy/customers", label: "Open customers" }} />
      <StatCard icon="chart" tone="indigo" label="Sales this month" value={fmtMoney(month.total)} detail={`${month.count} bill${month.count === 1 ? "" : "s"} (cancelled ones not counted)`} />
    </div>
  );
}
