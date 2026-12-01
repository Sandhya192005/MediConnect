"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { fmtDateTime, fmtRupees, type MedicalRecord } from "@/lib/types";
import { EmptyState, IconTile, Panel, SkeletonRows, StatCard } from "./DashboardShell";
import type { HospitalLink } from "./HospitalLinks";
import Icon from "./Icons";
import RecordList from "./RecordList";
import RoleGuard from "./RoleGuard";

/**
 * One connected link's details (owner request 2026-12-01, connections phase 3): that hospital's patients at
 * that pharmacy, and only those (purchases on prescriptions from the hospital or its doctors).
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
  patient: { name: string; patient_id: string | null };
  medicines: { name: string; quantity: number; unit_price: string; amount: string }[];
  prescription: MedicalRecord;
  cancel_reason: string;
  profit?: string;
  units_without_cost?: number;
};
type PharmacyReport = {
  link: HospitalLink;
  kind: "pharmacy";
  totals: { orders: number; cancelled: number; patients: number; medicines_sold: number; sales_total: string; profit?: string; units_without_cost?: number };
  orders: PharmacyOrder[];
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

  useEffect(() => {
    const url = side === "hospital" ? `/api/hospital-admin/provider-links/${id}/report/` : `/api/provider/hospital-links/${id}/report/`;
    api<PharmacyReport>(url).then(setData).catch((e) => setError(errorMessage(e)));
  }, [id, side]);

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

          <div className={`grid grid-cols-1 gap-4 sm:grid-cols-2 ${side === "provider" ? "lg:grid-cols-5" : "lg:grid-cols-4"}`}>
            <StatCard icon="file" label="Medicine orders" value={t.orders} detail={t.cancelled ? `${t.cancelled} cancelled` : "None cancelled"} />
            <StatCard icon="users" label="Patients" value={t.patients} />
            <StatCard icon="pill" label="Medicines sold" value={t.medicines_sold} detail="Units" />
            <StatCard icon="rupee" label="Total sales" value={fmtRupees(t.sales_total)} detail="Completed orders" />
            {side === "provider" && t.profit !== undefined && (
              <StatCard icon="chart" label="Profit" value={fmtRupees(t.profit)}
                        detail={t.units_without_cost ? `${t.units_without_cost} unit${t.units_without_cost === 1 ? "" : "s"} without a purchase price not counted` : "Only you see this"} />
            )}
          </div>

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
      <div className="rounded-xl bg-slate-50 p-3">
        <p className="mb-1 text-xs font-[650] uppercase tracking-wide text-slate-500">Prescription</p>
        <RecordList records={[o.prescription]} viewer="hospital" empty={{ title: "" }} />
      </div>
    </li>
  );
}
