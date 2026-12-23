"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { EmptyState, IconTile, Panel, SkeletonRows, type Tone } from "@/components/DashboardShell";
import Icon from "@/components/Icons";
import ListSearch from "@/components/ListSearch";
import PageHeader from "@/components/PageHeader";
import { SlipStatus } from "@/components/PaymentSlipView";
import RoleGuard from "@/components/RoleGuard";
import { api, errorMessage } from "@/lib/api";
import { NOTIFICATION_EVENT } from "@/lib/notifications";
import { billSearchParts, countLabel, matchesSearch } from "@/lib/search";
import { fmtDate, fmtMoney, type PaymentList, type PaymentSlip, type PaymentStatus } from "@/lib/types";

type Kind = "hospital" | "lab" | "pharmacy";
type Bill = { kind: Kind; slip: PaymentSlip };

const KINDS: Record<Kind, { label: string; plural: string; icon: string; tone: Tone; badge: string; aria: string; open: string; href: (id: number) => string }> = {
  hospital: { label: "Hospital", plural: "Hospitals", icon: "hospital", tone: "teal", badge: "bg-blue-50 text-[#1f4f9e] ring-blue-200",
              aria: "Slip", open: "Open slip", href: (id) => `/patient/payments/${id}` },
  lab: { label: "Lab", plural: "Labs", icon: "flask", tone: "rose", badge: "bg-rose-50 text-rose-700 ring-rose-200",
         aria: "Lab bill", open: "Open lab bill", href: (id) => `/patient/payments/lab/${id}` },
  pharmacy: { label: "Pharmacy", plural: "Pharmacies", icon: "pill", tone: "blue", badge: "bg-emerald-50 text-emerald-700 ring-emerald-200",
              aria: "Pharmacy bill", open: "Open pharmacy bill", href: (id) => `/patient/payments/pharmacy/${id}` },
};
const STATUSES: { key: "" | PaymentStatus; label: string }[] = [
  // No "Cancelled" filter (owner request 2026-12-23); cancelled bills still show under All.
  { key: "", label: "All" }, { key: "pending", label: "Waiting to be paid" }, { key: "completed", label: "Paid" },
];

/**
 * My Payments (owner request 2026-12-23: "professional", not three lists one after another): one statement of
 * every bill (hospital payment slips, lab bills, pharmacy bills), newest first (no summary cards: owner request,
 * same day), with filters for where it came from and its status, and one search (2026-12-22). Read-only; each bill opens as a printable page.
 */
