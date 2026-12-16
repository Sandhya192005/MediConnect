"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { fmtDate, fmtDateTime, fmtRupees, type MedicalRecord } from "@/lib/types";
import { EmptyState, IconTile, Panel, SkeletonRows, StatCard } from "./DashboardShell";
import type { HospitalLink } from "./HospitalLinks";
import Icon from "./Icons";
import RecordList from "./RecordList";
import RoleGuard from "./RoleGuard";

/**
 * One connected link's details (owner request 2026-12-01, connections phases 3-4): that hospital's patients at
 * that pharmacy (purchases on prescriptions from the hospital or its doctors) or lab (tests its doctors
 * recommended), and only those.
 * - the hospital opens it from Connect Pharmacy: orders, patients, medicines, prescriptions, payment status, sales;
 * - the pharmacy opens it from Connected Hospitals: the same, plus its profit (never shown to the hospital).
 */

type Side = "hospital" | "provider";
type PharmacyOrder = {
  id: number;
  number: string;
  sold_at: string;
  payment_status: "completed" | "cancelled";
  payment_status_label: string;
  method: string;
  total: string;
  discount: string;
  // key/age/gender/phone/address (2026-12-16): the hospital opens each of its customers. key = patient ID, else phone.
  patient: { name: string; patient_id: string | null; key: string; age: number | null; gender: string; phone: string; address: string };
  medicines: { name: string; quantity: number; unit_price: string; amount: string }[];
  /** Null when it was removed from the records (the sale itself stays in the report). */
  prescription: MedicalRecord | null;
  cancel_reason: string;
  profit?: string;
  units_without_cost?: number;
  share: RowShare | null;
};
type PharmacyReport = {
  link: HospitalLink;
  kind: "pharmacy";
  totals: { orders: number; cancelled: number; patients: number; medicines_sold: number; sales_total: string; profit?: string; units_without_cost?: number };
  orders: PharmacyOrder[];
  share: LinkShare;
};

export function PharmacyLinkReportPage({ side }: { side: Side }) {
  return (
    <RoleGuard role={side === "hospital" ? "hospital" : "pharmacy"}>
      <Report side={side} />
    </RoleGuard>
  );
}

