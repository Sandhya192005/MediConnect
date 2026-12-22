"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";
import type { PinPoint } from "./PinPicker";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { directionsUrl } from "@/lib/directions";
import { greetingFor } from "@/lib/greeting";
import {
  fmtDate,
  fmtRupees,
  isoDate,
  type Hospital,
  type Provider,
  type ProviderConnection,
  type ProviderKind,
  type ProviderOverview,
  type ProviderStaffMember,
} from "@/lib/types";
import { DocumentUploads } from "./BusinessDocuments";
import DashboardShell, { EmptyState, IconTile, Panel, SkeletonRows, StatCard } from "./DashboardShell";
import Icon from "./Icons";
import { LabDashboardBlocks } from "./LabBills";
import { PharmacyDashboardBlocks } from "./Pharmacy";
import PageHeader from "./PageHeader";
import RoleGuard from "./RoleGuard";
import ProfilePhotoCard from "./ProfilePhotoCard";
import EmployeeDocuments from "./EmployeeDocuments";

/**
 * Lab and pharmacy accounts (owner request 2026-11-30, Step 1): dashboard, connection with MediConnect,
 * profile and employees. Both kinds share these pages; `kind` only changes words, icons and the "Soon" cards.
 */
const WORDS: Record<ProviderKind, { one: string; icon: string; soon: { icon: string; label: string; step: string; text: string }[] }> = {
  lab: {
    one: "lab",
    icon: "flask",
    soon: [
    ],
  },
  pharmacy: {
    one: "pharmacy",
    icon: "pill",
    soon: [
    ],
  },
};

const cap = (w: string) => w[0].toUpperCase() + w.slice(1);

const HospitalMap = dynamic(() => import("./HospitalMap"), {
  ssr: false,
  loading: () => <div className="h-[240px] animate-pulse rounded-xl bg-slate-100" />,
});

const PinPicker = dynamic(() => import("./PinPicker"), {
  ssr: false,
  loading: () => <div className="h-[280px] animate-pulse rounded-xl bg-slate-100" />,
});

/* ---------- Dashboard ---------- */

