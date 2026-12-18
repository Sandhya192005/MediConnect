"use client";

/**
 * The platform admin's Connection Requests page (2026-12-17): a button per kind (doctors, hospitals, pharmacies,
 * labs) with a waiting badge, and the tabs All requests / Waiting / Accepted with their counts. Each list fetches all its requests once and
 * the tab filters them, so the counts and the tabs always agree.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useHighlight } from "@/lib/highlight";
import { EmptyState } from "./DashboardShell";
import RoleGuard from "./RoleGuard";

/** "" = All requests, "pending" = Waiting, "approved" = Accepted. */
export type RequestShow = "" | "pending" | "approved";
export type RequestCounts = { all: number; pending: number; approved: number };
/** `active` = this list is the one on screen (a hidden list doesn't scroll to a notification's request). */
export type RequestListProps = { show: RequestShow; onCounts: (c: RequestCounts) => void; active?: boolean };

const TABS: [RequestShow, string, keyof RequestCounts][] = [
  ["", "All requests", "all"],
  ["pending", "Waiting", "pending"],
  ["approved", "Accepted", "approved"],
];

/** Fetch every request from `url` once; give back the ones the tab shows, and report the counts. */
export function useRequestList<T extends { status: string }>(url: string, show: RequestShow, onCounts: (c: RequestCounts) => void) {
  const [all, setAll] = useState<T[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    api<T[]>(url)
      .then((list) => {
        setAll(list);
        onCounts({ all: list.length, pending: list.filter((r) => r.status === "pending").length,
                   approved: list.filter((r) => r.status === "approved").length });
      })
      .catch((e) => setError(errorMessage(e)));
  }, [url, onCounts]);
  useEffect(load, [load]);
  const items = all === null ? null : show ? all.filter((r) => r.status === show) : all;
  return { items, load, error, setError };
}

/** One kind on the page: its name, its button label, and its list (given the list's props). */
export type RequestSection = { name: string; label: string; render: (props: RequestListProps) => React.ReactNode };

/**
 * The page (owner request 2026-12-17): buttons for each kind (Doctors · Hospitals · Pharmacies · Labs) with a
 * badge of how many are waiting; the chosen kind's list, with the tabs All requests / Waiting / Accepted and that
 * kind's counts. Every list stays loaded (hidden when not chosen) so all the badges are right.
 * A notification that opens one request (#…-request-<id>) picks that request's kind and shows All requests,
 * since that request may not be waiting any more.
 */
export function ConnectRequestsPage({ title, subtitle, icon, sections }: {
  title: string;
  subtitle: string;
  icon: string;
  sections: RequestSection[];
}) {
  const { user } = useAuth();
  const [picked, setShow] = useState<RequestShow | null>(null); // null until the admin (or a notification) picks a tab
  const [chosen, setChosen] = useState<string | null>(null); // null until the admin (or a notification) picks one
  const [byList, setByList] = useState<Record<string, RequestCounts>>({});
  const handlers = useRef<Record<string, (c: RequestCounts) => void>>({});
  const loaded = sections.every((s) => byList[s.name]);
  // The starting view, picked once when every list has loaded (so approving the last waiting request doesn't
  // switch the page away): Waiting if anything waits, else All requests (owner report 2026-12-18: the page opened
  // on an empty list); the first kind with requests waiting, else the first kind with any requests.
  useEffect(() => {
    if (!loaded) return;
    const anyWaiting = sections.some((s) => byList[s.name].pending > 0);
    setShow((v) => v ?? (anyWaiting ? "pending" : ""));
    setChosen((c) => c ?? (sections.find((s) => byList[s.name].pending > 0)
      ?? sections.find((s) => byList[s.name].all > 0) ?? sections[0]).name);
  }, [loaded]); // eslint-disable-line react-hooks/exhaustive-deps -- only the first load decides
  const show: RequestShow = picked ?? "pending";
  const section = chosen ?? sections[0].name;
  const props = (name: string): RequestListProps => {
    // One stable callback per list, so a list doesn't reload each time the counts change.
    handlers.current[name] ??= (c) => setByList((b) => ({ ...b, [name]: c }));
    return { show, onCounts: handlers.current[name], active: name === section };
  };
  const counts = byList[section];

  const target = useHighlight(null);
  useEffect(() => {
    if (!/^(hospital|provider|doctor)-request-/.test(target)) return;
    setShow("");
    // Which kind holds it: doctors and hospitals by the name; labs and pharmacies share "provider-request".
    const kind = target.startsWith("doctor-") ? "doctors" : target.startsWith("hospital-") ? "hospitals"
      : (document.getElementById(target)?.closest<HTMLElement>("[data-section]")?.dataset.section ?? null);
    if (kind) setChosen(kind);
  }, [target, byList]);

  return (
    <RoleGuard role="admin">
      {!user?.is_platform_admin ? (
        <EmptyState icon={icon} title={`${title} is for the MediConnect platform admin`} />
      ) : (
        <>
          <div className="mb-5">
            <h1 className="page-title">{title}</h1>
            <p className="page-subtitle text-sm">{subtitle}</p>
          </div>
          <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
            <div role="group" aria-label="Kind" className="flex flex-wrap gap-2">
              {sections.map((s) => {
                const waiting = byList[s.name]?.pending ?? 0;
                return (
                  <button key={s.name} onClick={() => setChosen(s.name)} aria-pressed={section === s.name}
                          className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm ring-1 ${section === s.name
                            ? "bg-[#00295c] font-[650] text-white ring-[#00295c]"
                            : "bg-white text-slate-700 ring-slate-200 hover:bg-slate-50"}`}>
                    {s.label}
                    {waiting > 0 && (
                      <span data-testid={`waiting-${s.name}`} title={`${waiting} waiting`}
                            className="min-w-5 rounded-full bg-red-500 px-1.5 text-center text-xs font-[650] leading-5 text-white">
                        {waiting}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <div role="group" aria-label="Show" className="inline-flex rounded-xl bg-white p-1 shadow-sm ring-1 ring-slate-200">
              {TABS.map(([v, label, key]) => (
                <button key={label} onClick={() => setShow(v)} aria-pressed={show === v}
                        className={`rounded-lg px-3 py-1.5 text-sm ${show === v ? "bg-teal-600 font-[650] text-white" : "text-slate-600 hover:bg-slate-100"}`}>
                  {label}{counts && ` (${counts[key]})`}
                </button>
              ))}
            </div>
          </div>
          {sections.map((s) => (
            <div key={s.name} data-section={s.name} hidden={s.name !== section}>
              {s.render(props(s.name))}
            </div>
          ))}
        </>
      )}
    </RoleGuard>
  );
}

/** The empty message for a tab. */
export function emptyTitle(show: RequestShow, many: string) {
  return show === "pending" ? `No ${many} waiting` : show === "approved" ? `No accepted requests from ${many}` : "No requests yet";
}
