"use client";

/**
 * The platform admin's Connection Requests page (2026-12-17): the tabs All requests / Waiting / Accepted with
 * their counts, over the hospital, pharmacy, lab and doctor lists. Each list fetches all its requests once and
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
export type RequestListProps = { show: RequestShow; onCounts: (c: RequestCounts) => void };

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

/**
 * The page: heading, the three tabs with the counts of all lists together, and the lists (`children`, which gets
 * the props for each list by name). A notification that opens one request (#…-request-<id>) shows All requests,
 * since that request may not be waiting any more.
 */
export function ConnectRequestsPage({ title, subtitle, icon, children }: {
  title: string;
  subtitle: string;
  icon: string;
  children: (lists: (name: string) => RequestListProps) => React.ReactNode;
}) {
  const { user } = useAuth();
  const [show, setShow] = useState<RequestShow>("pending");
  const [byList, setByList] = useState<Record<string, RequestCounts>>({});
  const handlers = useRef<Record<string, (c: RequestCounts) => void>>({});
  const lists = (name: string): RequestListProps => {
    // One stable callback per list, so a list doesn't reload each time the counts change.
    handlers.current[name] ??= (c) => setByList((b) => ({ ...b, [name]: c }));
    return { show, onCounts: handlers.current[name] };
  };
  const all = Object.values(byList);
  const counts: RequestCounts | null = all.length === 0 ? null : {
    all: all.reduce((n, c) => n + c.all, 0),
    pending: all.reduce((n, c) => n + c.pending, 0),
    approved: all.reduce((n, c) => n + c.approved, 0),
  };

  const target = useHighlight(null);
  useEffect(() => {
    if (/^(hospital|provider|doctor)-request-/.test(target)) setShow("");
  }, [target]);

  return (
    <RoleGuard role="admin">
      {!user?.is_platform_admin ? (
        <EmptyState icon={icon} title={`${title} is for the MediConnect platform admin`} />
      ) : (
        <>
          <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="page-title">{title}</h1>
              <p className="page-subtitle text-sm">{subtitle}</p>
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
          {children(lists)}
        </>
      )}
    </RoleGuard>
  );
}

/** The empty message for a tab. */
export function emptyTitle(show: RequestShow, many: string) {
  return show === "pending" ? `No ${many} waiting` : show === "approved" ? `No accepted requests from ${many}` : "No requests yet";
}
