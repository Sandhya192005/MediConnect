"use client";

import Link from "next/link";
import { Fragment, useCallback, useEffect, useState } from "react";
import { billSearchParts, countLabel, matchesSearch } from "@/lib/search";
import { api, errorMessage } from "@/lib/api";
import { fmtDate, fmtMoney, fmtRupees, PAYMENT_METHODS, type PaymentMethod, type PaymentSlip } from "@/lib/types";
import { BarChart } from "./Charts";
import { EmptyState, Panel, SkeletonRows, StatCard } from "./DashboardShell";
import Icon from "./Icons";
import PageHeader from "./PageHeader";
import { SlipStatus } from "./PaymentSlipView";
import RoleGuard from "./RoleGuard";

/**
 * Lab bills and the lab dashboard (owner request 2026-11-30, lab & pharmacy Step 5).
 * Bills follow the hospital payment-slip rules and come back in the same shape, so the slip view prints them.
 */

export type LabBill = PaymentSlip & {
  order: number;
  // Where the customer came from (2026-12-14): tests a hospital's doctor recommended, or a walk-in whose
  // prescription names a connected hospital, are "hospital"; everyone else is the lab's own customer.
  source: "hospital" | "own";
  source_hospital: string | null;
  source_doctor: string;
  order_kind: string;
  address: string;
  tests: string[];
  report: { id: number; title: string } | null;
};
type Counts = { all: number; hospital: number; own: number };
type BillList = { totals: { pending: number; completed: number }; counts: Counts; bills: LabBill[] };


/* ---------- The lab's Bills page ---------- */

type Status = "pending" | "completed" | "cancelled" | "";
type Source = "" | "hospital" | "own";
const SOURCES: { value: Source; label: string; key: keyof Counts }[] = [
  { value: "", label: "All Customers", key: "all" },
  { value: "hospital", label: "Customers from Hospital", key: "hospital" },
  { value: "own", label: "My Own Customers", key: "own" },
];

export function LabBillsPage() {
  const [source, setSource] = useState<Source>("");
  const [status, setStatus] = useState<Status>("");
  const [q, setQ] = useState("");
  const [data, setData] = useState<BillList | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<number | null>(null);

  const load = useCallback(() => {
    const p = new URLSearchParams({ ...(source && { source }), ...(status && { status }), ...(q.trim() && { q: q.trim() }) });
    api<BillList>(`/api/lab/bills/?${p}`).then(setData).catch((e) => setError(errorMessage(e)));
  }, [source, status, q]);
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <RoleGuard role="lab">
      <PageHeader icon="rupee" title="Bills"
                  subtitle="Every bill: walk-in reports are billed when you upload them on Patient Reports; online orders get a bill from Test Orders (Make bill). The patient sees it in My Payments." />
      <div className="mt-6 space-y-6">
        {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
        <div role="tablist" aria-label="Customers" className="flex flex-wrap gap-2">
          {SOURCES.map((s) => (
            <button key={s.key} role="tab" aria-selected={source === s.value} onClick={() => { setSource(s.value); setOpen(null); }}
                    className={`rounded-full px-4 py-2 text-sm ${source === s.value ? "bg-teal-600 font-[650] text-white" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"}`}>
              {s.label}{data ? ` (${data.counts[s.key]})` : ""}
            </button>
          ))}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <StatCard icon="clock" tone="orange" label="Waiting to be paid" value={data ? fmtMoney(data.totals.pending) : "…"} detail="Pending bills in this list" />
          <StatCard icon="check" tone="teal" label="Paid" value={data ? fmtMoney(data.totals.completed) : "…"} detail="Paid bills in this list" />
        </div>
        <Panel title={`${SOURCES.find((s) => s.value === source)!.label}${data ? ` (${data.bills.length})` : ""}`}>
          <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
            <select className="input rounded-xl py-2 sm:w-44" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value as Status)}>
              <option value="">Any status</option>
              <option value="pending">Pending</option>
              <option value="completed">Paid</option>
              <option value="cancelled">Cancelled</option>
            </select>
            <input className="input flex-1 rounded-xl py-2" placeholder="Search by bill number, patient name or patient ID" aria-label="Search bills"
                   value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          {data === null ? <SkeletonRows rows={3} /> : data.bills.length === 0 ? (
            <EmptyState icon="rupee" title={q ? "No bills match" : "No bills here"}
                        text="Upload a walk-in patient's report on Patient Reports, or press Make bill on an online order." />
          ) : (
            <BillsTable bills={data.bills} source={source} open={open} onToggle={(id) => setOpen(open === id ? null : id)} onChange={load} />
          )}
        </Panel>
      </div>
    </RoleGuard>
  );
}