function Report({ side }: { side: Side }) {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<PharmacyReport | null>(null);
  const [error, setError] = useState("");
  const [show, setShow] = useState<"all" | "completed" | "cancelled">("all");
  const [q, setQ] = useState("");
  const back = side === "hospital" ? { href: "/admin/connect-pharmacy", label: "Connect Pharmacy" } : { href: "/pharmacy/hospitals", label: "Connected Hospitals" };

  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    const url = side === "hospital" ? `/api/hospital-admin/provider-links/${id}/report/` : `/api/provider/hospital-links/${id}/report/`;
    api<PharmacyReport>(url).then(setData).catch((e) => setError(errorMessage(e)));
  }, [id, side, reloads]);

  const orders = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (data?.orders ?? []).filter((o) => (show === "all" || o.payment_status === show)
      && (!term || o.patient.name.toLowerCase().includes(term) || (o.patient.patient_id ?? "").toLowerCase().includes(term)
        || o.medicines.some((m) => m.name.toLowerCase().includes(term))));
  }, [data, q, show]);

  const other = data ? (side === "hospital" ? data.link.provider : data.link.hospital) : null;
  const t = data?.totals;
  return (
    <div className="space-y-6">
      <Link href={back.href} className="dash-link text-sm"><Icon name="arrow" className="h-4 w-4 rotate-180" /> {back.label}</Link>
      {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
      {!data || !other || !t ? (!error && <SkeletonRows rows={6} />) : (
        <>
          <section aria-label="Connected with" className="dash-card flex flex-wrap items-center gap-4 p-5">
            <span aria-hidden="true" className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[#00295c] text-white">
              <Icon name={side === "hospital" ? "pill" : "hospital"} className="h-7 w-7" />
            </span>
            <div className="min-w-0 flex-1">
              <h1 className="text-xl font-bold text-[#00295c]">{other.name}</h1>
              <p className="text-sm text-slate-500">
                {[other.address, other.city].filter(Boolean).join(", ")}{other.phone && ` · ${other.phone}`}
                {data.link.decided_at && ` · connected ${fmtDateTime(data.link.decided_at)}`}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {side === "hospital"
                  ? "Your patients' purchases here, on prescriptions from your hospital or your doctors. Nothing else is shown."
                  : `Purchases on prescriptions from ${other.name} or its doctors. Other customers aren't included.`}
              </p>
            </div>
          </section>

          <SharePanel share={data.share} side={side} kind={data.kind} linkId={data.link.id} onChange={() => setReloads((n) => n + 1)} />

          {/* No "Medicines sold" (units) card: each bill lists its medicines and quantities (owner request 2026-12-16). */}
          <div className={`grid grid-cols-1 gap-4 sm:grid-cols-2 ${side === "provider" ? "lg:grid-cols-4" : "lg:grid-cols-3"}`}>
            <StatCard icon="file" label="Medicine orders" value={t.orders} detail={t.cancelled ? `${t.cancelled} cancelled` : "None cancelled"} />
            <StatCard icon="users" label="Patients" value={t.patients} />
            <StatCard icon="rupee" label="Total sales" value={fmtRupees(t.sales_total)} detail="Completed orders" />
            {side === "provider" && t.profit !== undefined && (
              <StatCard icon="chart" label="Profit" value={fmtRupees(t.profit)}
                        detail={t.units_without_cost ? `${t.units_without_cost} unit${t.units_without_cost === 1 ? "" : "s"} without a purchase price not counted` : "Only you see this"} />
            )}
          </div>

          {side === "hospital" && <HospitalCustomers kind="pharmacy" linkId={data.link.id} rows={custRows(data)} />}

          {/* The hospital sees each customer's orders inside the customer's page (Open), not as one long list
              here (owner request 2026-12-16). The pharmacy keeps the list: it has no customers list on this page. */}
          {side === "provider" && (
            <Panel title={`Orders (${orders.length})`}>
              <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
                <input className="input rounded-xl py-2" placeholder="Search patient, patient ID or medicine" aria-label="Search orders"
                       value={q} onChange={(e) => setQ(e.target.value)} />
                <div className="flex gap-2" role="group" aria-label="Payment status">
                  {(["all", "completed", "cancelled"] as const).map((s) => (
                    <button key={s} onClick={() => setShow(s)} aria-pressed={show === s} className={show === s ? "chip-active" : "chip"}>
                      {s === "all" ? "All" : s === "completed" ? "Completed" : "Cancelled"}
                    </button>
                  ))}
                </div>
              </div>
              {orders.length === 0 ? (
                <EmptyState icon="pill" title={data.orders.length ? "No orders match" : "No orders yet"}
                            text="Orders appear here when a patient buys medicines on a prescription from this hospital." />
              ) : (
                <ul className="space-y-3">{orders.map((o) => <OrderRow key={o.id} o={o} side={side} />)}</ul>
              )}
            </Panel>
          )}
        </>
      )}
    </div>
  );
}

function OrderRow({ o, side }: { o: PharmacyOrder; side: Side }) {
  const paid = o.payment_status === "completed";
  return (
    <li aria-label={`Order ${o.number}`} className="space-y-3 rounded-xl border border-slate-100 p-4">
      <div className="flex flex-wrap items-start gap-3">
        <IconTile icon="pill" size="sm" />
        <div className="min-w-0 flex-1">
          <p className="font-[650] text-[#00295c]">{o.patient.name} {o.patient.patient_id && <span className="font-mono text-xs text-slate-500">· {o.patient.patient_id}</span>}</p>
          <p className="text-xs text-slate-500">Bill <span className="font-mono">{o.number}</span> · {fmtDateTime(o.sold_at)}{paid && ` · ${o.method.toUpperCase()}`}</p>
        </div>
        <span data-testid="payment-status" className={`rounded-full px-2.5 py-0.5 text-[11px] font-[650] ring-1 ${paid ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : "bg-slate-100 text-slate-500 ring-slate-200"}`}>
          {o.payment_status_label}
        </span>
      </div>
      <table className="w-full text-left text-sm">
        <thead><tr className="text-xs text-slate-400"><th className="py-1 font-medium">Medicine</th><th className="py-1 text-right font-medium">Qty</th><th className="py-1 text-right font-medium">Amount</th></tr></thead>
        <tbody className="divide-y divide-slate-100">
          {o.medicines.map((m, i) => (
            <tr key={i}><td className="py-1.5 text-[#00295c]">{m.name}</td><td className="py-1.5 text-right">{m.quantity}</td><td className="py-1.5 text-right">{fmtRupees(m.amount)}</td></tr>
          ))}
        </tbody>
      </table>
      <p className="text-sm text-[#00295c]">
        Total <span className="font-[650]">{fmtRupees(o.total)}</span>
        {Number(o.discount) > 0 && <span className="text-slate-500"> (after {fmtRupees(o.discount)} off)</span>}
        {side === "provider" && o.profit !== undefined && <span className="text-slate-500"> · profit {fmtRupees(o.profit)}{o.units_without_cost ? ` (${o.units_without_cost} unit${o.units_without_cost === 1 ? "" : "s"} without cost)` : ""}</span>}
      </p>
      {!paid && o.cancel_reason && <p className="text-xs text-slate-500">Cancelled: {o.cancel_reason}</p>}
      <ShareLine share={o.share} business="Pharmacy" />
      <div className="rounded-xl bg-slate-50 p-3">
        <p className="mb-1 text-xs font-[650] uppercase tracking-wide text-slate-500">Prescription</p>
        {o.prescription ? (
          <RecordList records={[o.prescription]} viewer="hospital" empty={{ title: "" }} />
        ) : (
          <p className="text-sm text-slate-500">This prescription was removed from the records.</p>
        )}
      </div>
    </li>
  );
}


/* ---------- Labs (phase 4) ---------- */

type LabRow = {
  id: number;
  created_at: string;
  sample_id: string;
  // age, gender, phone, address: the hospital sees its own referred customers' details too (2026-12-16).
  patient: { name: string; patient_id: string | null; age: number | null; gender: string; phone: string; address: string };
  tests: { name: string; price: string }[];
  test_status: "in_progress" | "completed" | "cancelled";
  test_status_label: string;
  step_label: string;
  report_ready_at: string | null;
  cancel_reason: string;
  payment_status: "pending" | "completed" | "none";
  payment_status_label: string;
  bill: { id: number; number: string; total: string; issued_on: string } | null;
  /** A doctor's recommendation on MediConnect, or a walk-in's prescription as the lab recorded it. */
  referral: "recommendation" | "prescription";
  recommended_by: string | null;
  recommended_on: string | null;
  report: MedicalRecord | null;
  share: RowShare | null;
};
type LabReport = {
  link: HospitalLink;
  kind: "lab";
  totals: { requests: number; in_progress: number; completed: number; cancelled: number; patients: number; tests: number; revenue: string };
  orders: LabRow[];
  share: LinkShare;
};

/**
 * The lab side of a connection: the tests that hospital's doctors recommended and the patients booked here.
 * The lab also sees its Received / Pending money (from its bills); the hospital sees the total revenue only.
 */
export function LabLinkReportPage({ side }: { side: Side }) {
  return (
    <RoleGuard role={side === "hospital" ? "hospital" : "lab"}>
      <LabReportView side={side} />
    </RoleGuard>
  );
}

const TEST_PILL: Record<LabRow["test_status"], string> = {
  in_progress: "bg-amber-50 text-amber-800 ring-amber-200",
  completed: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  cancelled: "bg-slate-100 text-slate-500 ring-slate-200",
};
const PAY_PILL: Record<LabRow["payment_status"], string> = {
  pending: "bg-amber-50 text-amber-800 ring-amber-200",
  completed: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  none: "bg-slate-100 text-slate-500 ring-slate-200",
};

function LabReportView({ side }: { side: Side }) {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<LabReport | null>(null);
  const [error, setError] = useState("");
  const [show, setShow] = useState<"all" | LabRow["test_status"]>("all");
  const [q, setQ] = useState("");
  const back = side === "hospital" ? { href: "/admin/connect-labs", label: "Connect Labs" } : { href: "/lab/hospitals", label: "Connected Hospitals" };

  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    const url = side === "hospital" ? `/api/hospital-admin/provider-links/${id}/report/` : `/api/provider/hospital-links/${id}/report/`;
    api<LabReport>(url).then(setData).catch((e) => setError(errorMessage(e)));
  }, [id, side, reloads]);

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (data?.orders ?? []).filter((o) => (show === "all" || o.test_status === show)
      && (!term || o.patient.name.toLowerCase().includes(term) || (o.patient.patient_id ?? "").toLowerCase().includes(term)
        || o.tests.some((x) => x.name.toLowerCase().includes(term))));
  }, [data, q, show]);

  const other = data ? (side === "hospital" ? data.link.provider : data.link.hospital) : null;
  const t = data?.totals;
  return (
    <div className="space-y-6">
      <Link href={back.href} className="dash-link text-sm"><Icon name="arrow" className="h-4 w-4 rotate-180" /> {back.label}</Link>
      {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
      {!data || !other || !t ? (!error && <SkeletonRows rows={6} />) : (
        <>
          <section aria-label="Connected with" className="dash-card flex flex-wrap items-center gap-4 p-5">
            <span aria-hidden="true" className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[#00295c] text-white">
              <Icon name={side === "hospital" ? "flask" : "hospital"} className="h-7 w-7" />
            </span>
            <div className="min-w-0 flex-1">
              <h1 className="text-xl font-bold text-[#00295c]">{other.name}</h1>
              <p className="text-sm text-slate-500">
                {[other.address, other.city].filter(Boolean).join(", ")}{other.phone && ` · ${other.phone}`}
                {data.link.decided_at && ` · connected ${fmtDateTime(data.link.decided_at)}`}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {side === "hospital"
                  ? "Your patients' tests here: recommended by your doctors, or walk-ins with your prescription (recorded by the lab). Nothing else is shown."
                  : `Tests recommended by doctors of ${other.name}, and walk-ins you recorded with its prescription. Other patients aren't included.`}
              </p>
            </div>
          </section>

          <SharePanel share={data.share} side={side} kind={data.kind} linkId={data.link.id} onChange={() => setReloads((n) => n + 1)} />

          {/* No Received / Pending card (owner request 2026-12-16): both sides see the same four cards. */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard icon="flask" label="Test requests" value={t.requests} detail={t.cancelled ? `${t.cancelled} cancelled` : "None cancelled"} />
            <StatCard icon="clock" label="In progress" value={t.in_progress} detail={`${t.completed} completed`} />
            <StatCard icon="users" label="Patients" value={t.patients} detail={`${t.tests} test${t.tests === 1 ? "" : "s"}`} />
            <StatCard icon="rupee" label="Total revenue" value={fmtRupees(t.revenue)} detail="From the lab's bills" />
          </div>

          {side === "hospital" && <HospitalCustomers kind="lab" linkId={data.link.id} rows={custRows(data)} />}

          {/* Like the pharmacy (owner request 2026-12-16): the hospital sees each patient's tests inside their page
              (Open), not as one long list here. The lab keeps the list: it has no customers list on this page. */}
          {side === "provider" && (
            <Panel title={`Test requests (${rows.length})`}>
              <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
                <input className="input rounded-xl py-2" placeholder="Search patient, patient ID or test" aria-label="Search test requests"
                       value={q} onChange={(e) => setQ(e.target.value)} />
                <div className="flex flex-wrap gap-2" role="group" aria-label="Test status">
                  {(["all", "in_progress", "completed", "cancelled"] as const).map((s) => (
                    <button key={s} onClick={() => setShow(s)} aria-pressed={show === s} className={show === s ? "chip-active" : "chip"}>
                      {s === "all" ? "All" : s === "in_progress" ? "In Progress" : s === "completed" ? "Completed" : "Cancelled"}
                    </button>
                  ))}
                </div>
              </div>
              {rows.length === 0 ? (
                <EmptyState icon="flask" title={data.orders.length ? "No test requests match" : "No test requests yet"}
                            text="They appear here when a patient books tests recommended by this hospital's doctors." />
              ) : (
                <ul className="space-y-3">{rows.map((o) => <LabRowView key={o.id} o={o} />)}</ul>
              )}
            </Panel>
          )}
        </>
      )}
    </div>
  );
}

/* ---------- The hospital's customers at a lab or pharmacy (owner request 2026-12-16, like Patient Management) ---------- */

type Kind = "lab" | "pharmacy";
type CustPatient = { name: string; patient_id: string | null; age: number | null; gender: string; phone: string; address: string };
/** One lab order or pharmacy sale, in the shape both lists share. */
type CustRow = {
  id: number;
  key: string; // the patient ID, else (pharmacy) the phone number
  patient: CustPatient;
  what: string; // the tests or medicines
  count: number; // tests, or (pharmacy) 1 per order
  bill: { id: number; number: string; total: string; date: string; status: string; statusLabel: string } | null;
  cancelled: boolean;
  share: RowShare | null;
};

function custRows(data: LabReport | PharmacyReport): CustRow[] {
  if (data.kind === "lab") {
    return data.orders.map((o) => ({
      id: o.id, key: o.patient.patient_id ?? `order-${o.id}`, patient: o.patient, what: o.tests.map((x) => x.name).join(", "),
      count: o.tests.length, cancelled: o.test_status === "cancelled", share: o.share,
      bill: o.bill && { id: o.bill.id, number: o.bill.number, total: o.bill.total, date: o.bill.issued_on, status: o.payment_status, statusLabel: o.payment_status_label },
    }));
  }
  return data.orders.map((o) => ({
    id: o.id, key: o.patient.key, patient: o.patient, what: o.medicines.map((m) => `${m.name} × ${m.quantity}`).join(", "),
    count: 1, cancelled: o.payment_status === "cancelled", share: o.share, // one order (bill); units are on the bill
    bill: { id: o.id, number: o.number, total: o.total, date: o.sold_at, status: o.payment_status, statusLabel: o.payment_status_label },
  }));
}

type Customer = { key: string; patient: CustPatient; rows: CustRow[]; count: number; billed: number; share: number; lastBill: CustRow["bill"] };

/** Rows grouped by customer, newest first (the report's order). Phone and address: the newest ones given. */
function customersOf(rows: CustRow[]): Customer[] {
  const byKey = new Map<string, Customer>();
  for (const r of rows) {
    let c = byKey.get(r.key);
    if (!c) {
      c = { key: r.key, patient: { ...r.patient }, rows: [], count: 0, billed: 0, share: 0, lastBill: null };
      byKey.set(r.key, c);
    }
    c.rows.push(r);
    c.patient.phone ||= r.patient.phone;
    c.patient.address ||= r.patient.address;
    if (!r.cancelled) {
      c.count += r.count;
      if (r.bill) {
        c.billed += Number(r.bill.total);
        c.lastBill ??= r.bill;
      }
    }
    if (r.share?.status === "counted") c.share += Number(r.share.hospital_share);
  }
  return [...byKey.values()];
}

const KIND = {
  lab: { base: "/admin/connect-labs", person: "patients", count: "Tests", items: "Tests", noun: "lab", empty: "Patients appear here when they book tests your doctors recommended, or walk in with your prescription." },
  pharmacy: { base: "/admin/connect-pharmacy", person: "customers", count: "Orders", items: "Medicines", noun: "pharmacy", empty: "Customers appear here when they buy medicines on a prescription from your hospital or your doctors." },
} as const;
const billHref = (kind: Kind, linkId: number | string, billId: number) => `${KIND[kind].base}/${linkId}/bills/${billId}`;
const personHref = (kind: Kind, linkId: number | string, key: string) => `${KIND[kind].base}/${linkId}/${KIND[kind].person}/${encodeURIComponent(key)}`;

function HospitalCustomers({ kind, linkId, rows }: { kind: Kind; linkId: number; rows: CustRow[] }) {
  const [q, setQ] = useState("");
  const all = useMemo(() => customersOf(rows), [rows]);
  const term = q.trim().toLowerCase();
  const list = all.filter((c) => !term || c.patient.name.toLowerCase().includes(term) || (c.patient.patient_id ?? "").toLowerCase().includes(term)
    || c.patient.phone.replace(/\s/g, "").includes(term.replace(/\s/g, "")) || c.patient.address.toLowerCase().includes(term));
  return (
    <Panel title={`Customers from your hospital (${all.length})`}>
      <input className="input mb-4 rounded-xl py-2" placeholder="Search by name, patient ID, phone or address" aria-label="Search customers"
             value={q} onChange={(e) => setQ(e.target.value)} />
      {list.length === 0 ? (
        <EmptyState icon="users" title={all.length ? "No customers match" : "No customers yet"} text={KIND[kind].empty} />
      ) : (
        <ul className="divide-y divide-slate-100">
          {list.map((c) => (
            <li key={c.key} aria-label={c.patient.name} className="flex flex-col gap-3 py-3 lg:flex-row lg:items-center">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <IconTile icon="user" tone="teal" size="sm" />
                <div className="min-w-0">
                  <p className="truncate text-sm font-[650] text-[#00295c]">
                    {c.patient.name} <span className="ml-1 font-mono text-xs font-normal text-slate-500">{c.patient.patient_id ?? "No patient ID"}</span>
                  </p>
                  <p className="truncate text-xs text-slate-500">{[c.patient.phone || "No phone", c.patient.address].filter(Boolean).join(" · ")}</p>
                </div>
              </div>
              <dl className="grid grid-cols-3 gap-4 text-sm lg:w-[26rem]">
                <div><dt className="text-xs text-slate-500">{KIND[kind].count}</dt><dd className="font-[650] text-[#00295c]">{c.count}</dd></div>
                <div><dt className="text-xs text-slate-500">Bills</dt><dd className="font-[650] text-[#00295c]">{money(String(c.billed))}</dd></div>
                <div><dt className="text-xs text-slate-500">Your share</dt><dd className="font-[650] text-[#00295c]">{money(String(c.share))}</dd></div>
              </dl>
              <div className="flex gap-2">
                {c.lastBill && (
                  <Link href={billHref(kind, linkId, c.lastBill.id)} aria-label={`Open bill ${c.lastBill.number} of ${c.patient.name}`} className="btn-outline rounded-xl px-3 py-1.5 text-xs">
                    Open bill
                  </Link>
                )}
                <Link href={personHref(kind, linkId, c.key)} aria-label={`Open ${c.patient.name}`} className="btn-solid rounded-xl px-3 py-1.5 text-xs">Open</Link>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** One customer from the hospital at a lab or pharmacy: details, bills (Open bill) with the hospital's share, and what they had done or bought. */
export function LinkCustomerPage({ kind }: { kind: Kind }) {
  const params = useParams<{ id: string; key: string }>();
  const id = params.id;
  const key = decodeURIComponent(params.key);
  const [data, setData] = useState<LabReport | PharmacyReport | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<LabReport | PharmacyReport>(`/api/hospital-admin/provider-links/${id}/report/`).then(setData).catch((e) => setError(errorMessage(e)));
  }, [id]);
  const c = useMemo(() => (data ? customersOf(custRows(data)).find((x) => x.key.toUpperCase() === key.toUpperCase()) ?? null : null), [data, key]);
  const bills = c ? c.rows.filter((r) => r.bill) : [];
  const p = c?.patient;
  const ids = new Set(c?.rows.map((r) => r.id));

  return (
    <RoleGuard role="hospital">
      <div className="space-y-6">
        <Link href={`${KIND[kind].base}/${id}`} className="dash-link text-sm"><Icon name="arrow" className="h-4 w-4 rotate-180" /> {data?.link.provider.name ?? (kind === "lab" ? "Lab" : "Pharmacy")}</Link>
        {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
        {!data ? (!error && <SkeletonRows rows={5} />) : !c || !p ? (
          <EmptyState icon="users" title="Not one of your customers here" text={`Only customers who came to this ${KIND[kind].noun} with your hospital's prescription are shown.`} />
        ) : (
          <>
            <section aria-label="Customer" className="dash-card flex flex-wrap items-center gap-4 p-5">
              <IconTile icon="user" tone="teal" />
              <div className="min-w-0 flex-1">
                <h1 className="text-xl font-bold text-[#00295c]">{p.name}</h1>
                <p className="text-sm text-slate-500">
                  {p.patient_id ? <>Patient ID <span className="font-mono">{p.patient_id}</span></> : "No patient ID"}
                  {p.age !== null && ` · ${p.age} years`}{p.gender && ` · ${p.gender}`}
                </p>
                <p className="text-sm text-slate-500">{[p.phone || "No phone", p.address].filter(Boolean).join(" · ")}</p>
                <p className="mt-1 text-xs text-slate-500">At {data.link.provider.name}. The {KIND[kind].noun}&apos;s profit stays its own: you see your share only.</p>
              </div>
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div><p className="text-xs text-slate-500">Bills</p><p className="font-[650] text-[#00295c]">{money(String(c.billed))}</p></div>
                <div><p className="text-xs text-slate-500">Your share</p><p data-testid="customer-share" className="font-[650] text-[#00295c]">{money(String(c.share))}</p></div>
              </div>
            </section>

            <Panel title={`Bills (${bills.length})`}>
              {bills.length === 0 ? (
                <EmptyState icon="rupee" title="No bills yet" text={`The ${KIND[kind].noun} makes a bill for each visit.`} />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="text-xs text-slate-500">
                      <tr><th className="py-2 pr-4 font-medium">Bill</th><th className="py-2 pr-4 font-medium">Date</th><th className="py-2 pr-4 font-medium">{KIND[kind].items}</th>
                        <th className="py-2 pr-4 font-medium">Amount</th><th className="py-2 pr-4 font-medium">Payment</th><th className="py-2 pr-4 font-medium">Your share</th><th /></tr>
                    </thead>
                    <tbody>
                      {bills.map((r) => (
                        <tr key={r.id} aria-label={`Bill ${r.bill!.number}`} className="border-t border-slate-100">
                          <td className="py-2.5 pr-4 font-mono text-xs">{r.bill!.number}</td>
                          <td className="py-2.5 pr-4">{fmtDate(r.bill!.date)}</td>
                          <td className="py-2.5 pr-4">{r.what}</td>
                          <td className="py-2.5 pr-4 font-[650] text-[#00295c]">{fmtRupees(r.bill!.total)}</td>
                          <td className="py-2.5 pr-4">
                            <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-[650] ring-1 ${BILL_PILL[r.bill!.status] ?? BILL_PILL.none}`}>{r.bill!.statusLabel}</span>
                          </td>
                          <td className="py-2.5 pr-4">
                            {r.share ? <>{money(r.share.hospital_share)}{r.share.status !== "counted" && <span className="text-xs text-slate-400"> · {r.share.status_label.toLowerCase()}</span>}</> : "—"}
                          </td>
                          <td className="py-2.5 text-right">
                            <Link href={billHref(kind, data.link.id, r.bill!.id)} className="btn-outline rounded-xl px-3 py-1.5 text-xs">Open bill</Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>

            {data.kind === "lab" ? (
              <Panel title={`Tests and reports (${c.rows.length})`}>
                <ul className="space-y-3">{data.orders.filter((o) => ids.has(o.id)).map((o) => <LabRowView key={o.id} o={o} />)}</ul>
              </Panel>
            ) : (
              <Panel title={`Medicines and prescriptions (${c.rows.length})`}>
                <ul className="space-y-3">{data.orders.filter((o) => ids.has(o.id)).map((o) => <OrderRow key={o.id} o={o} side="hospital" />)}</ul>
              </Panel>
            )}
          </>
        )}
      </div>
    </RoleGuard>
  );
}

const BILL_PILL: Record<string, string> = {
  completed: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  pending: "bg-amber-50 text-amber-700 ring-amber-200",
  cancelled: "bg-slate-100 text-slate-500 ring-slate-200",
  none: "bg-slate-100 text-slate-500 ring-slate-200",
};

function LabRowView({ o }: { o: LabRow }) {
  return (
    <li aria-label={`Test request ${o.id}`} className="space-y-3 rounded-xl border border-slate-100 p-4">
      <div className="flex flex-wrap items-start gap-3">
        <IconTile icon="flask" size="sm" />
        <div className="min-w-0 flex-1">
          <p className="font-[650] text-[#00295c]">{o.patient.name} {o.patient.patient_id && <span className="font-mono text-xs text-slate-500">· {o.patient.patient_id}</span>}</p>
          <p className="text-xs text-slate-500">
            {fmtDateTime(o.created_at)}{o.sample_id && <> · Sample <span className="font-mono">{o.sample_id}</span></>}
            {o.recommended_by && ` · recommended by ${o.recommended_by}`}
            {o.referral === "prescription" && " · walk-in with this hospital's prescription (recorded by the lab)"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <span data-testid="test-status" title={o.step_label} className={`rounded-full px-2.5 py-0.5 text-[11px] font-[650] ring-1 ${TEST_PILL[o.test_status]}`}>{o.test_status_label}</span>
          <span data-testid="payment-status" className={`rounded-full px-2.5 py-0.5 text-[11px] font-[650] ring-1 ${PAY_PILL[o.payment_status]}`}>
            {o.payment_status === "none" ? o.payment_status_label : `Payment ${o.payment_status_label.toLowerCase()}`}
          </span>
        </div>
      </div>
      <p className="text-sm text-[#00295c]">
        {o.tests.map((x) => `${x.name} (${fmtRupees(x.price)})`).join(", ")}
        {o.test_status === "in_progress" && <span className="text-slate-500"> · now: {o.step_label}</span>}
        {o.bill && <span className="text-slate-500"> · bill <span className="font-mono">{o.bill.number}</span> {fmtRupees(o.bill.total)}</span>}
      </p>
      {o.test_status === "cancelled" && o.cancel_reason && <p className="text-xs text-slate-500">Cancelled: {o.cancel_reason}</p>}
      <ShareLine share={o.share} business="Lab" />
      {o.report && (
        <div className="rounded-xl bg-slate-50 p-3">
          <p className="mb-1 text-xs font-[650] uppercase tracking-wide text-slate-500">Lab report</p>
          <RecordList records={[o.report]} viewer="hospital" empty={{ title: "" }} />
        </div>
      )}
    </li>
  );
}

/* ---------- Profit share (phase D) ---------- */

type RowShare = {
  percent: string;
  hospital_share: string;
  business_share: string;
  status: "counted" | "waiting" | "not_counted";
  status_label: string;
  computed_at: string;
  /** The pharmacy's profit or the lab's paid amount: the business's own view only. */
  base_amount?: string;
};
type LinkShare = {
  active: { id: number; hospital_percent: string; business_percent: string; since: string } | null;
  pending: { id: number; hospital_percent: string; proposed_by: "hospital" | "provider"; incoming: boolean; note: string; created_at: string } | null;
  totals: { hospital_total: string; business_total: string; hospital_waiting: string; bills_counted: number };
};

const money = (v: string) => `₹${Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** One bill's share, worked out in the background whenever the bill changes. */
function ShareLine({ share, business }: { share: RowShare | null; business: string }) {
  if (!share) return null;
  return (
    <p data-testid="row-share" className="text-xs text-slate-600">
      Share ({share.percent}% to the hospital): hospital {money(share.hospital_share)} · {business.toLowerCase()} {money(share.business_share)}
      {share.status !== "counted" && <span className="text-slate-400"> · {share.status_label.toLowerCase()}</span>}
    </p>
  );
}

/**
 * The agreed share: one side proposes the hospital's percentage, the other accepts or declines. The totals are
 * worked out automatically from every bill (the pharmacy's profit, or the lab's paid bills). Each side sees the
 * share amounts only; the pharmacy's full profit stays its own.
 */
function SharePanel({ share, side, kind, linkId, onChange }: { share: LinkShare; side: Side; kind: "pharmacy" | "lab"; linkId: number; onChange: () => void }) {
  const base = side === "hospital" ? `/api/hospital-admin/provider-links/${linkId}/share/` : `/api/provider/hospital-links/${linkId}/share/`;
  const business = kind === "pharmacy" ? "pharmacy" : "lab";
  const [percent, setPercent] = useState("");
  const [note, setNote] = useState("");
  const [declining, setDeclining] = useState(false);
  // The % box stays closed until someone clicks Propose (owner request 2026-12-16).
  const [proposing, setProposing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function post(path: string, body: object) {
    setBusy(true);
    setError("");
    try {
      await api(`${base}${path}`, { method: "POST", body: JSON.stringify(body) });
      setPercent("");
      setNote("");
      setDeclining(false);
      setProposing(false);
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const t = share.totals;
  const p = share.pending;
  return (
    <Panel title="Profit share">
      <div className="space-y-3 text-sm">
        <p data-testid="share-agreed" className="text-[#00295c]">
          {share.active
            ? <>Agreed: hospital <b>{share.active.hospital_percent}%</b> · {business} <b>{share.active.business_percent}%</b>, since {fmtDateTime(share.active.since)}</>
            : "No share agreed yet."}
        </p>
        <p className="text-xs text-slate-500">
          {kind === "pharmacy"
            ? "Taken from the pharmacy's profit on each sale (price minus what it paid for the stock, less discounts). "
            : "Taken from each lab bill once it is paid. "}
          Worked out automatically whenever a bill is made or changes. Each side sees the share amounts only.
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Hospital&apos;s share</p><p data-testid="share-hospital-total" className="text-lg font-bold text-[#00295c]">{money(t.hospital_total)}</p></div>
          <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">{kind === "pharmacy" ? "Pharmacy" : "Lab"}&apos;s share</p><p data-testid="share-business-total" className="text-lg font-bold text-[#00295c]">{money(t.business_total)}</p></div>
          <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Bills counted</p><p className="text-lg font-bold text-[#00295c]">{t.bills_counted}</p>
            {Number(t.hospital_waiting) > 0 && <p className="text-xs text-slate-500">{money(t.hospital_waiting)} for the hospital waiting for payment</p>}</div>
        </div>

        {p ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
            <p className="text-[#00295c]">
              {p.incoming ? (side === "hospital" ? `The ${business} proposes` : "The hospital proposes") : "You proposed"}: hospital <b>{p.hospital_percent}%</b>
              {p.note && <span className="text-slate-600"> · &ldquo;{p.note}&rdquo;</span>}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {p.incoming ? (
                declining ? (
                  <>
                    <input className="input flex-1" maxLength={300} aria-label="Reason for declining the share" placeholder="Reason (they will see it)"
                           value={note} onChange={(e) => setNote(e.target.value)} />
                    <button onClick={() => post("decline/", { agreement: p.id, note })} disabled={busy || !note.trim()} className="btn-outline px-3 py-1.5 text-xs">Decline</button>
                    <button onClick={() => setDeclining(false)} className="btn-ghost px-3 py-1.5 text-xs">Cancel</button>
                  </>
                ) : (
                  <>
                    <button onClick={() => post("accept/", { agreement: p.id })} disabled={busy} className="btn-solid px-3 py-1.5 text-xs">Accept {p.hospital_percent}%</button>
                    <button onClick={() => setDeclining(true)} className="btn-outline px-3 py-1.5 text-xs">Decline</button>
                  </>
                )
              ) : (
                <button onClick={() => post("withdraw/", { agreement: p.id })} disabled={busy} className="btn-outline px-3 py-1.5 text-xs">Withdraw</button>
              )}
            </div>
          </div>
        ) : !proposing ? (
          <button type="button" onClick={() => setProposing(true)} className="btn-outline px-4 py-2 text-sm">
            {share.active ? "Propose a new share" : "Propose a share"}
          </button>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); post("", { hospital_percent: percent, note }); }} aria-label="Propose a share" className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <label className="text-xs font-medium text-slate-700">Hospital&apos;s share (%)
              <input className="input mt-1 w-28" inputMode="decimal" value={percent} onChange={(e) => setPercent(e.target.value)} placeholder="e.g. 10" autoFocus />
            </label>
            <label className="flex-1 text-xs font-medium text-slate-700">Note (optional)
              <input className="input mt-1" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            <button disabled={busy || !percent.trim()} className="btn-solid px-4 py-2 text-sm">Send proposal</button>
            <button type="button" onClick={() => { setProposing(false); setPercent(""); setNote(""); }} className="btn-ghost px-4 py-2 text-sm">Cancel</button>
          </form>
        )}
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      </div>
    </Panel>
  );
}
