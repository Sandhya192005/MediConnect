"use client";

import dynamic from "next/dynamic";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { EmptyState, IconTile, SkeletonRows } from "@/components/DashboardShell";
import Icon from "@/components/Icons";
import RoleGuard from "@/components/RoleGuard";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { directionsUrl } from "@/lib/directions";
import { fmtDate, type BusinessDocRow } from "@/lib/types";
import { BackLink, ConnectionBadge, DocumentsBox } from "@/components/RequestDetailBits";

const HospitalMap = dynamic(() => import("@/components/HospitalMap"), {
  ssr: false,
  loading: () => <div className="h-[300px] animate-pulse rounded-xl bg-slate-100" />,
});

/**
 * One connected hospital, as the platform admin sees it (owner request 2026-11-30): the details and the exact map
 * pin the hospital registered on its own profile, its departments, and real counts from its own records (doctors,
 * nurses, other staff, patients). Counts only: never salaries or staff phone numbers.
 */
type Detail = {
  id: number; name: string; email: string; phone: string; website: string; address: string; city: string; state: string;
  source: string; latitude: number | null; longitude: number | null; location_verified: boolean;
  connected: boolean; approved_at: string | null; approved_at_estimated: boolean; account_emails: string[]; departments: string[];
  staff: { doctors: number; nurses: number; other: number; other_by_role: { role: string; count: number }[] };
  doctor_accounts: number; bookable_online: number; patients: number;
  providers: { name: string; kind: string; connected: boolean }[];
  history: { status: string; message: string; note: string; asked: string; decided: string | null }[];
  documents: BusinessDocRow[]; request_status: string | null;
};

export default function ConnectedHospitalPage() {
  return (
    <RoleGuard role="admin">
      <Screen />
    </RoleGuard>
  );
}

function Screen() {
  const { user } = useAuth();
  const { id } = useParams<{ id: string }>();
  const [h, setH] = useState<Detail | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!user?.is_platform_admin) return;
    api<Detail>(`/api/platform/connected-hospitals/${id}/`).then(setH).catch((e) => setError(errorMessage(e)));
  }, [id, user?.is_platform_admin]);

  if (!user?.is_platform_admin) return <EmptyState icon="hospital" title="This page is for the MediConnect platform admin" />;
  return (
    <div className="space-y-6">
      <BackLink href="/admin/hospitals" label="Connected Hospitals" />
      {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
      {!h ? (!error && <SkeletonRows rows={6} />) : <Profile h={h} />}
    </div>
  );
}