export function ProviderDashboard({ kind }: { kind: ProviderKind }) {
  const w = WORDS[kind];
  const { user } = useAuth();
  const [data, setData] = useState<ProviderOverview | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api<ProviderOverview>("/api/provider/overview/").then(setData).catch((e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);

  return (
    // The same greeting and 👋 as every other role (owner request 2026-12-01): "Good morning, City Diagnostics! 👋".
    <DashboardShell role={kind} heading={`${cap(w.one)} Dashboard`} greeting={greetingFor(user)} subtitle={`Run your ${w.one} on MediConnect.`}>
      {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
      <ConnectProvider kind={kind} onChange={load} />
      {data === null ? (
        !error && <SkeletonRows rows={3} />
      ) : (
        <>
          {kind === "lab" && <LabDashboardBlocks />}
          {kind === "pharmacy" && <PharmacyDashboardBlocks />}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <StatCard icon="users" label="Employees working now" value={data.staff.active}
                      detail={data.staff.left ? `${data.staff.left} have left` : undefined}
                      link={{ href: `/${kind}/staff`, label: "Manage employees" }} />
            <StatCard icon="rupee" tone="indigo" label="Monthly salaries" value={fmtRupees(data.staff.monthly_salary)}
                      detail="Of the employees working now" />
            <StatCard icon={data.connected ? "check" : w.icon} tone={data.connected ? "teal" : "orange"} label="On MediConnect"
                      value={data.connected ? "Connected" : "Not yet"}
                      detail={data.connected ? `Since ${fmtDate(data.provider.approved_at!)}` : "Patients can't find you yet"}
                      link={{ href: `/${kind}/profile`, label: `${cap(w.one)} Profile` }} />
          </div>
          <Panel title="Employees by role">
            {data.staff.active === 0 ? (
              <EmptyState icon="users" title="No employees added yet" text={'Use "Add employee" on the Employees page.'} />
            ) : (
              <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {data.staff.by_kind.filter((k) => k.count > 0).map((k) => (
                  <li key={k.kind} className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3 text-sm">
                    <span className="text-slate-600">{k.label}</span>
                    <span className="font-[650] text-[#00295c]">{k.count}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          {w.soon.length > 0 && <div className={`grid gap-4 ${w.soon.length === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
            {w.soon.map((s) => <StatCard key={s.label} icon={s.icon} tone="blue" label={s.label} soon={s.step} detail={s.text} />)}
          </div>}
        </>
      )}
    </DashboardShell>
  );
}

/** While not connected: ask MediConnect to connect, then follow the request (same flow as ConnectHospital). */
export function ConnectProvider({ kind, onChange }: { kind: ProviderKind; onChange: () => void }) {
  const w = WORDS[kind];
  const [c, setC] = useState<ProviderConnection | null>(null);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ address: "", phone: "", message: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [missing, setMissing] = useState<string[]>([]); // required documents not uploaded yet (2026-12-04)

  useEffect(() => {
    let stale = false;
    api<ProviderConnection>("/api/provider/connection/")
      .then((d) => {
        if (stale) return;
        setC(d);
        setF({ address: d.provider.address, phone: d.provider.phone, message: "" });
      })
      .catch((e) => !stale && setError(errorMessage(e)));
    return () => {
      stale = true;
    };
  }, []);

  if (!c || c.connected) return error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null;

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (missing.length) return setError(`Upload these documents first: ${missing.join(", ")}.`);
    setBusy(true);
    setError("");
    try {
      await api("/api/provider/connection/", { method: "POST", body: JSON.stringify(f) });
      setC(await api<ProviderConnection>("/api/provider/connection/"));
      setOpen(false);
      onChange();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    // Take back a waiting request (owner request 2026-12-17; also in Settings).
    setBusy(true);
    setError("");
    try {
      await api("/api/provider/connection/withdraw/", { method: "POST" });
      setC(await api<ProviderConnection>("/api/provider/connection/"));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const req = c.request;
  const pending = req?.status === "pending";
  const left = req?.status === "left"; // the business left MediConnect itself, from Settings
  const declined = req?.status === "declined";
  const changes = req?.status === "changes"; // MediConnect asked for changes to the documents (2026-12-04)
  const disconnected = req?.status === "disconnected";
  const label = "block text-sm font-medium text-slate-700";

  return (
    <section aria-label="Connection" className="dash-card p-5">
      <div className="flex flex-wrap items-center gap-4">
        <IconTile icon={w.icon} tone={pending ? "orange" : "indigo"} />
        <div className="min-w-0 flex-1">
          <p className="font-[650] text-[#00295c]">
            {pending ? `Waiting for MediConnect to connect your ${w.one}`
              : disconnected ? "Disconnected from MediConnect" : left ? "You left MediConnect" : "Not connected to MediConnect yet"}
          </p>
          <p className="text-sm text-slate-500">
            {pending
              ? `You asked on ${fmtDate(req!.created_at)}. You'll get a notification when MediConnect answers.`
              : kind === "lab"
                ? "You can manage employees and upload patients' reports now. Connect your lab so patients can find it."
                : "You can manage medicines, stock, sales and employees now. Connect your pharmacy so patients can find it."}
          </p>
          {(declined || disconnected || changes) && (
            <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <span className="font-[650]">
                {changes ? "MediConnect asked for changes" : disconnected ? "Disconnected" : "Declined"} on {fmtDate(req!.decided_at ?? req!.created_at)}:
              </span>{" "}{req!.admin_note}
            </p>
          )}
        </div>
        {pending && (
          <button onClick={withdraw} disabled={busy} className="btn-outline rounded-xl px-4 py-2.5">{busy ? "Withdrawing…" : "Withdraw request"}</button>
        )}
        {!pending && !open && (
          <button onClick={() => setOpen(true)} className="btn-solid rounded-xl px-4 py-2.5">
            <Icon name="arrow" className="h-4 w-4" /> {changes ? "Fix and send again" : declined || disconnected || left ? "Ask again" : "Request connection"}
          </button>
        )}
      </div>

      {open && (
        <form onSubmit={send} className="mt-5 grid gap-3 border-t border-slate-100 pt-5 sm:grid-cols-2">
          <p className="text-sm text-slate-600 sm:col-span-2">
            Patients will see this address and phone once your {w.one} is connected. MediConnect checks them, and your documents, first.
          </p>
          <label className={`${label} sm:col-span-2`}>
            {cap(w.one)} address
            <input className="input mt-1" required minLength={5} maxLength={300} placeholder="Street, area"
                   value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} />
          </label>
          <label className={label}>
            {cap(w.one)} phone
            <input className="input mt-1" type="tel" required maxLength={30} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
          </label>
          <label className={label}>
            Message to MediConnect <span className="font-normal text-slate-400">(optional)</span>
            <input className="input mt-1" maxLength={500}
                   placeholder={kind === "lab" ? "e.g. NABL accredited, open 7 days" : "e.g. Drug licence no. and opening hours"}
                   value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} />
          </label>
          <div className="sm:col-span-2">
            <DocumentUploads onMissing={setMissing} />
          </div>
          {error && <p role="alert" className="text-sm text-red-600 sm:col-span-2">{error}</p>}
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy}>{busy ? "Sending…" : changes ? "Send again" : "Send request"}</button>
            <button type="button" onClick={() => setOpen(false)} className="btn-ghost px-4 py-2.5">Cancel</button>
          </div>
        </form>
      )}
    </section>
  );
}

/* ---------- Profile ---------- */

/**
 * The profile opens read-only, like the hospital's professional profile (owner request 2026-11-30): a header card
 * with the name, the connection badge, the address, three real numbers and "Edit profile"; then Contact, Address
 * and Location. "Edit profile" opens the form; saving goes back to the profile.
 */
export function ProviderProfilePage({ kind }: { kind: ProviderKind }) {
  const [p, setP] = useState<Provider | null>(null);
  const [editing, setEditing] = useState(false);
  const [flash, setFlash] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api<Provider>("/api/provider/profile/").then(setP).catch((e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);

  return (
    <RoleGuard role={kind}>
      {!p ? (
        error ? <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p> : <SkeletonRows rows={6} />
      ) : editing ? (
        <>
          {/* The photo / logo is changed while editing the profile (owner request 2026-12-22). */}
          <div className="mb-4"><ProfilePhotoCard /></div>
          <ProfileEditor kind={kind} initial={p} onCancel={() => setEditing(false)}
                         onSaved={(x) => { setP(x); setEditing(false); setFlash(x.is_approved ? "Saved. Patients see the new details now." : "Saved."); }} />
        </>
      ) : (
        <ProfileView kind={kind} p={p} flash={flash} onEdit={() => { setFlash(""); setEditing(true); }} />
      )}
    </RoleGuard>
  );
}

/** Three real numbers for the header card: tests offered (lab) or medicines stocked (pharmacy), employees, map pin. */
function useProfileFacts(kind: ProviderKind) {
  const [facts, setFacts] = useState<{ offered: number | null; staff: number | null }>({ offered: null, staff: null });
  useEffect(() => {
    api<ProviderOverview>("/api/provider/overview/").then((o) => setFacts((f) => ({ ...f, staff: o.staff.active }))).catch(() => {});
    if (kind === "lab") {
      api<{ id: number }[]>("/api/lab/tests/?active=1").then((t) => setFacts((f) => ({ ...f, offered: t.length }))).catch(() => {});
    } else {
      api<{ medicines: number }>("/api/pharmacy/dashboard/").then((d) => setFacts((f) => ({ ...f, offered: d.medicines }))).catch(() => {});
    }
  }, [kind]);
  return facts;
}

function ProfileView({ kind, p, flash, onEdit }: { kind: ProviderKind; p: Provider; flash: string; onEdit: () => void }) {
  const w = WORDS[kind];
  const facts = useProfileFacts(kind);
  const hasPin = p.latitude != null && p.longitude != null;
  const where = [p.address, p.city].filter(Boolean).join(", ");
  const n = (v: number | null) => (v === null ? "…" : String(v));
  return (
    <div className="space-y-6">
      <div>
        <h1 className="page-title">{cap(w.one)} Profile</h1>
        <p className="page-subtitle text-sm">What patients see about your {w.one} on MediConnect.</p>
      </div>
      {flash && <p role="status" className="rounded-xl bg-green-50 px-4 py-2 text-sm text-green-800">{flash}</p>}

      {/* ---- Header card ---- */}
      <section aria-label={cap(w.one)} className="dash-card overflow-hidden">
        <div className="flex flex-col gap-5 p-6 sm:flex-row sm:items-center">
          <span aria-hidden="true" className="flex h-20 w-20 shrink-0 items-center justify-center rounded-2xl bg-[#00295c] text-white">
            <Icon name={w.icon} className="h-10 w-10" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-bold text-[#00295c]">{p.name}</h2>
              {p.is_approved ? (
                <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-[650] text-emerald-700 ring-1 ring-emerald-200">Connected to MediConnect</span>
              ) : (
                <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-[650] text-amber-800 ring-1 ring-amber-200">Not connected yet</span>
              )}
            </div>
            <p className="mt-1 flex items-start gap-1.5 text-sm text-slate-600">
              <Icon name="pin" className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" /> {where || "Address not added"}
            </p>
            {p.hospital_name && (
              <p className="mt-1 flex items-center gap-1.5 text-sm text-slate-600">
                <Icon name="hospital" className="h-4 w-4 shrink-0 text-slate-400" /> Part of {p.hospital_name}
              </p>
            )}
          </div>
          <button type="button" onClick={onEdit} className="btn-solid rounded-xl px-4 py-2 text-sm">
            <Icon name="pencil" className="h-4 w-4" /> Edit profile
          </button>
        </div>
        <dl className="grid grid-cols-3 divide-x divide-slate-100 border-t border-slate-100 text-center">
          <Fact label={kind === "lab" ? "Tests offered" : "Medicines stocked"} value={n(facts.offered)} />
          <Fact label="Employees" value={n(facts.staff)} />
          <Fact label="Map pin" value={hasPin ? "Set" : "Not set"} />
        </dl>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Contact" icon="phone">
          <Row k="Phone" v={p.phone} />
          <Row k="Login email" v={p.email} />
          <Row k="On MediConnect" v={p.is_approved && p.approved_at ? `Connected since ${fmtDate(p.approved_at)}` : "Not connected yet"} />
        </Section>
        <Section title="Address" icon="pin">
          <Row k="Street / area" v={p.address} />
          <Row k="City" v={p.city} />
          <Row k="Belongs to" v={p.hospital_name ?? `Independent ${w.one}`} />
        </Section>
      </div>

      <Section title="Location" icon="map">
        {hasPin ? (
          <div className="space-y-2 py-1">
            <div className="overflow-hidden rounded-xl">
              <HospitalMap hospitals={[{ id: p.id, name: p.name, address: p.address, city: p.city, latitude: p.latitude, longitude: p.longitude,
                                         location_verified: p.location_verified }]} viewHref={null} height={240} />
            </div>
            <a href={directionsUrl(p.name, p)} target="_blank" rel="noopener noreferrer" className="dash-link text-sm">
              <Icon name="arrow" className="h-4 w-4 -rotate-45" /> Get directions (what patients see)
            </a>
          </div>
        ) : (
          <p className="py-1 text-sm text-slate-400">
            No pin yet: {kind === "pharmacy" ? "patients searching for a medicine near them can't find you." : "patients can't find you on the map."} Use Edit profile to place it.
          </p>
        )}
      </Section>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="px-2 py-4">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="mt-0.5 text-lg font-bold text-[#00295c]">{value}</dd>
    </div>
  );
}

function Section({ title, icon, children }: { title: string; icon: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="dash-card p-5">
      <div className="mb-2 flex items-center gap-3">
        <IconTile icon={icon} tone="blue" size="sm" />
        <h2 className="text-sm font-[650] text-[#00295c]">{title}</h2>
      </div>
      <dl className="divide-y divide-slate-100">{children}</dl>
    </section>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-4 py-2.5 text-sm">
      <dt className="text-slate-500">{k}</dt>
      <dd className="min-w-0 break-words text-[#00295c]">{v || <span className="text-slate-400">Not added</span>}</dd>
    </div>
  );
}

/** The edit form (details and map pin). Saving goes back to the profile. */
function ProfileEditor({ kind, initial, onCancel, onSaved }: { kind: ProviderKind; initial: Provider; onCancel: () => void; onSaved: (p: Provider) => void }) {
  const w = WORDS[kind];
  const { refresh } = useAuth();
  const p = initial;
  const [hospitals, setHospitals] = useState<Hospital[]>([]);
  const [f, setF] = useState({ name: p.name, phone: p.phone, address: p.address, city: p.city, hospital: p.hospital ? String(p.hospital) : "" });
  const [pin, setPin] = useState<PinPoint | null>(p.latitude != null && p.longitude != null ? { lat: p.latitude, lng: p.longitude } : null);
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api<Hospital[]>("/api/hospitals/").then(setHospitals).catch(() => {}); // connected hospitals only
  }, []);

  const set = (key: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [key]: e.target.value });

  function locateMe() {
    setError("");
    if (!navigator.geolocation) return setError("This browser can't share its location. Click the map instead.");
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => { setLocating(false); setPin({ lat: pos.coords.latitude, lng: pos.coords.longitude }); },
      () => { setLocating(false); setError(`Couldn't get your location. Click your ${w.one} on the map instead.`); },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const x = await api<Provider>("/api/provider/profile/", {
        method: "PATCH",
        body: JSON.stringify({ ...f, hospital: f.hospital ? Number(f.hospital) : null,
                               latitude: pin ? Number(pin.lat.toFixed(6)) : null, longitude: pin ? Number(pin.lng.toFixed(6)) : null }),
      });
      if (x.name !== p.name) await refresh(); // the account's name follows the business's name
      onSaved(x);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const label = "block text-sm font-medium text-slate-700";
  return (
    <form onSubmit={save} className="space-y-6" aria-label={`Edit ${w.one} profile`}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title">Edit {cap(w.one)} Profile</h1>
          <p className="page-subtitle text-sm">
            {p.is_approved
              ? `Your ${w.one} is connected: patients see these details as soon as you save.`
              : `Patients will see these details once your ${w.one} is connected with MediConnect.`}
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={onCancel} className="rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm text-slate-700 hover:bg-slate-50">Cancel</button>
          <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy}>{busy ? "Saving…" : "Save changes"}</button>
        </div>
      </div>
      {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}

      <Panel title="Details">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className={`${label} sm:col-span-2`}>{cap(w.one)} name
            <input className="input mt-1" required minLength={3} maxLength={200} value={f.name} onChange={set("name")} />
          </label>
          <label className={`${label} sm:col-span-2`}>Address
            <input className="input mt-1" maxLength={300} required={p.is_approved} placeholder="Street, area" value={f.address} onChange={set("address")} />
          </label>
          <label className={label}>City
            <input className="input mt-1" required maxLength={100} value={f.city} onChange={set("city")} />
          </label>
          <label className={label}>Phone
            <input className="input mt-1" type="tel" maxLength={30} required={p.is_approved} value={f.phone} onChange={set("phone")} />
          </label>
          <label className={`${label} sm:col-span-2`}>
            Belongs to a hospital <span className="font-normal text-slate-400">(optional)</span>
            <select className="input mt-1" value={f.hospital} onChange={set("hospital")}>
              <option value="">No, it&apos;s independent</option>
              {hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}, {h.city}</option>)}
            </select>
            <span className="mt-1 block text-xs font-normal text-slate-500">Only hospitals connected with MediConnect are listed.</span>
          </label>
          <div className="sm:col-span-2">
            <p className={label}>{cap(w.one)} email (login)</p>
            <p className="mt-1 text-sm text-slate-600">{p.email} · to change it, contact support.</p>
          </div>
        </div>
      </Panel>

      <Panel title="Location on the map">
        <p className="-mt-2 mb-3 text-sm text-slate-600">
          Click your {w.one}&apos;s entrance on the map. Patients&apos; &ldquo;Get directions&rdquo; takes them to this exact pin
          {kind === "pharmacy" && ", and Pharmacies & Labs shows you on the map to patients near you"}.
        </p>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <button type="button" onClick={locateMe} className="btn-outline px-3 py-1.5 text-sm" disabled={locating}>
            {locating ? "Finding you…" : "Use my current location"}
          </button>
          {pin && <button type="button" onClick={() => setPin(null)} className="btn-ghost px-3 py-1.5 text-sm">Remove pin</button>}
          <span className="text-xs text-slate-500" aria-live="polite">
            {pin ? `Pin: ${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)}` : "No pin yet: patients can't find you on the map."}
          </span>
        </div>
        <div role="region" aria-label={`Map: click to place your ${w.one}'s pin`} className="overflow-hidden rounded-xl">
          <PinPicker pin={pin} onPick={setPin} />
        </div>
        <p className="mt-2 text-xs text-slate-500">Remember to press Save changes after moving the pin.</p>
      </Panel>
    </form>
  );
}

/* ---------- Employees ---------- */

type Kinds = { value: string; label: string }[];
type Status = "active" | "left" | "";

export function ProviderStaffPage({ kind }: { kind: ProviderKind }) {
  const w = WORDS[kind];
  const [kinds, setKinds] = useState<Kinds>([]);
  const [role, setRole] = useState("");
  const [status, setStatus] = useState<Status>("active");
  const [q, setQ] = useState("");
  const [items, setItems] = useState<ProviderStaffMember[] | null>(null);
  const [editing, setEditing] = useState<ProviderStaffMember | "new" | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api<Kinds>("/api/provider/staff/kinds/").then(setKinds).catch(() => {});
  }, []);

  const load = useCallback(() => {
    const params = new URLSearchParams({ ...(role && { kind: role }), ...(status && { status }), ...(q.trim() && { q: q.trim() }) });
    api<ProviderStaffMember[]>(`/api/provider/staff/?${params}`).then(setItems).catch((e) => setError(errorMessage(e)));
  }, [role, status, q]);

  useEffect(() => {
    const t = setTimeout(load, 250); // wait for typing to pause
    return () => clearTimeout(t);
  }, [load]);

  return (
    <RoleGuard role={kind}>
      <PageHeader icon="users" title="Employees"
                  subtitle={`Your ${w.one}'s employees: role, join date and salary. Only your ${w.one} can see this.`}>
        <button onClick={() => setEditing("new")} className="btn-solid rounded-xl px-4 py-2.5">
          <Icon name="user" className="h-4 w-4" /> Add employee
        </button>
      </PageHeader>
      <div className="mt-6 space-y-6">
        {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
        {editing && (
          <EmployeeForm
            member={editing === "new" ? null : editing}
            kinds={kinds}
            onClose={() => setEditing(null)}
            onSaved={() => {
              setEditing(null);
              load();
            }}
          />
        )}
        {editing && editing !== "new" && (
          // Aadhaar, PAN and degree certificate copies (owner request 2026-12-22)
          <EmployeeDocuments key={editing.id} base={`/api/provider/staff/${editing.id}/documents/`} name={editing.full_name} />
        )}
        <Panel title={`Employees${items ? ` (${items.length})` : ""}`}>
          <div className="mb-4 flex flex-col gap-2 sm:flex-row">
            <input className="input rounded-xl py-2" placeholder="Search by name" aria-label="Search employees" value={q} onChange={(e) => setQ(e.target.value)} />
            <select className="input rounded-xl py-2 sm:w-56" aria-label="Role" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="">All roles</option>
              {kinds.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
            </select>
            <select className="input rounded-xl py-2 sm:w-56" aria-label="Show" value={status} onChange={(e) => setStatus(e.target.value as Status)}>
              <option value="active">Working here now</option>
              <option value="left">Left</option>
              <option value="">Everyone</option>
            </select>
          </div>
          {items === null ? (
            <SkeletonRows rows={4} />
          ) : items.length === 0 ? (
            <EmptyState icon="users" title={q || role || status !== "active" ? "No employees match" : "No employees added yet"}
                        text={'Use "Add employee" to create the first record.'} />
          ) : (
            <ul className="divide-y divide-slate-100">
              {items.map((s) => (
                <li key={s.id} aria-label={s.full_name} className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 md:flex-row md:items-center">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <IconTile icon="user" tone="indigo" size="sm" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-[650] text-[#00295c]">{s.full_name}</p>
                      {s.qualification && <p className="truncate text-xs text-slate-500">{s.qualification}</p>}
                    </div>
                  </div>
                  <dl className="grid grid-cols-3 gap-4 text-xs md:w-[30rem]">
                    <div><dt className="text-slate-400">Role</dt>
                      <dd className="font-[650] text-[#00295c]" data-testid="staff-role">{s.kind === "other" && s.designation ? s.designation : s.kind_label}</dd></div>
                    <div><dt className="text-slate-400">Salary</dt>
                      <dd className="text-[#00295c]">{fmtRupees(s.monthly_salary)} / month</dd></div>
                    <div><dt className="text-slate-400">Status</dt>
                      <dd><span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-[650] ring-1 ${s.is_active ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : "bg-slate-100 text-slate-500 ring-slate-200"}`}>
                        {s.is_active ? "Working here" : s.left_on ? `Left ${fmtDate(s.left_on)}` : "Not started yet"}
                      </span></dd></div>
                  </dl>
                  <button onClick={() => setEditing(s)} className="btn-outline shrink-0 self-start px-3 py-1.5 text-xs md:self-auto" aria-label={`Edit ${s.full_name}`}>
                    Edit
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </RoleGuard>
  );
}

function EmployeeForm({ member, kinds, onClose, onSaved }: { member: ProviderStaffMember | null; kinds: Kinds; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    kind: member?.kind ?? "",
    full_name: member?.full_name ?? "",
    designation: member?.designation ?? "",
    qualification: member?.qualification ?? "",
    registration_no: member?.registration_no ?? "",
    phone: member?.phone ?? "",
    email: member?.email ?? "",
    join_date: member?.join_date ?? isoDate(new Date()),
    left_on: member?.left_on ?? "",
    monthly_salary: member ? String(Number(member.monthly_salary)) : "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (key: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [key]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(member ? `/api/provider/staff/${member.id}/` : "/api/provider/staff/", {
        method: member ? "PATCH" : "POST",
        body: JSON.stringify({ ...f, left_on: f.left_on || null }),
      });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!member || !window.confirm(`Delete ${member.full_name}'s record? To keep it, set a leaving date instead.`)) return;
    setBusy(true);
    try {
      await api(`/api/provider/staff/${member.id}/`, { method: "DELETE" });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  const label = "block text-sm font-medium text-slate-700";
  return (
    <form onSubmit={submit} aria-label={member ? `Edit ${member.full_name}` : "Add employee"} className="dash-card grid gap-4 p-5 sm:grid-cols-2">
      <p className="text-base font-[650] text-[#00295c] sm:col-span-2">{member ? `Edit ${member.full_name}` : "Add employee"}</p>
      <label className={label}>
        Full name
        <input className="input mt-1" required maxLength={150} value={f.full_name} onChange={set("full_name")} />
      </label>
      <label className={label}>
        Role
        <select className="input mt-1" required value={f.kind} onChange={set("kind")}>
          <option value="" disabled>Choose a role</option>
          {kinds.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
        </select>
      </label>
      <label className={label}>
        Job title {f.kind !== "other" && <span className="font-normal text-slate-400">(optional)</span>}
        <input className="input mt-1" maxLength={100} required={f.kind === "other"} placeholder="e.g. Senior lab technician" value={f.designation} onChange={set("designation")} />
      </label>
      <label className={label}>
        Qualification <span className="font-normal text-slate-400">(optional)</span>
        <input className="input mt-1" maxLength={200} placeholder="e.g. DMLT · B.Pharm" value={f.qualification} onChange={set("qualification")} />
      </label>
      <label className={label}>
        Registration number <span className="font-normal text-slate-400">(optional)</span>
        <input className="input mt-1" maxLength={50} placeholder="e.g. pharmacy council number" value={f.registration_no} onChange={set("registration_no")} />
      </label>
      <label className={label}>
        Monthly salary (₹)
        <input className="input mt-1" type="number" required min={0} step="1" value={f.monthly_salary} onChange={set("monthly_salary")} />
      </label>
      <label className={label}>
        Phone <span className="font-normal text-slate-400">(optional)</span>
        <input className="input mt-1" type="tel" maxLength={20} value={f.phone} onChange={set("phone")} />
      </label>
      <label className={label}>
        Email <span className="font-normal text-slate-400">(optional)</span>
        <input className="input mt-1" type="email" value={f.email} onChange={set("email")} />
      </label>
      <label className={label}>
        Joined on
        <input className="input mt-1" type="date" required value={f.join_date} onChange={set("join_date")} />
      </label>
      <label className={label}>
        Left on <span className="font-normal text-slate-400">(if they have left)</span>
        <input className="input mt-1" type="date" min={f.join_date} value={f.left_on} onChange={set("left_on")} />
      </label>
      {error && <p role="alert" className="text-sm text-red-600 sm:col-span-2">{error}</p>}
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy}>{busy ? "Saving…" : member ? "Save changes" : "Add employee"}</button>
        <button type="button" onClick={onClose} className="btn-ghost px-4 py-2.5">Cancel</button>
        {!member && <p className="self-center text-xs text-slate-500">Add their Aadhaar, PAN and certificates with Edit, once they&apos;re saved.</p>}
        {member && (
          <button type="button" onClick={remove} disabled={busy}
                  className="btn ml-auto border border-red-200 bg-white px-4 py-2.5 text-red-700 hover:bg-red-50">
            Delete
          </button>
        )}
      </div>
    </form>
  );
}