export default function MyPaymentsPage() {
  const [bills, setBills] = useState<Bill[] | null>(null);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"" | Kind>("");
  const [status, setStatus] = useState<"" | PaymentStatus>("");

  useEffect(() => {
    const load = () => Promise.all([
      api<PaymentList>("/api/payments/"),
      api<{ bills: PaymentSlip[] }>("/api/labs/bills/"),
      api<{ sales: PaymentSlip[] }>("/api/pharmacy/my-bills/"),
    ]).then(([h, l, p]) => {
      const all: Bill[] = [
        ...h.slips.map((slip) => ({ kind: "hospital" as const, slip })),
        ...l.bills.map((slip) => ({ kind: "lab" as const, slip })),
        ...p.sales.map((slip) => ({ kind: "pharmacy" as const, slip })),
      ];
      all.sort((a, b) => b.slip.issued_on.localeCompare(a.slip.issued_on) || b.slip.created_at.localeCompare(a.slip.created_at));
      setBills(all);
    }).catch((e) => setError(errorMessage(e)));
    load();
    window.addEventListener(NOTIFICATION_EVENT, load);
    return () => window.removeEventListener(NOTIFICATION_EVENT, load);
  }, []);

  const all = useMemo(() => bills ?? [], [bills]);
  const searched = useMemo(() => all.filter((b) => matchesSearch(q, [...billSearchParts(b.slip), KINDS[b.kind].label])), [all, q]);
  const shown = searched.filter((b) => (!kind || b.kind === kind) && (!status || b.slip.status === status));
  const filtered = !!(q.trim() || kind || status);

  return (
    <RoleGuard role="patient">
      <PageHeader icon="rupee" title="My Payments" subtitle="Every bill from your hospitals, labs and pharmacies on MediConnect, in one place." />
      {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}

      <div className="mt-6">
        <Panel title={`Bills${bills ? (filtered ? ` (${shown.length} of ${all.length})` : countLabel("", all.length, all.length)) : ""}`}>
          <div className="mb-4 space-y-3">
            <ListSearch value={q} onChange={setQ} label="Search my payments"
                        placeholder="Search by hospital, lab, pharmacy, bill number, item, status or date" />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div role="group" aria-label="From" className="flex flex-wrap gap-2">
                {([["", "All"], ...(Object.keys(KINDS) as Kind[]).map((k) => [k, KINDS[k].plural])] as ["" | Kind, string][]).map(([k, label]) => (
                  <button key={label} type="button" onClick={() => setKind(k)} aria-pressed={kind === k}
                          className={kind === k ? "chip chip-active" : "chip"}>
                    {label} ({k ? searched.filter((b) => b.kind === k).length : searched.length})
                  </button>
                ))}
              </div>
              <div role="group" aria-label="Status" className="inline-flex rounded-xl bg-white p-1 shadow-sm ring-1 ring-slate-200">
                {STATUSES.map((s) => (
                  <button key={s.label} type="button" onClick={() => setStatus(s.key)} aria-pressed={status === s.key}
                          className={`rounded-lg px-3 py-1.5 text-xs ${status === s.key ? "bg-teal-600 font-[650] text-white" : "text-slate-600 hover:bg-slate-100"}`}>
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {bills === null ? (
            <SkeletonRows rows={4} />
          ) : all.length === 0 ? (
            <EmptyState icon="rupee" title="No bills yet"
                        text="When a hospital, lab or pharmacy on MediConnect bills you, the bill appears here." />
          ) : shown.length === 0 ? (
            <EmptyState icon="search" title="No bills match" text="Try another word or filter, or clear the search." />
          ) : (
            <div className="overflow-hidden rounded-xl ring-1 ring-slate-200">
              <div aria-hidden className="hidden grid-cols-[6.5rem_minmax(0,1.6fr)_minmax(0,1.4fr)_7.5rem_7rem_5.5rem] gap-3 bg-slate-50 px-4 py-2.5 text-[11px] font-[650] uppercase tracking-wide text-slate-500 md:grid">
                <span>Date</span><span>From</span><span>Bill no. · items</span><span>Status</span><span className="text-right">Amount</span><span />
              </div>
              <ul className="divide-y divide-slate-100">
                {shown.map(({ kind: k, slip: s }) => {
                  const K = KINDS[k];
                  return (
                    <li key={`${k}-${s.id}`} aria-label={`${K.aria} ${s.number}`}
                        className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-3 hover:bg-slate-50/60 md:grid-cols-[6.5rem_minmax(0,1.6fr)_minmax(0,1.4fr)_7.5rem_7rem_5.5rem]">
                      <span className="hidden text-sm text-slate-600 md:block">{fmtDate(s.issued_on)}</span>
                      <div className="flex min-w-0 items-center gap-3">
                        <IconTile icon={K.icon} tone={K.tone} size="sm" />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-[650] text-[#00295c]">{s.hospital.name}</p>
                          <span className={`mt-0.5 inline-flex rounded-full px-2 py-px text-[10px] font-[650] ring-1 ${K.badge}`}>{K.label}</span>
                          <span className="ml-2 text-xs text-slate-500 md:hidden">{fmtDate(s.issued_on)}</span>
                        </div>
                      </div>
                      <div className="col-span-2 min-w-0 md:col-span-1">
                        <p className="font-mono text-xs text-slate-700">{s.number}</p>
                        <p className="truncate text-xs text-slate-500" title={s.items.map((i) => i.description).join(", ")}>
                          {s.items.map((i) => i.description).join(", ")}
                        </p>
                      </div>
                      <div className="min-w-0">
                        <SlipStatus s={s} />
                        {s.status === "completed" && s.paid_on && (
                          <p className="mt-0.5 text-[11px] text-slate-500">{fmtDate(s.paid_on)}{s.method_label && ` · ${s.method_label}`}</p>
                        )}
                      </div>
                      <span className="text-right text-sm font-[650] tabular-nums text-[#00295c]">{fmtMoney(s.total)}</span>
                      <Link href={K.href(s.id)} aria-label={`${K.open} ${s.number}`} className="btn-outline justify-self-end px-3 py-1.5 text-xs">
                        <Icon name="file" className="h-3.5 w-3.5" /> Bill
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </Panel>
      </div>
    </RoleGuard>
  );
}
