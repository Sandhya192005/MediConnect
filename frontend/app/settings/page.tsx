"use client";

import Link from "next/link";
import { useState } from "react";
import { Panel } from "@/components/DashboardShell";
import Icon from "@/components/Icons";
import ConnectionSettings from "@/components/ConnectionSettings";
import PasswordForm from "@/components/PasswordForm";
import { Row, Section } from "@/components/PatientProfile";
import RoleGuard from "@/components/RoleGuard";
import { api, errorMessage, type User } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import ProfilePhotoCard from "@/components/ProfilePhotoCard";

/**
 * Account Settings, the same for every role (owner decision 2026-11-30, "one place for each fact"):
 * - Settings = the account only: who is signed in, the login email and the password.
 * - Profile = who you are and what others see; it is edited only on the role's profile page, which this page links to.
 * The platform admin has no profile page, so their name and phone are edited here.
 */

type ProfileLink = { kind: string; profile: string; href: string; icon: string; holds: string };
const PROFILE: Record<string, ProfileLink> = {
  patient: { kind: "Patient account", profile: "My Profile", href: "/patient/profile", icon: "user",
             holds: "Your name, phone, health details and emergency contact" },
  doctor: { kind: "Doctor account", profile: "My Profile", href: "/doctor/profile", icon: "stethoscope",
            holds: "Your name, phone, hospital and practice details" },
  hospital: { kind: "Hospital account", profile: "Hospital Profile", href: "/admin/hospital", icon: "hospital",
              holds: "The hospital's name, phone, address, departments and map pin" },
  lab: { kind: "Lab account", profile: "Lab Profile", href: "/lab/profile", icon: "flask",
         holds: "The lab's name, phone, address and map pin" },
  pharmacy: { kind: "Pharmacy account", profile: "Pharmacy Profile", href: "/pharmacy/profile", icon: "pill",
              holds: "The pharmacy's name, phone, address and map pin" },
};

export default function SettingsPage() {
  return (
    <RoleGuard>
      <AccountSettings />
    </RoleGuard>
  );
}

function AccountSettings() {
  const { user } = useAuth();
  const [changingPassword, setChangingPassword] = useState(false);
  if (!user) return null;
  const link = PROFILE[user.role];
  const name = user.provider?.name ?? user.admin_hospital?.name ?? (`${user.first_name} ${user.last_name}`.trim() || user.email);
  const kind = link?.kind ?? (user.is_platform_admin ? "MediConnect platform admin" : "Admin account");
  const connected = user.provider ? user.provider.is_approved : undefined;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="mb-2">
        <h1 className="page-title">Account Settings</h1>
        <p className="page-subtitle text-sm">
          How you sign in to MediConnect.{link && ` Your details are on ${link.profile}.`}
        </p>
      </div>
      {!link && <ProfilePhotoCard />}{/* the platform admin has no profile page; everyone else changes it on Edit profile (2026-12-22) */}

      <section aria-label="Account" className="dash-card flex flex-wrap items-center gap-4 p-5">
        <span aria-hidden="true" className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[#00295c] text-white">
          <Icon name={link?.icon ?? "shield"} className="h-7 w-7" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-lg font-bold text-[#00295c]">{name}</p>
          <p className="text-sm text-slate-500">
            {kind}
            {connected !== undefined && (connected ? " · Connected to MediConnect" : " · Not connected yet")}
            {user.patient_id && <> · Patient ID <span className="font-mono text-[#00295c]">{user.patient_id}</span></>}
          </p>
        </div>
      </section>

      <Section title="Sign-in & security">
        <div className="grid grid-cols-[8.5rem_1fr] gap-4 py-2.5 text-sm sm:grid-cols-[12rem_1fr]">
          <dt className="text-slate-500">Login email</dt>
          <dd className="min-w-0 break-words text-[#00295c]">
            {user.email}
            <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-500">
              <Icon name="lock" className="h-3 w-3" /> Contact support to change
            </span>
          </dd>
        </div>
        <div className="flex items-center justify-between gap-4 py-2.5">
          <div className="grid flex-1 grid-cols-[8.5rem_1fr] gap-4 text-sm sm:grid-cols-[12rem_1fr]">
            <dt className="text-slate-500">Password</dt>
            <dd className="tracking-widest text-[#00295c]">••••••••</dd>
          </div>
          {!changingPassword && (
            <button type="button" onClick={() => setChangingPassword(true)} className="dash-link shrink-0 text-sm">Change password</button>
          )}
        </div>
      </Section>
      {changingPassword && <PasswordForm onClose={() => setChangingPassword(false)} />}

      {link ? (
        <section aria-label="Your details" className="dash-card flex flex-wrap items-center gap-4 p-5">
          <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-50 text-teal-700">
            <Icon name={link.icon} className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-[650] text-[#00295c]">{link.holds}</p>
            <p className="text-xs text-slate-500">They&apos;re kept in one place only, {link.profile}, so nothing is ever shown twice or out of date.</p>
          </div>
          <Link href={link.href} className="btn-outline shrink-0 px-4 py-2 text-sm">Open {link.profile} <Icon name="arrow" className="h-4 w-4" /></Link>
        </section>
      ) : (
        <AdminDetails user={user} />
      )}

      {/* Request, withdraw or leave the MediConnect connection (owner request 2026-12-17). */}
      {(user.role === "hospital" || user.role === "lab" || user.role === "pharmacy" || user.role === "doctor") && <ConnectionSettings role={user.role} />}

      <p className="pt-2 text-center text-xs text-slate-400">
        Need to change the login email? <Link href="/support" className="dash-link text-xs">Contact support</Link>
      </p>
    </div>
  );
}

/** The platform admin has no profile page: their name and phone are here (shown, and edited in place). */
function AdminDetails({ user }: { user: User }) {
  const { refresh } = useAuth();
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState({ first_name: user.first_name, last_name: user.last_name, phone: user.phone });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const label = "block text-sm font-medium text-slate-700";

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/auth/me/", { method: "PATCH", body: JSON.stringify(f) });
      await refresh();
      setEditing(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!editing) {
    return (
      <Section title="Your details">
        <Row k="Full name" v={`${user.first_name} ${user.last_name}`.trim()} />
        <Row k="Phone" v={user.phone} />
        <div className="py-2.5">
          <button type="button" onClick={() => setEditing(true)} className="dash-link text-sm"><Icon name="pencil" className="h-4 w-4" /> Edit details</button>
        </div>
      </Section>
    );
  }
  return (
    <Panel title="Edit your details">
      <form onSubmit={save} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <label className={label}>First name<input className="input mt-1" required maxLength={150} value={f.first_name} onChange={(e) => setF({ ...f, first_name: e.target.value })} /></label>
          <label className={label}>Last name<input className="input mt-1" maxLength={150} value={f.last_name} onChange={(e) => setF({ ...f, last_name: e.target.value })} /></label>
          <label className={label}>Phone<input className="input mt-1" type="tel" maxLength={20} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
        </div>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex gap-3">
          <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy}>{busy ? "Saving…" : "Save changes"}</button>
          <button type="button" onClick={() => setEditing(false)} className="rounded-xl border border-slate-200 px-5 py-2.5 text-sm text-slate-700 hover:bg-slate-50">Cancel</button>
        </div>
      </form>
    </Panel>
  );
}
