"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { fmtDate, fmtDateTime, fmtMoney, type MedicalRecord } from "@/lib/types";
import { EmptyState, IconTile, Panel, SkeletonRows } from "./DashboardShell";
import Icon from "./Icons";
import PageHeader, { Avatar } from "./PageHeader";
import { Counter, SalesTable, SOURCES, type PharmacySale, type Source } from "./PharmacySales";
import RecordList from "./RecordList";
import RoleGuard from "./RoleGuard";

/**
 * The pharmacy's Customers (owner request 2026-12-15), like a hospital's Patient Management: everyone the pharmacy
 * sold to, in three tabs, and one page per customer with their details, prescriptions, a New sale counter and all
 * their bills. It replaces Sales & Bills and Prescriptions. Customers without a patient ID are grouped by phone.
 */

type CustomerRow = {
  key: string; patient_id: string | null; name: string; phone: string; address: string;
  source: "hospital" | "own"; hospitals: string[]; medicines: string[];
  bills: number; cancelled: number; total_spent: number; last_visit: string; last_bill: { id: number; number: string };
};
type Counts = { all: number; hospital: number; own: number };
type Filled = { id: number; number: string; sold_at: string; status: "completed" | "cancelled"; total: number; items: string[] };
type Rx = MedicalRecord & { filled: Filled[] };
type PatientRx = { patient: { patient_id: string; name: string; age: number | null; gender: string }; prescriptions: Rx[] };

const isPatientId = (key: string) => /^p\d+$/i.test(key);