function Profile({ h }: { h: Detail }) {
  const hasPin = h.latitude != null && h.longitude != null;
  const where = [h.address, h.city, h.state].filter(Boolean).join(", ");
  const website = h.website ? h.website.replace(/^https?:\/\//, "").replace(/\/$/, "") : "";
  const totalStaff = h.staff.doctors + h.staff.nurses + h.staff.other;
  return (
    <>
      {/* ---- Header card ---- */}
      <section aria-label="Hospital" className="dash-card overflow-hidden">
        <div className="flex flex-col gap-5 p-6 sm:flex-row sm:items-center">
          <span aria-hidden="true" className="flex h-20 w-20 shrink-0 items-center justify-center rounded-2xl bg-[#00295c] text-white">
            <Icon name="hospital" className="h-10 w-10" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold text-[#00295c]">{h.name}</h1>
              <ConnectionBadge connected={h.connected} requestStatus={h.request_status} />
            </div>
            <p className="mt-1 flex items-start gap-1.5 text-sm text-slate-600">
              <Icon name="pin" className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" /> {where || "Address not added"}
            </p>
            {h.approved_at && (
              <p className="mt-1 text-sm text-slate-500">Connected {h.approved_at_estimated ? "about " : ""}{fmtDate(h.approved_at)}</p>
            )}
          </div>
        </div>
        <dl className="grid grid-cols-2 divide-x divide-y divide-slate-100 border-t border-slate-100 text-center sm:grid-cols-4 sm:divide-y-0">
          <Fact label="Doctors" value={h.staff.doctors} />
          <Fact label="Nurses" value={h.staff.nurses} />
          <Fact label="Other staff" value={h.staff.other} />
          <Fact label="Patients" value={h.patients} />
        </dl>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Contact" icon="phone">
          <Row k="Phone" v={h.phone ? <a href={`tel:${h.phone.replace(/\s+/g, "")}`} className="dash-link">{h.phone}</a> : ""} />
          <Row k="Email" v={h.email ? <a href={`mailto:${h.email}`} className="dash-link">{h.email}</a> : ""} />
          <Row k="Website" v={website ? <a href={h.website} target="_blank" rel="noopener noreferrer" className="dash-link">{website} ↗</a> : ""} />
          <Row k="Hospital account" v={h.account_emails.join(", ")} />
        </Section>
        <Section title="Address" icon="pin">
          <Row k="Street / area" v={h.address} />
          <Row k="City" v={h.city} />
          <Row k="State" v={h.state} />
        </Section>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title={`Staff working now (${totalStaff})`} icon="users">
          <Row k="Doctors" v={String(h.staff.doctors)} />
          <Row k="Nurses" v={String(h.staff.nurses)} />
          {h.staff.other_by_role.map((r) => <Row key={r.role} k={r.role} v={String(r.count)} />)}
          {h.staff.other_by_role.length === 0 && <Row k="Other staff" v="0" />}
          <p className="py-2 text-xs text-slate-400">From the hospital&apos;s own staff records (people who have left aren&apos;t counted).</p>
        </Section>
        <Section title="On MediConnect" icon="stethoscope">
          <Row k="Doctor accounts" v={`${h.doctor_accounts} (${h.bookable_online} bookable online)`} />
          <Row k="Patients" v={`${h.patients} (visited or added by the hospital)`} />
          <Row k="Departments" v={h.departments.length ? String(h.departments.length) : ""} />
          <Row k="Labs & pharmacies" v={h.providers.length ? h.providers.map((p) => `${p.name} (${p.kind}${p.connected ? "" : ", not connected"})`).join(", ") : "None"} />
        </Section>
      </div>

      <Section title="Departments" icon="stethoscope">
        {h.departments.length === 0 ? (
          <p className="py-1 text-sm text-slate-400">No departments chosen yet.</p>
        ) : (
          <div className="flex flex-wrap gap-2 py-1">{h.departments.map((d) => <span key={d} className="chip">{d}</span>)}</div>
        )}
      </Section>

      <DocumentsBox docs={h.documents} name={h.name} />

      <Section title="Location" icon="map">
        {hasPin ? (
          <div className="space-y-2 py-1">
            <div className="overflow-hidden rounded-xl">
              <HospitalMap hospitals={[{ id: h.id, name: h.name, address: h.address, city: h.city, latitude: h.latitude, longitude: h.longitude,
                                         location_verified: h.location_verified }]} viewHref={(id) => `/hospitals/${id}`} height={300} />
            </div>
            <p className="text-sm text-slate-600">
              Pin <span className="font-mono">{h.latitude!.toFixed(6)}, {h.longitude!.toFixed(6)}</span>
              {h.location_verified ? " · set by the hospital on its profile (confirmed)" : " · approximate (not confirmed by the hospital)"}
            </p>
            <a href={directionsUrl(h.name, h)} target="_blank" rel="noopener noreferrer" className="dash-link text-sm">
              <Icon name="arrow" className="h-4 w-4 -rotate-45" /> Open in Google Maps
            </a>
          </div>
        ) : (
          <p className="py-1 text-sm text-slate-400">The hospital hasn&apos;t placed its map pin yet (Hospital Profile → Edit profile → Location).</p>
        )}
      </Section>

      {h.history.length > 0 && (
        <Section title="Connection history" icon="clock">
          {h.history.map((r, i) => (
            <div key={i} className="py-2.5 text-sm">
              <p className="text-[#00295c]"><span className="font-[650]">{r.status}</span> · asked {fmtDate(r.asked)}{r.decided && ` · decided ${fmtDate(r.decided)}`}</p>
              {r.message && <p className="text-xs text-slate-500">Hospital: &ldquo;{r.message}&rdquo;</p>}
              {r.note && <p className="text-xs text-slate-500">MediConnect: {r.note}</p>}
            </div>
          ))}
        </Section>
      )}
    </>
  );
}

function Fact({ label, value }: { label: string; value: number }) {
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
    <div className="grid grid-cols-[9rem_1fr] gap-4 py-2.5 text-sm">
      <dt className="text-slate-500">{k}</dt>
      <dd className="min-w-0 break-words text-[#00295c]">{v || <span className="text-slate-400">Not added</span>}</dd>
    </div>
  );
}
