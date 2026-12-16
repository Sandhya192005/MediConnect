"use client";

/**
 * Lab → Revenue and Pharmacy → Revenue (owner request 2026-12-16): the total revenue in the middle, and how it
 * splits between the lab / pharmacy and each hospital it shares profit with. A lab's share is a % of each bill;
 * a pharmacy's is a % of the profit on each sale made on the hospital's prescription.
 *
 * Chart choice (dataviz skill): one whole split into a few parts → a tall segmented bar with a legend, plus a
 * table that carries every number (the table is also the chart's text version). Colours: brand blue for the
 * lab, then the validated categorical slots in a fixed order; a colour follows the hospital, not its rank.
 * At most 6 parts: after 4 hospitals the rest fold into "Other hospitals".
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { fmtMoney } from "@/lib/types";
import { EmptyState, Panel, SkeletonRows } from "./DashboardShell";
import PageHeader from "./PageHeader";
import RoleGuard from "./RoleGuard";

type Money = string | number;
type Kind = "lab" | "pharmacy";
type Revenue = {
  total: Money; paid: Money; pending: Money;
  profit?: Money; profit_unknown_units?: number; // pharmacy only
  business: { name: string; share: Money };
  hospitals: { link: number; hospital: string; connected: boolean; percent: string | null;
               patients_revenue: Money; share: Money; share_waiting: Money }[];
};
type Part = { key: string; name: string; amount: number; color: string; dark: boolean };

// The lab / pharmacy = brand blue; hospitals take the next slots in this order (checked with the skill's validator).
const LAB_COLOR = "#1f4f9e";
const SLOTS: { color: string; dark: boolean }[] = [
  { color: "#f47230", dark: true }, { color: "#00b894", dark: true }, { color: "#f2a600", dark: true },
  { color: "#ee7fac", dark: true }, { color: "#6a4ce2", dark: false },
];
const MAX_HOSPITALS = 4;

const pct = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0);
const fmtPct = (v: number) => `${v >= 10 || v === 0 ? Math.round(v) : v.toFixed(1)}%`;

function partsOf(d: Revenue, kind: Kind): Part[] {
  // Colour by the hospital's place in the (name-ordered) list, so it stays the same when amounts change.
  const hospitals = d.hospitals.map((h, n) => ({ ...h, slot: SLOTS[Math.min(n, MAX_HOSPITALS)] }))
                               .filter((h) => Number(h.share) > 0);
  const shown = hospitals.slice(0, MAX_HOSPITALS);
  const rest = hospitals.slice(MAX_HOSPITALS);
  const parts: Part[] = [
    { key: "self", name: `${d.business.name} (your ${kind})`, amount: Number(d.business.share), color: LAB_COLOR, dark: false },
    ...shown.map((h) => ({ key: `h${h.link}`, name: h.hospital, amount: Number(h.share), color: h.slot.color, dark: h.slot.dark })),
  ];
  if (rest.length) {
    parts.push({ key: "other", name: `Other hospitals (${rest.length})`, amount: rest.reduce((t, h) => t + Number(h.share), 0),
                 color: SLOTS[MAX_HOSPITALS].color, dark: SLOTS[MAX_HOSPITALS].dark });
  }
  return parts.filter((p) => p.amount > 0);
}

function SplitBar({ parts, total }: { parts: Part[]; total: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const label = parts.map((p) => `${p.name} ${fmtMoney(p.amount)} (${fmtPct(pct(p.amount, total))})`).join(", ");
  const h = hover === null ? null : parts[hover];
  return (
    <div>
      <div className="relative">
        <div role="img" aria-label={`Revenue split: ${label}`} className="flex h-7 w-full gap-[2px]">
          {parts.map((p, n) => {
            const share = pct(p.amount, total);
            return (
              <div key={p.key} tabIndex={0} aria-label={`${p.name}: ${fmtMoney(p.amount)}, ${fmtPct(share)}`}
                   onMouseEnter={() => setHover(n)} onMouseLeave={() => setHover(null)}
                   onFocus={() => setHover(n)} onBlur={() => setHover(null)}
                   className="flex min-w-[2px] items-center overflow-hidden rounded px-2 text-xs font-[650] outline-offset-2"
                   style={{ width: `${share}%`, background: p.color, color: p.dark ? "#0b1b33" : "#ffffff" }}>
                {share >= 8 && <span aria-hidden>{fmtPct(share)}</span>}
              </div>
            );
          })}
        </div>
        {h && (
          <div role="tooltip" className="pointer-events-none absolute -top-11 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-lg bg-[#00295c] px-3 py-1.5 text-xs text-white shadow">
            {h.name} · {fmtMoney(h.amount)} · {fmtPct(pct(h.amount, total))}
          </div>
        )}
      </div>
      <ul className="mt-3 flex flex-wrap justify-center gap-x-5 gap-y-1.5 text-xs text-slate-600" aria-label="Legend">
        {parts.map((p) => (
          <li key={p.key} className="flex items-center gap-1.5">
            <span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ background: p.color }} />{p.name}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ProviderRevenuePage({ kind }: { kind: Kind }) {
  const [d, setD] = useState<Revenue | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<Revenue>(kind === "lab" ? "/api/lab/revenue/" : "/api/pharmacy/revenue/").then(setD).catch((e) => setError(errorMessage(e)));
  }, [kind]);

  const total = d ? Number(d.total) : 0;
  const parts = d ? partsOf(d, kind) : [];
  const colorOf = (key: string) => parts.find((p) => p.key === key)?.color;

  return (
    <RoleGuard role={kind}>
      <PageHeader icon="rupee" title="Revenue"
                  subtitle={`Your ${kind}'s total revenue and how it is shared with the hospitals you work with.`} />
      <div className="mt-6 space-y-6">
        {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
        {d === null ? <SkeletonRows rows={4} /> : (
          <>
            <section aria-label="Total revenue" className="dash-card px-6 py-8 text-center">
              <p className="text-sm text-slate-500">Total revenue</p>
              <p className="mt-1 text-5xl font-[650] text-[#00295c]" data-testid="revenue-total">{fmtMoney(d.total)}</p>
              <p className="mt-2 text-sm text-slate-500">
                {kind === "lab"
                  ? <>{fmtMoney(d.paid)} paid · {fmtMoney(d.pending)} waiting to be paid · every bill, cancelled ones left out</>
                  : <>Every sale, cancelled ones left out · profit <span data-testid="revenue-profit">{fmtMoney(d.profit ?? 0)}</span> (only you see it)
                      {(d.profit_unknown_units ?? 0) > 0 && <> · {d.profit_unknown_units} units without a purchase price not counted</>}</>}
              </p>
              {total > 0 && <div className="mx-auto mt-8 max-w-3xl"><SplitBar parts={parts} total={total} /></div>}
            </section>

            <Panel title="Who gets what">
              {total === 0 ? (
                <EmptyState icon="rupee" title="No revenue yet" text={kind === "lab" ? "Bills you make on Patients or Test Orders add up here." : "Sales you make on Customers add up here."} />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="text-xs text-slate-500">
                      <tr>
                        <th className="py-2 pr-4 font-medium">Who</th>
                        <th className="py-2 pr-4 font-medium">Agreed share</th>
                        <th className="py-2 pr-4 text-right font-medium">{kind === "lab" ? "Their patients' bills" : "Sales on their prescriptions"}</th>
                        <th className="py-2 pr-4 text-right font-medium">Amount</th>
                        <th className="py-2 pr-4 text-right font-medium">Of total</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody className="tabular-nums">
                      <tr aria-label={d.business.name} className="border-t border-slate-100">
                        <td className="py-2.5 pr-4 font-[650] text-[#00295c]">
                          <span aria-hidden className="mr-2 inline-block h-2.5 w-2.5 rounded-sm" style={{ background: LAB_COLOR }} />
                          {d.business.name} (your {kind})
                        </td>
                        {/* The real split per hospital instead of "The rest" (owner request 2026-12-16). */}
                        <td className="py-2.5 pr-4 text-slate-600" data-testid="self-share">
                          <ul className="space-y-0.5">
                            {/* Just the percentage you keep (owner request 2026-12-16); one per hospital if several. */}
                            {d.hospitals.some((h) => h.percent !== null)
                              ? d.hospitals.filter((h) => h.percent !== null).map((h) => (
                                  <li key={h.link} title={`With ${h.hospital}`}>{100 - Number(h.percent)}%</li>
                                ))
                              : <li>100%</li>}
                          </ul>
                        </td>
                        <td className="py-2.5 pr-4 text-right">{fmtMoney(d.total)}</td>
                        <td className="py-2.5 pr-4 text-right font-[650] text-[#00295c]">{fmtMoney(d.business.share)}</td>
                        <td className="py-2.5 pr-4 text-right">{fmtPct(pct(Number(d.business.share), total))}</td>
                        <td />
                      </tr>
                      {d.hospitals.map((h) => {
                        const swatch = colorOf(`h${h.link}`) ?? (Number(h.share) > 0 ? SLOTS[MAX_HOSPITALS].color : undefined);
                        return (
                          <tr key={h.link} aria-label={h.hospital} className="border-t border-slate-100">
                            <td className="py-2.5 pr-4 font-[650] text-[#00295c]">
                              <span aria-hidden className="mr-2 inline-block h-2.5 w-2.5 rounded-sm" style={{ background: swatch ?? "#cbd5e1" }} />
                              {h.hospital}
                              {!h.connected && <span className="ml-2 text-xs font-normal text-slate-400">no longer connected</span>}
                            </td>
                            <td className="py-2.5 pr-4">
                              {h.percent === null ? <span className="text-slate-400">Not agreed yet</span> : (
                                <>{Number(h.percent)}% <span className="block text-xs text-slate-400">accepted · you {100 - Number(h.percent)}%</span></>
                              )}
                            </td>
                            <td className="py-2.5 pr-4 text-right">{fmtMoney(h.patients_revenue)}</td>
                            <td className="py-2.5 pr-4 text-right font-[650] text-[#00295c]">
                              {fmtMoney(h.share)}
                              {Number(h.share_waiting) > 0 && <span className="block text-xs font-normal text-slate-400">{fmtMoney(h.share_waiting)} of it when paid</span>}
                            </td>
                            <td className="py-2.5 pr-4 text-right">{fmtPct(pct(Number(h.share), total))}</td>
                            <td className="py-2.5 text-right"><Link href={`/${kind}/hospitals/${h.link}`} className="dash-link text-xs">View details</Link></td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr className="border-t-2 border-slate-200">
                        <td className="py-2.5 pr-4 font-[650] text-[#00295c]">Total</td><td /><td />
                        <td className="py-2.5 pr-4 text-right font-[650] text-[#00295c]">{fmtMoney(d.total)}</td>
                        <td className="py-2.5 pr-4 text-right">100%</td><td />
                      </tr>
                    </tfoot>
                  </table>
                  <p className="mt-3 text-xs text-slate-500">
                    {kind === "lab"
                      ? "A hospital's amount is its agreed % of its patients' bills made after the agreement. Your lab keeps the rest."
                      : "A hospital's amount is its agreed % of the profit on sales made on its prescriptions after the agreement. Your pharmacy keeps the rest."}{" "}
                    Only you see this page; each hospital sees only its own share.
                  </p>
                </div>
              )}
            </Panel>
          </>
        )}
      </div>
    </RoleGuard>
  );
}