export function PharmacyCustomersPage() {
  const router = useRouter();
  const [source, setSource] = useState<Source>("");
  const [q, setQ] = useState("");
  const [data, setData] = useState<{ counts: Counts; customers: CustomerRow[] } | null>(null);
  const [pid, setPid] = useState("");
  const [selling, setSelling] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    const p = new URLSearchParams({ ...(source && { source }), ...(q.trim() && { q: q.trim() }) });
    api<{ counts: Counts; customers: CustomerRow[] }>(`/api/pharmacy/customers/?${p}`).then(setData).catch((e) => setError(errorMessage(e)));
  }, [source, q]);
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <RoleGuard role="pharmacy">
      {/* Same layout as the lab's Patients page (owner request 2026-12-15): Patient without ID next to Find patient.
          Here it is a quick sale with name, phone and address, no account. */}
      <PageHeader icon="users" title="Customers"
                  subtitle="Everyone you sell to: their phone, address, medicines and bills in one place. Stock comes off the batch that expires first." />
      <div className="mt-6 space-y-6">
        <form onSubmit={(e) => { e.preventDefault(); if (pid.trim()) router.push(`/pharmacy/customers/${pid.trim().toUpperCase()}`); }}
              aria-label="Find a patient" className="dash-card flex flex-col gap-3 p-5 sm:flex-row sm:items-end">
          <label className="block flex-1 text-sm font-medium text-slate-700">
            Patient ID <span className="font-normal text-slate-400">(to see their prescriptions and sell on one)</span>
            <input className="input mt-1 font-mono uppercase" required maxLength={20} placeholder="e.g. P123456" value={pid} onChange={(e) => setPid(e.target.value)} />
          </label>
          <button className="btn-solid rounded-xl px-5 py-2.5"><Icon name="search" className="h-4 w-4" /> Find patient</button>
          <button type="button" onClick={() => setSelling(!selling)} aria-expanded={selling} className="btn-outline rounded-xl px-5 py-2.5">
            <Icon name="user" className="h-4 w-4" /> Patient without ID
          </button>
        </form>
        {selling && <Counter onSold={load} />}
        {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}

        <div role="tablist" aria-label="Customers" className="flex flex-wrap gap-2">
          {SOURCES.map((s) => (
            <button key={s.key} role="tab" aria-selected={source === s.value} onClick={() => setSource(s.value)}
                    className={`rounded-full px-4 py-2 text-sm ${source === s.value ? "bg-teal-600 font-[650] text-white" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"}`}>
              {s.label}{data ? ` (${data.counts[s.key]})` : ""}
            </button>
          ))}
        </div>

        <Panel title={`${SOURCES.find((s) => s.value === source)!.label}${data ? ` (${data.customers.length})` : ""}`}>
          <input className="input mb-4 rounded-xl py-2" placeholder="Search by name, phone, patient ID, medicine, address or hospital" aria-label="Search customers"
                 value={q} onChange={(e) => setQ(e.target.value)} />
          {data === null ? <SkeletonRows rows={4} /> : data.customers.length === 0 ? (
            <EmptyState icon="users" title={q ? "No customers match" : "No customers here yet"} text='Use "Patient without ID" to sell at the counter, or find a patient by ID.' />
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.customers.map((c) => (
                <li key={c.key} aria-label={c.name} className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 lg:flex-row lg:items-center">
                  <div className="flex min-w-0 flex-1 items-center gap-3 lg:min-w-[15rem]">
                    <IconTile icon="user" tone="teal" size="sm" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-[650] text-[#00295c]">
                        {c.name} {c.patient_id && <span className="ml-1 font-mono text-xs font-normal text-slate-500">{c.patient_id}</span>}
                      </p>
                      <p className="text-xs text-slate-500">{[c.phone, c.address].filter(Boolean).join(" · ") || "No phone or address"}</p>
                    </div>
                  </div>
                  <dl className="grid shrink grid-cols-2 gap-4 text-xs sm:grid-cols-4 lg:w-[30rem]">
                    <div><dt className="text-slate-400">Customer</dt>
                      <dd>{c.source === "hospital"
                        ? <span className="inline-block rounded-xl bg-indigo-50 px-2 py-0.5 font-[650] text-indigo-700">From {c.hospitals.join(", ")}</span>
                        : <span className="inline-block whitespace-nowrap rounded-full bg-slate-100 px-2 py-0.5 font-[650] text-slate-600">Own customer</span>}</dd></div>
                    <div className="sm:col-span-2"><dt className="text-slate-400">Medicines</dt>
                      <dd className="truncate text-[#00295c]" title={c.medicines.join(", ")}>{c.medicines.join(", ") || "—"}</dd></div>
                    <div><dt className="text-slate-400">Bills</dt>
                      <dd className="font-[650] tabular-nums text-[#00295c]">{c.bills} · {fmtMoney(c.total_spent)}
                        <span className="block font-normal text-slate-500">last {fmtDate(c.last_visit)}</span></dd></div>
                  </dl>
                  <div className="flex shrink-0 gap-2">
                    <Link href={`/pharmacy/sales/${c.last_bill.id}`} className="btn-outline px-3 py-1.5 text-xs"
                          aria-label={`Open bill ${c.last_bill.number} of ${c.name}`} title={`Bill ${c.last_bill.number}`}>
                      <Icon name="rupee" className="h-3.5 w-3.5" /> Open bill
                    </Link>
                    <Link href={`/pharmacy/customers/${encodeURIComponent(c.key)}`} className="btn-outline px-3 py-1.5 text-xs" aria-label={`Open ${c.name}`}>Open</Link>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </RoleGuard>
  );
}

/** One customer: details, New sale (filled in for them), their prescriptions (patients only) and all their bills. */
export function PharmacyCustomerPage({ customerKey }: { customerKey: string }) {
  const patient = isPatientId(customerKey);
  const [customer, setCustomer] = useState<CustomerRow | null>(null);
  const [sales, setSales] = useState<PharmacySale[] | null>(null);
  const [rxData, setRxData] = useState<PatientRx | null>(null);
  const [rx, setRx] = useState<{ id: number; title: string } | null>(null);
  const [selling, setSelling] = useState(false);
  const [cancelling, setCancelling] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api<{ customer: CustomerRow; sales: PharmacySale[] }>(`/api/pharmacy/customers/${encodeURIComponent(customerKey)}/`)
      .then((d) => { setCustomer(d.customer); setSales(d.sales); })
      .catch((e) => {
        // A patient who hasn't bought here yet: no bills, but their prescriptions and the counter still work.
        if (patient && e instanceof ApiError && e.status === 404) setSales([]);
        else setError(errorMessage(e));
      });
    if (patient) {
      api<PatientRx>(`/api/pharmacy/patients/${encodeURIComponent(customerKey.toUpperCase())}/prescriptions/`)
        .then(setRxData).catch((e) => setError(errorMessage(e)));
    }
  }, [customerKey, patient]);
  useEffect(load, [load]);

  async function cancel(id: number) {
    setError("");
    try {
      await api(`/api/pharmacy/sales/${id}/cancel/`, { method: "POST", body: JSON.stringify({ reason }) });
      setCancelling(null);
      setReason("");
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const name = customer?.name || rxData?.patient.name || "";
  const ready = sales !== null && (!patient || rxData !== null || error);

  return (
    <RoleGuard role="pharmacy">
      <Link href="/pharmacy/customers" className="text-sm text-teal-700 hover:underline">← Customers</Link>
      {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
      {!ready ? <div className="mt-4"><SkeletonRows rows={3} /></div> : (customer || rxData) && (
        <div className="mt-4 space-y-6">
          <section aria-label="Customer" className="dash-card flex flex-wrap items-center gap-4 p-5">
            <Avatar name={name} />
            <div className="min-w-0 flex-1">
              <h1 className="text-lg font-[650] text-[#00295c]">{name}</h1>
              <p className="text-sm text-slate-500">
                {[rxData?.patient.patient_id ?? customer?.patient_id, rxData?.patient.age != null ? `${rxData.patient.age} years` : "",
                  rxData?.patient.gender, customer?.phone, customer?.address].filter(Boolean).join(" · ") || "No phone or address given"}
              </p>
              {customer?.source === "hospital" && (
                <span className="mt-1 inline-block rounded-xl bg-indigo-50 px-2 py-0.5 text-xs font-[650] text-indigo-700">From {customer.hospitals.join(", ")}</span>
              )}
            </div>
            <dl className="flex gap-6 text-sm">
              <div><dt className="text-xs text-slate-400">Bills</dt><dd className="font-[650] text-[#00295c]">{customer?.bills ?? 0}</dd></div>
              <div><dt className="text-xs text-slate-400">Spent</dt><dd className="font-[650] tabular-nums text-[#00295c]">{fmtMoney(customer?.total_spent ?? 0)}</dd></div>
            </dl>
            {!selling && (
              <button onClick={() => setSelling(true)} className="btn-solid rounded-xl px-4 py-2.5"><Icon name="pill" className="h-4 w-4" /> New sale</button>
            )}
          </section>

          {selling && (
            <div>
              <Counter customer={{ patientId: rxData?.patient.patient_id ?? customer?.patient_id ?? "", name: customer?.patient_id ? "" : customer?.name === "Walk-in customer" ? "" : customer?.name,
                                   phone: customer?.phone, address: customer?.address }}
                       rx={rx} onClearRx={() => setRx(null)} onSold={load} />
              <button onClick={() => { setSelling(false); setRx(null); }} className="btn-ghost mt-2 px-4 py-2 text-sm">Close the counter</button>
            </div>
          )}

          {rxData && (
            <Panel title={`Prescriptions (${rxData.prescriptions.length})`}>
              {rxData.prescriptions.length === 0 ? (
                <EmptyState icon="file" title="No prescriptions in this patient's records"
                            text="Ask them to upload it on My Medical Records (type: Prescription), or sell with a written note at the counter." />
              ) : (
                <ul className="space-y-4">
                  {rxData.prescriptions.map((r) => (
                    <li key={r.id} aria-label={`Prescription ${r.title}`} className="rounded-xl border border-slate-100 p-4">
                      <RecordList records={[r]} viewer="hospital" empty={{ title: "" }} />
                      {r.filled.length > 0 && (
                        <ul className="mt-3 space-y-1 rounded-xl bg-slate-50 p-3 text-xs text-slate-600" aria-label="Filled here">
                          {r.filled.map((f) => (
                            <li key={f.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span className="min-w-0 flex-1">
                                <span className="font-[650] text-[#00295c]">Filled here {fmtDateTime(f.sold_at)}</span> · <span className="font-mono">{f.number}</span> · {f.items.join(", ")} · {fmtMoney(f.total)}
                                {f.status === "cancelled" && " · cancelled"}
                              </span>
                              <Link href={`/pharmacy/sales/${f.id}`} className="btn-outline bg-white px-2.5 py-1 text-xs" aria-label={`Open bill ${f.number}`}>
                                <Icon name="rupee" className="h-3.5 w-3.5" /> Open bill
                              </Link>
                            </li>
                          ))}
                        </ul>
                      )}
                      <button onClick={() => { setRx({ id: r.id, title: `${r.title}${r.record_date ? ` (${fmtDate(r.record_date)})` : ""}` }); setSelling(true); window.scrollTo({ top: 0, behavior: "smooth" }); }}
                              className="btn-solid mt-3 inline-flex px-4 py-2 text-sm">
                        <Icon name="pill" className="h-4 w-4" /> Fill this prescription
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          )}

          <Panel title={`Bills (${sales?.length ?? 0})`}>
            {!sales || sales.length === 0 ? (
              <EmptyState icon="rupee" title="No bills yet" text='Press "New sale" to sell at the counter.' />
            ) : (
              <SalesTable sales={sales} source="" cancelling={cancelling} reason={reason}
                          onCancelStart={(id) => { setCancelling(id); setReason(""); }} onCancelStop={() => setCancelling(null)}
                          onReason={setReason} onCancel={cancel} />
            )}
          </Panel>
        </div>
      )}
    </RoleGuard>
  );
}
