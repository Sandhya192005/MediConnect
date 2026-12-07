"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { fmtDate } from "@/lib/types";
import { EmptyState, IconTile, Panel, SkeletonRows } from "./DashboardShell";
import PageHeader from "./PageHeader";
import RoleGuard from "./RoleGuard";

/**
 * Hospital ↔ pharmacy / lab connections (owner request 2026-12-01, phase 1):
 * - the hospital's Connect Pharmacy and Connect Labs (side "hospital", one page per kind);
 * - the pharmacy's or lab's Connected Hospitals (side "provider").
 * Either side asks; the other accepts or declines with a note; the asker may withdraw; either may disconnect.
 */

type Kind = "pharmacy" | "lab";
type Side = "hospital" | "provider";
type Party = { id: number; name: string; city: string; address: string; phone: string };
export type HospitalLink = {
  id: number;
  status: "pending" | "connected" | "declined" | "cancelled" | "disconnected";
  status_label: string;
  requested_by: Side;
  incoming: boolean;
  hospital: Party;
  provider: Party & { kind: Kind; kind_label: string };
  message: string;
  decision_note: string;
  end_reason: string;
  ended_by: Side | "";
  created_at: string;
  decided_at: string | null;
  ended_at: string | null;
  can_answer: boolean;
  can_cancel: boolean;
  can_disconnect: boolean;
};
type Found = { id: number; name: string; city: string; address: string; link_status: "pending" | "connected" | null };

const ONE: Record<Kind, string> = { pharmacy: "pharmacy", lab: "lab" };
const MANY: Record<Kind, string> = { pharmacy: "pharmacies", lab: "labs" };

export function HospitalConnectPage({ kind }: { kind: Kind }) {
  return (
    <RoleGuard role="hospital">
      <PageHeader icon={kind === "pharmacy" ? "pill" : "flask"} title={kind === "pharmacy" ? "Connect Pharmacy" : "Connect Labs"}
                  subtitle={`Connect with ${MANY[kind]} on MediConnect. Once connected, you both see your patients' ${kind === "pharmacy" ? "medicine purchases on your prescriptions" : "tests your doctors recommended"}.`} />
      <Links side="hospital" kind={kind} />
    </RoleGuard>
  );
}

export function ProviderHospitalsPage({ kind }: { kind: Kind }) {
  return (
    <RoleGuard role={kind}>
      <PageHeader icon="hospital" title="Connected Hospitals"
                  subtitle={`Connect with hospitals on MediConnect. Once connected, you see the ${kind === "pharmacy" ? "purchases made on each hospital's prescriptions" : "tests each hospital's doctors recommended"}.`} />
      <Links side="provider" kind={kind} />
    </RoleGuard>
  );
}

