"use client";

/**
 * The platform admin opens View details from a connection request before approving it (owner request
 * 2026-12-17). The Connected Hospital / Lab / Pharmacy / Doctor detail pages then show who isn't connected yet,
 * their documents, and a way back to Connection Requests (`?from=requests`).
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import type { BusinessDocRow } from "@/lib/types";
import { DocumentList } from "./BusinessDocuments";
import { IconTile } from "./DashboardShell";
import Icon from "./Icons";

const STATUS: Record<string, string> = {
  pending: "Request waiting", changes: "Changes asked", declined: "Declined", withdrawn: "Request withdrawn",
  left: "Left MediConnect", disconnected: "Disconnected", approved: "Approved",
};

/** "Connected to MediConnect" (green) or "Not connected · Request waiting" (amber). */
export function ConnectionBadge({ connected, requestStatus }: { connected: boolean; requestStatus?: string | null }) {
  return connected ? (
    <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-[650] text-emerald-700 ring-1 ring-emerald-200">Connected to MediConnect</span>
  ) : (
    <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-[650] text-amber-800 ring-1 ring-amber-200">
      Not connected{requestStatus && STATUS[requestStatus] ? ` · ${STATUS[requestStatus]}` : ""}
    </span>
  );
}

/** Back to Connection Requests when the page was opened from a request, else to the connected list. */
export function BackLink({ href, label }: { href: string; label: string }) {
  const [fromRequests, setFromRequests] = useState(false);
  useEffect(() => setFromRequests(new URLSearchParams(window.location.search).get("from") === "requests"), []);
  return (
    <Link href={fromRequests ? "/admin/connections" : href} className="dash-link text-sm">
      <Icon name="arrow" className="h-4 w-4 rotate-180" /> {fromRequests ? "Connection Requests" : label}
    </Link>
  );
}

/** The documents they sent with their request, each opens in the viewer. */
export function DocumentsBox({ docs, name }: { docs: BusinessDocRow[]; name: string }) {
  const sent = docs.filter((d) => d.document).length;
  return (
    <section aria-label="Documents" className="dash-card p-5">
      <div className="mb-2 flex items-center gap-3">
        <IconTile icon="file" tone="blue" size="sm" />
        <h2 className="text-sm font-[650] text-[#00295c]">Documents ({sent} of {docs.length})</h2>
      </div>
      {docs.length === 0 ? <p className="py-2 text-sm text-slate-500">No documents.</p> : <DocumentList docs={docs} name={name} />}
    </section>
  );
}