export function BillsTable({ bills, source, forPatient = false, open, onToggle, onChange }: {
  bills: LabBill[]; source: Source; forPatient?: boolean; open: number | null; onToggle: (id: number) => void; onChange: () => void;
}) {
  const th = "whitespace-nowrap px-3 py-2 text-left text-xs font-[650] uppercase tracking-wide text-slate-500";
  const td = "px-3 py-3 align-top text-sm text-slate-700";
  const all =
    source === "hospital" ? ["Bill no.", "Patient", "Phone", "Hospital", "Doctor", "Tests", "Report", "Amount", "Status"]
    : source === "own" ? ["Bill no.", "Patient", "Phone", "Visit", "Address", "Tests", "Report", "Amount", "Status"]
    : ["Bill no.", "Patient", "Phone", "Customer type", "Tests", "Report", "Amount", "Status"];
  // On a patient's own page the patient and phone columns would repeat the same person on every row.
  const cols = forPatient ? all.filter((c) => c !== "Patient" && c !== "Phone") : all;
  return (
    <div className="-mx-5 overflow-x-auto px-5">
      <table className="w-full min-w-[820px] border-collapse">
        <thead>
          <tr className="border-b border-slate-200">{cols.map((c) => <th key={c} className={th}>{c}</th>)}</tr>
        </thead>
        <tbody>
          {bills.map((b) => (
            <Fragment key={b.id}>
              <tr aria-label={`Bill ${b.number}`} className="border-b border-slate-100">
                <td className={td}>
                  <span className="block whitespace-nowrap font-mono text-xs text-[#00295c]">{b.number}</span>
                  <span className="block whitespace-nowrap text-xs text-slate-500">{fmtDate(b.issued_on)}</span>
                </td>
                {!forPatient && (
                  <td className={td}>
                    <span className="block font-[650] text-[#00295c]">{b.patient.name}</span>
                    {b.patient.patient_id && <span className="block font-mono text-xs text-slate-500">{b.patient.patient_id}</span>}
                  </td>
                )}
                {!forPatient && <td className={`${td} whitespace-nowrap`}>{b.patient.phone || "—"}</td>}
                {source === "hospital" && <td className={td}>{b.source_hospital}</td>}
                {source === "hospital" && <td className={td}>{b.source_doctor || "—"}</td>}
                {source === "own" && <td className={`${td} whitespace-nowrap`}>{b.order_kind}</td>}
                {source === "own" && <td className={td}>{b.address || "—"}</td>}
                {source === "" && (
                  <td className={td}>
                    {b.source === "hospital"
                      ? <span className="inline-block rounded-xl bg-indigo-50 px-2 py-0.5 text-xs font-[650] text-indigo-700">From {b.source_hospital}</span>
                      : <span className="inline-block whitespace-nowrap rounded-full bg-slate-100 px-2 py-0.5 text-xs font-[650] text-slate-600">Own customer</span>}
                    <span className="mt-1 block text-xs text-slate-500">{b.order_kind}</span>
                  </td>
                )}
                <td className={td}>{b.tests.join(", ")}</td>
                <td className={td}>
                  {b.report ? <span className="text-xs text-slate-600">{b.report.title}</span> : <span className="text-xs text-slate-400">Not ready yet</span>}
                </td>
                <td className={td}>
                  <span className="block whitespace-nowrap font-bold tabular-nums text-[#00295c]">{fmtMoney(b.total)}</span>
                  {b.status === "completed" && <span className="block whitespace-nowrap text-xs text-slate-500">{b.method_label}</span>}
                </td>
                <td className={td}>
                  <SlipStatus s={b} />
                  <div className="mt-2 flex gap-1.5">
                    <button onClick={() => onToggle(b.id)} aria-expanded={open === b.id} className="btn-outline whitespace-nowrap px-2.5 py-1 text-xs">
                      {open === b.id ? "Close" : b.status === "pending" ? "Edit / mark paid" : "Manage"}
                    </button>
                    <Link href={`/lab/bills/${b.id}`} className="btn-outline px-2.5 py-1 text-xs" aria-label={`Print bill ${b.number}`}>
                      <Icon name="file" className="h-3.5 w-3.5" /> Print
                    </Link>
                  </div>
                </td>
              </tr>
              {open === b.id && (
                <tr>
                  <td colSpan={cols.length} className="pb-3">
                    <BillEditor bill={b} onChange={onChange} />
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

function BillEditor({ bill, onChange }: { bill: LabBill; onChange: () => void }) {
  const [items, setItems] = useState(bill.items.map((i) => ({ description: i.description, quantity: i.quantity, unit_price: String(i.unit_price) })));
  const [discount, setDiscount] = useState(String(bill.discount));
  const [notes, setNotes] = useState(bill.notes);
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = bill.status === "pending";
  const subtotal = items.reduce((s, i) => s + (Number(i.unit_price) || 0) * (Number(i.quantity) || 0), 0);

  async function run(path: string, method_: "POST" | "PATCH", body: object) {
    setBusy(true);
    setError("");
    try {
      await api(`/api/lab/bills/${bill.id}/${path}`, { method: method_, body: JSON.stringify(body) });
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 space-y-3 rounded-xl bg-slate-50 p-4">
      {pending ? (
        <>
          {items.map((it, n) => (
            <div key={n} className="grid grid-cols-[1fr_4rem_6rem_auto] gap-2">
              <input className="input py-2" aria-label={`Line ${n + 1}`} maxLength={150} value={it.description}
                     onChange={(e) => setItems(items.map((x, k) => (k === n ? { ...x, description: e.target.value } : x)))} />
              <input className="input py-2" aria-label={`Line ${n + 1} quantity`} type="number" min={1} max={999} value={it.quantity}
                     onChange={(e) => setItems(items.map((x, k) => (k === n ? { ...x, quantity: Number(e.target.value) } : x)))} />
              <input className="input py-2" aria-label={`Line ${n + 1} price`} type="number" min={0} step="0.01" value={it.unit_price}
                     onChange={(e) => setItems(items.map((x, k) => (k === n ? { ...x, unit_price: e.target.value } : x)))} />
              <button type="button" onClick={() => setItems(items.filter((_, k) => k !== n))} disabled={items.length === 1}
                      className="btn-ghost px-2 text-xs text-red-700" aria-label={`Remove line ${n + 1}`}>Remove</button>
            </div>
          ))}
          <button type="button" onClick={() => setItems([...items, { description: "Home Collection", quantity: 1, unit_price: "0" }])}
                  className="btn-outline px-3 py-1.5 text-xs">+ Add a line</button>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block text-sm font-medium text-slate-700">
              Discount (₹)
              <input className="input mt-1 py-2" type="number" min={0} step="0.01" value={discount} onChange={(e) => setDiscount(e.target.value)} />
            </label>
            <label className="block text-sm font-medium text-slate-700">
              Note <span className="font-normal text-slate-400">(optional, on the bill)</span>
              <input className="input mt-1 py-2" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </label>
          </div>
          <p className="text-sm text-slate-600">Total: <span className="font-[650] text-[#00295c]">{fmtMoney(Math.max(0, subtotal - (Number(discount) || 0)))}</span></p>
          <div className="flex flex-wrap items-end gap-2">
            <button disabled={busy} onClick={() => run("", "PATCH", { items, discount: discount || 0, notes })} className="btn-outline px-4 py-2 text-sm">Save changes</button>
            <label className="block text-sm font-medium text-slate-700">
              Paid by
              <select className="input mt-1 py-2" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
                {PAYMENT_METHODS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
              </select>
            </label>
            <button disabled={busy} onClick={() => run("complete/", "POST", { method })} className="btn-solid px-4 py-2 text-sm">
              <Icon name="check" className="h-4 w-4" /> Mark as paid
            </button>
            <button disabled={busy} onClick={() => window.confirm(`Cancel bill ${bill.number}?`) && run("cancel/", "POST", { reason })}
                    className="btn border border-red-200 bg-white px-4 py-2 text-sm text-red-700 hover:bg-red-50">Cancel bill</button>
          </div>
        </>
      ) : bill.status === "completed" ? (
        <div className="flex flex-col gap-2 sm:flex-row">
          <input className="input flex-1 py-2" maxLength={300} aria-label="Reason for setting it back to pending"
                 placeholder="Why it's no longer paid (shown on the bill)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <button disabled={busy || !reason.trim()} onClick={() => run("reopen/", "POST", { reason })} className="btn-outline px-4 py-2 text-sm">
            Set back to pending
          </button>
        </div>
      ) : (
        <p className="text-sm text-slate-600">Cancelled{bill.cancel_reason && `: ${bill.cancel_reason}`}. Make a new bill from the order if needed.</p>
      )}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </div>
  );
}

/* ---------- Dashboard blocks ---------- */

type LabDashboard = {
  today: { orders: number; samples: number; reports: number; home_visits: number };
  open: { ordered: number; sample_collected: number; processing: number };
  avg_report_hours: number | null;
  reports_counted: number;
  money: { paid_this_month: number; pending: number; unbilled_orders: number };
  /** Test requests by where the customer came from (2026-12-16); cancelled ones aren't counted. */
  requests: Record<"all" | "hospital" | "own", { total: number; in_progress: number; completed: number }>;
  /** Revenue split and each connected hospital's share (2026-12-16). Money comes as strings or numbers. */
  money_split: Record<"hospital" | "own", { paid_this_month: string | number; pending: string | number }>;
  hospitals: { link: number; hospital: string; percent: string | null; revenue: string;
               hospital_share: string; your_share: string; hospital_share_waiting: string }[];
  daily_reports: { labels: string[]; values: number[] };
  top_tests: { name: string; count: number }[];
};

/** The lab's working numbers, all from its own rows (never invented). */
export function LabDashboardBlocks() {
  const [d, setD] = useState<LabDashboard | null>(null);
  useEffect(() => {
    api<LabDashboard>("/api/lab/dashboard/").then(setD).catch(() => setD(null));
  }, []);
  if (!d) return <SkeletonRows rows={3} />;
  const open = d.open.ordered + d.open.sample_collected + d.open.processing;
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard icon="flask" tone="orange" label="Orders to do" value={open}
                  detail={`${d.open.ordered} waiting for a sample · ${d.open.sample_collected + d.open.processing} in the lab`}
                  link={{ href: "/lab/orders", label: "Open test orders" }} />
        <StatCard icon="activity" tone="blue" label="Today" value={`${d.today.samples} samples`}
                  detail={`${d.today.reports} reports ready · ${d.today.orders} new orders`} />
        <StatCard icon="pin" tone="teal" label="Home visits today" value={d.today.home_visits} link={{ href: "/lab/home", label: "See home visits" }} />
        <StatCard icon="clock" tone="indigo" label="Average time to report"
                  value={d.avg_report_hours === null ? "—" : d.avg_report_hours < 1 ? "Under 1 h" : d.avg_report_hours < 48 ? `${d.avg_report_hours} h` : `${(d.avg_report_hours / 24).toFixed(1)} days`}
                  detail={d.reports_counted ? `From sample to report, last 30 days (${d.reports_counted} reports)` : "No reports in the last 30 days"} />
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        {([
          ["all", "All test requests", "flask", "blue"],
          ["hospital", "From hospitals", "hospital", "indigo"],
          ["own", "Your own customers", "user", "teal"],
        ] as const).map(([key, label, icon, tone]) => (
          <StatCard key={key} icon={icon} tone={tone} label={label} value={d.requests[key].total}
                    detail={`${d.requests[key].in_progress} in progress · ${d.requests[key].completed} completed`}
                    link={{ href: key === "all" ? "/lab/patients" : `/lab/patients?source=${key}`, label: "Open patients" }} />
        ))}
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard icon="rupee" tone="teal" label="Paid this month" value={fmtMoney(d.money.paid_this_month)}
                  detail={`From hospitals ${fmtMoney(d.money_split.hospital.paid_this_month)} · your own ${fmtMoney(d.money_split.own.paid_this_month)}`}
                  link={{ href: "/lab/patients", label: "Open patients" }} />
        <StatCard icon="rupee" tone="orange" label="Waiting to be paid" value={fmtMoney(d.money.pending)}
                  detail={`From hospitals ${fmtMoney(d.money_split.hospital.pending)} · your own ${fmtMoney(d.money_split.own.pending)}`} />
        <StatCard icon="file" tone="rose" label="Reports not billed yet" value={d.money.unbilled_orders} detail="Finished orders without a bill" />
      </div>
      <Panel title={`Hospital shares (${d.hospitals.length})`}>
        {d.hospitals.length === 0 ? (
          <EmptyState icon="hospital" title="No connected hospitals" text="Connect with a hospital on Connected Hospitals; its patients' bills and the agreed share show here." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-slate-500">
                <tr>
                  <th className="py-2 pr-4 font-medium">Hospital</th><th className="py-2 pr-4 font-medium">Share</th>
                  <th className="py-2 pr-4 font-medium">Revenue</th>
                  <th className="py-2 pr-4 font-medium">Hospital&apos;s share</th><th className="py-2 pr-4 font-medium">Your share</th><th />
                </tr>
              </thead>
              <tbody>
                {d.hospitals.map((h) => (
                  <tr key={h.link} aria-label={h.hospital} className="border-t border-slate-100">
                    <td className="py-2.5 pr-4 font-[650] text-[#00295c]">{h.hospital}</td>
                    <td className="py-2.5 pr-4">{h.percent === null ? <span className="text-slate-400">Not agreed yet</span> : `${Number(h.percent)}% to the hospital`}</td>
                    <td className="py-2.5 pr-4">{fmtMoney(h.revenue)}</td>
                    <td className="py-2.5 pr-4">
                      {fmtMoney(h.hospital_share)}
                      {Number(h.hospital_share_waiting) > 0 && <span className="block text-xs text-slate-400">+ {fmtMoney(h.hospital_share_waiting)} when paid</span>}
                    </td>
                    <td className="py-2.5 pr-4 font-[650] text-[#00295c]">{fmtMoney(h.your_share)}</td>
                    <td className="py-2.5 text-right"><Link href={`/lab/hospitals/${h.link}`} className="dash-link text-xs">View details</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-xs text-slate-500">Revenue = that hospital&apos;s patients&apos; bills here (paid and pending). Shares are worked out from paid bills, by the agreed percentage.</p>
          </div>
        )}
      </Panel>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel title="Reports ready per day (last 14 days)">
          {d.daily_reports.values.every((v) => v === 0) ? (
            <EmptyState icon="activity" title="No reports in the last 14 days" />
          ) : (
            <BarChart labels={d.daily_reports.labels} series={{ label: "Reports", values: d.daily_reports.values }} ariaLabel="Reports ready per day, last 14 days" />
          )}
        </Panel>
        <Panel title="Most ordered tests this month">
          {d.top_tests.length === 0 ? <EmptyState icon="flask" title="No orders this month" /> : (
            <ol className="space-y-2">
              {d.top_tests.map((t, n) => (
                <li key={t.name} className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2 text-sm">
                  <span className="truncate text-[#00295c]">{n + 1}. {t.name}</span>
                  <span className="font-[650] text-[#00295c]">{t.count}</span>
                </li>
              ))}
            </ol>
          )}
        </Panel>
      </div>
    </>
  );
}

/* ---------- The patient's lab bills (on My Payments) ---------- */

/** The patient's lab bills; `q` filters them (My Payments search, 2026-12-22). */
export function PatientLabBills({ q = "" }: { q?: string }) {
  const [data, setData] = useState<BillList | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<BillList>("/api/labs/bills/").then(setData).catch((e) => setError(errorMessage(e)));
  }, []);
  const shown = data?.bills.filter((b) => matchesSearch(q, billSearchParts(b))) ?? [];
  return (
    <Panel title={`Lab bills${data ? countLabel(q, shown.length, data.bills.length) : ""}`}>
      {error && <p role="alert" className="mb-3 text-sm text-red-600">{error}</p>}
      {data === null ? <SkeletonRows rows={2} /> : data.bills.length === 0 ? (
        <EmptyState icon="flask" title="No lab bills yet" text="When a lab bills you for tests, the bill appears here." />
      ) : shown.length === 0 ? (
        <EmptyState icon="search" title="No lab bills match" text={`Nothing matches "${q.trim()}".`} />
      ) : (
        <ul className="divide-y divide-slate-100">
          {shown.map((b) => (
            <li key={b.id} aria-label={`Lab bill ${b.number}`} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-[650] text-[#00295c]">{b.hospital.name} <SlipStatus s={b} /></p>
                <p className="text-xs text-slate-500">
                  <span className="font-mono">{b.number}</span> · {fmtDate(b.issued_on)} · {b.items.map((i) => i.description).join(", ")}
                </p>
              </div>
              <span className="text-sm font-bold tabular-nums text-[#00295c]">{fmtRupees(b.total)}</span>
              <Link href={`/patient/payments/lab/${b.id}`} className="btn-outline px-3 py-1.5 text-xs" aria-label={`Open lab bill ${b.number}`}>
                <Icon name="file" className="h-3.5 w-3.5" /> Bill
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