function Links({ side, kind }: { side: Side; kind: Kind }) {
  const base = side === "hospital" ? "/api/hospital-admin/provider-links/" : "/api/provider/hospital-links/";
  const [links, setLinks] = useState<HospitalLink[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    api<HospitalLink[]>(side === "hospital" ? `${base}?kind=${kind}` : base).then(setLinks).catch((e) => setError(errorMessage(e)));
  }, [base, kind, side]);
  useEffect(load, [load]);

  const other = (l: HospitalLink) => (side === "hospital" ? l.provider : l.hospital);
  const incoming = (links ?? []).filter((l) => l.status === "pending" && l.incoming);
  const sent = (links ?? []).filter((l) => l.status === "pending" && !l.incoming);
  const connected = (links ?? []).filter((l) => l.status === "connected");
  const past = (links ?? []).filter((l) => !["pending", "connected"].includes(l.status));
  const what = side === "hospital" ? ONE[kind] : "hospital";
  // A connected link opens its details (phases 3-4).
  const details = (l: HospitalLink) => side === "hospital"
    ? `/admin/${kind === "pharmacy" ? "connect-pharmacy" : "connect-labs"}/${l.id}`
    : `/${kind}/hospitals/${l.id}`;

  return (
    <div className="mt-6 space-y-6">
      {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
      {links === null ? <SkeletonRows rows={4} /> : (
        <>
          {incoming.length > 0 && (
            <Panel title={`Requests for you (${incoming.length})`}>
              <ul className="space-y-3">
                {incoming.map((l) => <LinkRow key={l.id} link={l} who={other(l)} base={base} onChange={load} />)}
              </ul>
            </Panel>
          )}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <Panel title={`Connected (${connected.length})`}>
              {connected.length === 0 ? (
                <EmptyState icon={side === "hospital" ? (kind === "pharmacy" ? "pill" : "flask") : "hospital"} title={`No connected ${side === "hospital" ? MANY[kind] : "hospitals"} yet`}
                            text={`Find a ${what} and send a request, or accept one sent to you.`} />
              ) : (
                <ul className="space-y-3">{connected.map((l) => <LinkRow key={l.id} link={l} who={other(l)} base={base} onChange={load} href={details(l)} />)}</ul>
              )}
            </Panel>
            <FindPanel side={side} kind={kind} base={base} onSent={load} />
          </div>
          {sent.length > 0 && (
            <Panel title={`Sent requests (${sent.length})`}>
              <ul className="space-y-3">{sent.map((l) => <LinkRow key={l.id} link={l} who={other(l)} base={base} onChange={load} />)}</ul>
            </Panel>
          )}
          {past.length > 0 && (
            <Panel title={`Past (${past.length})`}>
              <ul className="space-y-3">{past.slice(0, 20).map((l) => <LinkRow key={l.id} link={l} who={other(l)} base={base} onChange={load} />)}</ul>
            </Panel>
          )}
        </>
      )}
    </div>
  );
}

