"use client";

import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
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
import DashboardShell, { EmptyState, IconTile, Panel, SkeletonRows, StatCard } from "./DashboardShell";
import Icon from "./Icons";
import PageHeader from "./PageHeader";
import RoleGuard from "./RoleGuard";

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
      { icon: "pill", label: "Medicines & shelves", step: "Step 6", text: "Stock by batch and expiry, and each medicine's rack, row and column." },
      { icon: "rupee", label: "Sales & bills", step: "Step 7", text: "Counter sales that take stock off the shelf, with expiry alerts." },
      { icon: "file", label: "Prescriptions", step: "Step 8", text: "Open a patient's prescriptions by patient ID and mark medicines given." },
    ],
  },
};

const cap = (w: string) => w[0].toUpperCase() + w.slice(1);

/* ---------- Dashboard ---------- */

export function ProviderDashboard({ kind }: { kind: ProviderKind }) {
  const w = WORDS[kind];
  const [data, setData] = useState<ProviderOverview | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api<ProviderOverview>("/api/provider/overview/").then(setData).catch((e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);

  return (
    <DashboardShell role={kind} heading={`${cap(w.one)} dashboard`} subtitle={`Run your ${w.one} on MediConnect.`} wave={false}>
      {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
      <ConnectProvider kind={kind} onChange={load} />
      {data === null ? (
        !error && <SkeletonRows rows={3} />
      ) : (
        <>
          {data.reports && (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard icon="flask" tone="orange" label="Test orders to do" value={data.reports.orders_open}
                        link={{ href: "/lab/orders", label: "Open test orders" }} />
              <StatCard icon="pin" tone="teal" label="Home visits today" value={data.reports.home_today}
                        link={{ href: "/lab/home", label: "See home visits" }} />
              <StatCard icon="file" tone="rose" label="Reports uploaded this month" value={data.reports.this_month}
                        link={{ href: "/lab/reports", label: "Upload a report" }} />
              <StatCard icon="folder" tone="blue" label="Reports in total" value={data.reports.total}
                        detail="Your lab's copies (deleted ones not counted)" />
              <StatCard icon="user" tone="teal" label="Patients served" value={data.reports.patients}
                        detail="Patients with a report from your lab" />
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <StatCard icon="users" label="Employees working now" value={data.staff.active}
                      detail={data.staff.left ? `${data.staff.left} have left` : undefined}
                      link={{ href: `/${kind}/staff`, label: "Manage employees" }} />
            <StatCard icon="rupee" tone="indigo" label="Monthly salaries" value={fmtRupees(data.staff.monthly_salary)}
                      detail="Of the employees working now" />
            <StatCard icon={data.connected ? "check" : w.icon} tone={data.connected ? "teal" : "orange"} label="On MediConnect"
                      value={data.connected ? "Connected" : "Not yet"}
                      detail={data.connected ? `Since ${fmtDate(data.provider.approved_at!)}` : "Patients can't find you yet"}
                      link={{ href: `/${kind}/profile`, label: `${cap(w.one)} profile` }} />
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
function ConnectProvider({ kind, onChange }: { kind: ProviderKind; onChange: () => void }) {
  const w = WORDS[kind];
  const [c, setC] = useState<ProviderConnection | null>(null);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ address: "", phone: "", message: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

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

  const req = c.request;
  const pending = req?.status === "pending";
  const declined = req?.status === "declined";
  const disconnected = req?.status === "disconnected";
  const label = "block text-sm font-medium text-slate-700";

  return (
    <section aria-label="Connection" className="dash-card p-5">
      <div className="flex flex-wrap items-center gap-4">
        <IconTile icon={w.icon} tone={pending ? "orange" : "indigo"} />
        <div className="min-w-0 flex-1">
          <p className="font-[650] text-[#00295c]">
            {pending ? `Waiting for MediConnect to connect your ${w.one}`
              : disconnected ? "Disconnected from MediConnect" : "Not connected to MediConnect yet"}
          </p>
          <p className="text-sm text-slate-500">
            {pending
              ? `You asked on ${fmtDate(req!.created_at)}. You'll get a notification when MediConnect answers.`
              : kind === "lab"
                ? "You can manage employees and upload patients' reports now. Connect your lab so patients can find it."
                : `You can manage your employees now. Connect your ${w.one} so patients can find it.`}
          </p>
          {(declined || disconnected) && (
            <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <span className="font-[650]">{disconnected ? "Disconnected" : "Declined"} on {fmtDate(req!.decided_at ?? req!.created_at)}:</span> {req!.admin_note}
            </p>
          )}
        </div>
        {!pending && !open && (
          <button onClick={() => setOpen(true)} className="btn-solid rounded-xl px-4 py-2.5">
            <Icon name="arrow" className="h-4 w-4" /> {declined || disconnected ? "Ask again" : "Request connection"}
          </button>
        )}
      </div>

      {open && (
        <form onSubmit={send} className="mt-5 grid gap-3 border-t border-slate-100 pt-5 sm:grid-cols-2">
          <p className="text-sm text-slate-600 sm:col-span-2">
            Patients will see this address and phone once your {w.one} is connected. MediConnect checks them first.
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
          {error && <p role="alert" className="text-sm text-red-600 sm:col-span-2">{error}</p>}
          <div className="flex gap-2 sm:col-span-2">
            <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy}>{busy ? "Sending…" : "Send request"}</button>
            <button type="button" onClick={() => setOpen(false)} className="btn-ghost px-4 py-2.5">Cancel</button>
          </div>
        </form>
      )}
    </section>
  );
}

/* ---------- Profile ---------- */

export function ProviderProfilePage({ kind }: { kind: ProviderKind }) {
  const w = WORDS[kind];
  const { refresh } = useAuth();
  const [p, setP] = useState<Provider | null>(null);
  const [hospitals, setHospitals] = useState<Hospital[]>([]);
  const [f, setF] = useState({ name: "", phone: "", address: "", city: "", hospital: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api<Provider>("/api/provider/profile/")
      .then((d) => {
        setP(d);
        setF({ name: d.name, phone: d.phone, address: d.address, city: d.city, hospital: d.hospital ? String(d.hospital) : "" });
      })
      .catch((e) => setError(errorMessage(e)));
    api<Hospital[]>("/api/hospitals/").then(setHospitals).catch(() => {}); // connected hospitals only
  }, []);

  const set = (key: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setSaved(false);
    setF({ ...f, [key]: e.target.value });
  };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const d = await api<Provider>("/api/provider/profile/", {
        method: "PATCH",
        body: JSON.stringify({ ...f, hospital: f.hospital ? Number(f.hospital) : null }),
      });
      setP(d);
      setSaved(true);
      await refresh(); // the top bar shows the (possibly new) name
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const label = "block text-sm font-medium text-slate-700";
  return (
    <RoleGuard role={kind}>
      <PageHeader icon={w.icon} title={`${cap(w.one)} profile`}
                  subtitle={`Your ${w.one}'s details. Patients see them once your ${w.one} is connected with MediConnect.`} />
      <div className="mt-6 max-w-2xl">
        {p === null ? (
          error ? <p role="alert" className="text-sm text-red-600">{error}</p> : <SkeletonRows rows={4} />
        ) : (
          <form onSubmit={save} className="dash-card grid gap-4 p-5 sm:grid-cols-2">
            <label className={`${label} sm:col-span-2`}>
              {cap(w.one)} name
              <input className="input mt-1" required minLength={3} maxLength={200} value={f.name} onChange={set("name")} />
            </label>
            <label className={label}>
              Phone
              <input className="input mt-1" type="tel" maxLength={30} value={f.phone} onChange={set("phone")} />
            </label>
            <label className={label}>
              City
              <input className="input mt-1" required maxLength={100} value={f.city} onChange={set("city")} />
            </label>
            <label className={`${label} sm:col-span-2`}>
              Address
              <input className="input mt-1" maxLength={300} placeholder="Street, area" value={f.address} onChange={set("address")} />
            </label>
            <label className={`${label} sm:col-span-2`}>
              Belongs to a hospital <span className="font-normal text-slate-400">(optional)</span>
              <select className="input mt-1" value={f.hospital} onChange={set("hospital")}>
                <option value="">No, it&apos;s independent</option>
                {hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}, {h.city}</option>)}
              </select>
              <span className="mt-1 block text-xs font-normal text-slate-500">Only hospitals connected with MediConnect are listed.</span>
            </label>
            <p className="text-xs text-slate-500 sm:col-span-2">
              Login email: <span className="font-[650] text-slate-700">{p.email}</span> · Status:{" "}
              <span className="font-[650] text-slate-700">{p.is_approved ? "Connected with MediConnect" : "Not connected yet"}</span>
            </p>
            {error && <p role="alert" className="text-sm text-red-600 sm:col-span-2">{error}</p>}
            {saved && <p role="status" className="text-sm text-emerald-700 sm:col-span-2">Saved.</p>}
            <div className="sm:col-span-2">
              <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy}>{busy ? "Saving…" : "Save changes"}</button>
            </div>
          </form>
        )}
      </div>
    </RoleGuard>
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