function LinkRow({ link, who, base, onChange, href }: { link: HospitalLink; who: Party; base: string; onChange: () => void; href?: string }) {
  const [mode, setMode] = useState<"" | "decline" | "disconnect">("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(act: "accept" | "decline" | "cancel" | "disconnect") {
    setBusy(true);
    setError("");
    try {
      const body = act === "decline" ? { note: text } : act === "disconnect" ? { reason: text } : {};
      await api(`${base}${link.id}/${act}/`, { method: "POST", body: JSON.stringify(body) });
      setMode("");
      setText("");
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const when = link.status === "connected" ? `Connected ${fmtDate(link.decided_at ?? link.created_at)}`
    : link.status === "pending" ? `${link.incoming ? "Asked" : "Sent"} ${fmtDate(link.created_at)}`
    : `${link.status_label} ${fmtDate(link.ended_at ?? link.decided_at ?? link.created_at)}`;
  return (
    <li aria-label={who.name} className="rounded-xl border border-slate-100 p-4">
      <div className="flex flex-wrap items-start gap-3">
        <IconTile icon="hospital" size="sm" />
        <div className="min-w-0 flex-1">
          {href ? <Link href={href} className="font-[650] text-[#00295c] hover:underline">{who.name}</Link> : <p className="font-[650] text-[#00295c]">{who.name}</p>}
          <p className="text-xs text-slate-500">{[who.address, who.city].filter(Boolean).join(", ")}{who.phone && ` · ${who.phone}`}</p>
          <p className="text-xs text-slate-400" data-testid="link-status">{when}</p>
          {link.message && <p className="mt-1 text-sm text-slate-600">&ldquo;{link.message}&rdquo;</p>}
          {link.decision_note && <p className="mt-1 text-xs text-slate-500">Note: {link.decision_note}</p>}
          {link.end_reason && <p className="mt-1 text-xs text-slate-500">Reason: {link.end_reason}</p>}
        </div>
        {mode === "" && (
          <div className="flex flex-wrap gap-2">
            {link.can_answer && (
              <>
                <button onClick={() => run("accept")} disabled={busy} className="btn-solid px-4 py-2 text-sm">Accept</button>
                <button onClick={() => setMode("decline")} className="btn-outline px-4 py-2 text-sm">Decline</button>
              </>
            )}
            {link.can_cancel && <button onClick={() => run("cancel")} disabled={busy} className="btn-outline px-4 py-2 text-sm">Withdraw</button>}
            {href && <Link href={href} className="btn-solid px-3 py-1.5 text-xs" aria-label={`View ${who.name}`}>View details</Link>}
            {link.can_disconnect && (
              <button onClick={() => setMode("disconnect")} className="btn border border-red-200 bg-white px-3 py-1.5 text-xs text-red-700 hover:bg-red-50">Disconnect</button>
            )}
          </div>
        )}
      </div>
      {mode !== "" && (
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
          <input className="input flex-1" maxLength={500} autoFocus aria-label={mode === "decline" ? `Reason for declining ${who.name}` : `Reason for disconnecting ${who.name}`}
                 placeholder="Reason (they will see it)" value={text} onChange={(e) => setText(e.target.value)} />
          <button onClick={() => run(mode)} disabled={busy || !text.trim()}
                  className="btn border border-red-200 bg-red-600 px-4 py-2 text-white hover:bg-red-700">
            {mode === "decline" ? "Decline" : "Disconnect"}
          </button>
          <button onClick={() => { setMode(""); setText(""); }} className="btn-ghost px-4 py-2">Cancel</button>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
    </li>
  );
}

function FindPanel({ side, kind, base, onSent }: { side: Side; kind: Kind; base: string; onSent: () => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found[] | null>(null);
  const [asking, setAsking] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const what = side === "hospital" ? ONE[kind] : "hospital";

  const search = useCallback(() => {
    const params = new URLSearchParams({ ...(side === "hospital" && { kind }), ...(q.trim() && { q: q.trim() }) });
    api<Found[]>(`${base}directory/?${params}`).then(setFound).catch((e) => setError(errorMessage(e)));
  }, [base, kind, q, side]);
  useEffect(() => {
    const t = setTimeout(search, 250);
    return () => clearTimeout(t);
  }, [search]);

  async function send(f: Found) {
    setBusy(true);
    setError("");
    setDone("");
    try {
      await api(base, { method: "POST", body: JSON.stringify({ [side === "hospital" ? "provider" : "hospital"]: f.id, message }) });
      setDone(`Request sent to ${f.name}. They're told and can accept or decline.`);
      setAsking(null);
      setMessage("");
      search();
      onSent();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title={`Find a ${what}`}>
      <input className="input rounded-xl py-2" placeholder="Search by name or city" aria-label={`Search ${side === "hospital" ? MANY[kind] : "hospitals"}`}
             value={q} onChange={(e) => setQ(e.target.value)} />
      <p className="mt-1 text-xs text-slate-400">{side === "hospital" ? `Every ${ONE[kind]} signed up on MediConnect is listed.` : "Only hospitals connected with MediConnect are listed."}</p>
      {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
      {done && <p role="status" className="mt-3 text-sm text-teal-700">{done}</p>}
      {found === null ? <SkeletonRows rows={2} /> : found.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500">None found.</p>
      ) : (
        <ul className="mt-3 divide-y divide-slate-100">
          {found.map((f) => (
            <li key={f.id} aria-label={`Find ${f.name}`} className="py-2.5">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-[650] text-[#00295c]">{f.name}</p>
                  <p className="text-xs text-slate-500">{[f.address, f.city].filter(Boolean).join(", ")}</p>
                </div>
                {f.link_status === "connected" ? <span className="text-xs font-[650] text-emerald-700">Connected</span>
                  : f.link_status === "pending" ? <span className="text-xs font-[650] text-amber-700">Waiting for an answer</span>
                  : asking !== f.id && (
                    <button onClick={() => { setAsking(f.id); setMessage(""); setDone(""); }} className="btn-outline px-3 py-1.5 text-xs">Connect</button>
                  )}
              </div>
              {asking === f.id && (
                <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
                  <input className="input flex-1" maxLength={500} aria-label={`Message to ${f.name}`} placeholder="Message (optional)"
                         value={message} onChange={(e) => setMessage(e.target.value)} />
                  <button onClick={() => send(f)} disabled={busy} className="btn-solid px-4 py-2 text-sm">{busy ? "Sending…" : "Send request"}</button>
                  <button onClick={() => setAsking(null)} className="btn-ghost px-4 py-2 text-sm">Cancel</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
