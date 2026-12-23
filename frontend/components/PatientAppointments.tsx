"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useHighlight } from "@/lib/highlight";
import { NOTIFICATION_EVENT } from "@/lib/notifications";
import { matchesSearch } from "@/lib/search";
import { fmtDateTime, fmtTime, type Appointment, type AppointmentRequest, type ExternalAppointment } from "@/lib/types";
import { DateTile } from "./AppointmentList";
import { EmptyState, IconTile, SkeletonRows, type Tone } from "./DashboardShell";
import ExternalAppointmentForm from "./ExternalAppointmentForm";
import HospitalPlace from "./HospitalPlace";
import Icon from "./Icons";
import ListSearch from "./ListSearch";
import { Avatar } from "./PageHeader";
import StatusBadge from "./StatusBadge";

/**
 * My Appointments as one list (owner request 2026-12-23: "like My Payments", not three lists one after another).
 * Every kind together, sorted by date: MediConnect bookings (requests to hospitals without online booking are shown
 * as MediConnect bookings too, owner request 2026-12-23) and visits booked directly with a hospital. One search,
 * a Type filter with counts and Upcoming / Past.
 * Each row keeps its old actions, `id` (#appointment-…, #request-…, #booked-direct-…) and name.
 */
type Type = "booking" | "request" | "direct";
type Row =
  | { type: "booking"; key: string; at: string; a: Appointment }
  | { type: "request"; key: string; at: string; r: AppointmentRequest }
  | { type: "direct"; key: string; at: string; e: ExternalAppointment };

const TYPES: Record<Type, { label: string; plural: string; icon: string; tone: Tone; badge: string }> = {
  booking: { label: "MediConnect booking", plural: "MediConnect bookings", icon: "calendar", tone: "teal", badge: "bg-blue-50 text-[#1f4f9e] ring-blue-200" },
  // Requests are shown as MediConnect bookings (owner request 2026-12-23: no separate "Requests").
  request: { label: "MediConnect booking", plural: "MediConnect bookings", icon: "calendar", tone: "teal", badge: "bg-blue-50 text-[#1f4f9e] ring-blue-200" },
  direct: { label: "Booked directly", plural: "Booked directly", icon: "hospital", tone: "indigo", badge: "bg-indigo-50 text-indigo-700 ring-indigo-200" },
};
const REQ_STYLES: Record<AppointmentRequest["status"], string> = {
  pending: "bg-amber-50 text-amber-800 ring-1 ring-amber-200",
  confirmed: "bg-teal-50 text-teal-800 ring-1 ring-teal-200",
  declined: "bg-red-50 text-red-700 ring-1 ring-red-200",
  cancelled: "bg-slate-100 text-slate-600 ring-1 ring-slate-200",
};
const fmtDay = (iso: string) => new Date(iso + "T00:00").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
const fmtHms = (hms: string) => new Date(`2000-01-01T${hms}`).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const todayIso = () => new Date().toLocaleDateString("en-CA");
const reqDate = (r: AppointmentRequest) => (r.status === "confirmed" && r.confirmed_date ? r.confirmed_date : r.preferred_date);

export default function PatientAppointments() {
  const [when, setWhen] = useState<"upcoming" | "past">("upcoming");
  const [type, setType] = useState<"" | Type>("");
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");

  // Only the newest load may fill the list (a tab switch and live notifications can overlap).
  const latest = useRef(0);
  const load = useCallback(() => {
    const mine = ++latest.current;
    Promise.all([
      api<Appointment[]>(`/api/appointments/?when=${when}`),
      api<AppointmentRequest[]>("/api/appointment-requests/"),
      api<ExternalAppointment[]>(`/api/external-appointments/?when=${when}`),
    ]).then(([appts, reqs, ext]) => {
      if (mine !== latest.current) return;
      const today = todayIso();
      // By its date, whatever the status: a request declined for next week stays in Upcoming, so its reason is seen.
      const upcomingReq = (r: AppointmentRequest) => reqDate(r) >= today;
      const all: Row[] = [
        ...appts.map((a) => ({ type: "booking" as const, key: `appointment-${a.id}`, at: a.start, a })),
        ...reqs.filter((r) => upcomingReq(r) === (when === "upcoming"))
          .map((r) => ({ type: "request" as const, key: `request-${r.id}`, at: `${reqDate(r)}T${r.confirmed_time ?? "00:00:00"}`, r })),
        ...ext.map((e) => ({ type: "direct" as const, key: `booked-direct-${e.id}`, at: e.start, e })),
      ];
      // Upcoming: soonest first. Past: most recent first.
      all.sort((x, y) => (when === "upcoming" ? 1 : -1) * (new Date(x.at).getTime() - new Date(y.at).getTime()));
      setRows(all);
    }).catch((e) => { if (mine === latest.current) setError(errorMessage(e)); });
  }, [when]);
  useEffect(() => { setRows(null); load(); }, [load]);
  useEffect(() => {
    window.addEventListener(NOTIFICATION_EVENT, load);
    return () => window.removeEventListener(NOTIFICATION_EVENT, load);
  }, [load]);

  // A notification opened one item (#appointment-<id> …): outline it; not in Upcoming → look in Past.
  const target = useHighlight(rows);
  const searched = useRef("");
  useEffect(() => {
    if (!rows || !target || searched.current === target) return;
    if (!rows.some((r) => r.key === target) && when === "upcoming") { setType(""); setQ(""); setWhen("past"); }
    else searched.current = target;
  }, [rows, target, when]);

  async function act(path: string, method = "POST", confirm = "") {
    if (confirm && !window.confirm(confirm)) return;
    setError("");
    try {
      await api(path, { method });
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const all = useMemo(() => rows ?? [], [rows]);
  const searched2 = useMemo(() => all.filter((r) => matchesSearch(q, searchParts(r))), [all, q]);
  const kindOf = (r: Row): Type => (r.type === "direct" ? "direct" : "booking"); // requests count as MediConnect bookings
  const shown = searched2.filter((r) => !type || kindOf(r) === type);

  return (
    <section aria-label="Appointments" className="dash-card p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-[650] text-[#00295c]">
          Appointments{rows && <span className="font-normal text-slate-400"> ({q.trim() || type ? `${shown.length} of ${all.length}` : all.length})</span>}
        </h2>
        <button type="button" onClick={() => setAdding(!adding)} className="btn-outline px-3 py-1.5 text-sm">
          {adding ? "Close" : "+ Add a visit booked directly"}
        </button>
      </div>
      {adding && (
        <div className="mb-4 rounded-xl bg-slate-50 p-4 ring-1 ring-slate-100">
          <p className="mb-2 text-sm text-slate-600">An appointment you made on a hospital&apos;s website or by phone. We only send reminders.</p>
          <ExternalAppointmentForm onSaved={() => { setAdding(false); load(); }} />
        </div>
      )}

      <div className="mb-4 space-y-3">
        <ListSearch value={q} onChange={setQ} label="Search my appointments" placeholder="Search by doctor, hospital, specialty, reason or status" />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div role="group" aria-label="Type" className="flex flex-wrap gap-2">
            {([["", "All"], ["booking", TYPES.booking.plural], ["direct", TYPES.direct.plural]] as ["" | Type, string][]).map(([t, label]) => (
              <button key={label} type="button" onClick={() => setType(t)} aria-pressed={type === t} className={type === t ? "chip chip-active" : "chip"}>
                {label} ({t ? searched2.filter((r) => kindOf(r) === t).length : searched2.length})
              </button>
            ))}
          </div>
          <div role="group" aria-label="When" className="inline-flex rounded-xl bg-white p-1 shadow-sm ring-1 ring-slate-200">
            {(["upcoming", "past"] as const).map((w) => (
              <button key={w} type="button" onClick={() => setWhen(w)} aria-pressed={when === w}
                      className={`rounded-lg px-4 py-1.5 text-sm capitalize ${when === w ? "bg-teal-600 font-[650] text-white" : "text-slate-600 hover:bg-slate-100"}`}>
                {w}
              </button>
            ))}
          </div>
        </div>
      </div>

      {error && <p role="alert" className="mb-3 text-sm text-red-600">{error}</p>}
      {rows === null ? (
        <SkeletonRows rows={3} />
      ) : all.length === 0 ? (
        <EmptyState icon="calendar" title={`No ${when} appointments.`}
                    text={when === "upcoming" ? "Book a doctor with Book new, or add a visit you booked directly with a hospital." : undefined} />
      ) : shown.length === 0 ? (
        <EmptyState icon="search" title="No appointments match" text="Try another word or type, or clear the search." />
      ) : (
        <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl ring-1 ring-slate-200">
          {shown.map((row) =>
            row.type === "booking" ? <BookingRow key={row.key} a={row.a} upcoming={when === "upcoming"} act={act} />
            : row.type === "request" ? <RequestRow key={row.key} r={row.r} act={act} />
            : <DirectRow key={row.key} e={row.e} act={act} />,
          )}
        </ul>
      )}
    </section>
  );
}

function searchParts(row: Row) {
  if (row.type === "booking") {
    const a = row.a;
    return [a.doctor_name, a.specialization, a.hospital_name, a.reason, a.status, fmtDateTime(a.start), TYPES.booking.label];
  }
  if (row.type === "request") {
    const r = row.r;
    return [r.hospital_name, r.doctor_name, r.assigned_doctor_name, r.doctor_department, r.reason, r.status_label, fmtDay(reqDate(r)), TYPES.request.label];
  }
  const e = row.e;
  return [e.display_hospital, e.doctor_name, e.booking_reference, e.notes, e.label, fmtDateTime(e.start), TYPES.direct.label];
}

type Act = (path: string, method?: string, confirm?: string) => void;
const ROW = "flex flex-wrap items-center gap-4 bg-white px-4 py-4 sm:px-5";

function TypeBadge({ t }: { t: Type }) {
  return <span className={`rounded-full px-2 py-px text-[10px] font-[650] ring-1 ${TYPES[t].badge}`}>{TYPES[t].label}</span>;
}

function BookingRow({ a, upcoming, act }: { a: Appointment; upcoming: boolean; act: Act }) {
  const active = a.status === "booked" || a.status === "confirmed";
  return (
    <li id={`appointment-${a.id}`} aria-label={`${a.doctor_name}, ${fmtDateTime(a.start)}`} className={`${ROW} ${a.status === "cancelled" ? "opacity-70" : ""}`}>
      <DateTile date={new Date(a.start)} time={fmtTime(a.start)} muted={a.status === "cancelled"} />
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <Avatar name={a.doctor_name} src={a.doctor_photo_url} />
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 font-[650] text-[#00295c]">
            {a.doctor_name} <StatusBadge status={a.status} awaiting={a.awaiting_hospital} awaitingDoctor={a.awaiting_doctor} />
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-slate-600">
            <TypeBadge t="booking" /> {a.specialization} · {a.hospital_name}
          </p>
          {a.reason && <p className="text-sm text-slate-500">Reason: {a.reason}</p>}
          {a.awaiting_hospital && a.status === "booked" && (
            <p className="text-sm text-orange-800">Your time is held. The hospital will accept it and assign a doctor.</p>
          )}
          {a.awaiting_doctor && a.status === "booked" && <p className="text-sm text-amber-800">Your time is held. Waiting for the doctor to accept.</p>}
          {a.cancelled_by === "doctor" && a.cancel_reason && <p className="text-sm text-slate-600">Declined by the doctor: {a.cancel_reason}</p>}
          {a.cancelled_by === "hospital" && a.cancel_reason && <p className="text-sm text-slate-600">Declined by the hospital: {a.cancel_reason}</p>}
          {a.cancelled_by === "system" && <p className="text-sm text-slate-600">Not confirmed before the appointment time.</p>}
          {a.status === "no_show" && (
            <p className="text-sm text-rose-700">You didn&apos;t come to this visit{a.no_show_by && ` (marked by the ${a.no_show_by})`}.</p>
          )}
          {a.hospital && a.status !== "cancelled" && <HospitalPlace name={a.hospital_name ?? ""} place={a.hospital} />}
        </div>
      </div>
      {active && upcoming && (
        <button onClick={() => act(`/api/appointments/${a.id}/cancel/`, "POST", "Cancel this appointment?")}
                className="btn border border-red-200 bg-white px-3 py-1.5 text-sm text-red-700 hover:bg-red-50">Cancel</button>
      )}
    </li>
  );
}

function RequestRow({ r, act }: { r: AppointmentRequest; act: Act }) {
  const confirmed = r.status === "confirmed" && r.confirmed_date && r.confirmed_time;
  return (
    <li id={`request-${r.id}`} aria-label={`Booking at ${r.hospital_name}, ${fmtDay(reqDate(r))}`} className={ROW}>
      <DateTile date={new Date(reqDate(r) + "T00:00")} time={confirmed ? fmtHms(r.confirmed_time!) : undefined}
                muted={r.status === "declined" || r.status === "cancelled"} />
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <IconTile icon={TYPES.request.icon} tone={TYPES.request.tone} size="sm" />
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 font-[650] text-[#00295c]">
            <Link href={`/hospitals/${r.hospital}`} className="hover:text-teal-700">{r.hospital_name}</Link>
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-[650] ${REQ_STYLES[r.status]}`}>{r.status_label}</span>
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-slate-600">
            <TypeBadge t="request" />
            {confirmed
              ? <span className="font-medium text-teal-800">{fmtDay(r.confirmed_date!)} at {fmtHms(r.confirmed_time!)}
                  {r.assigned_doctor_name ? ` · ${r.assigned_doctor_name}${r.assigned_department ? ` (${r.assigned_department})` : ""}` : ""}</span>
              : <span>{fmtDay(r.preferred_date)} · {r.preferred_time}{r.doctor_name ? ` · ${r.doctor_name}` : ""}{r.doctor_department ? ` (${r.doctor_department})` : ""}</span>}
          </p>
          {r.status === "pending" && <p className="text-sm text-slate-500">Waiting for the hospital to confirm the time.</p>}
          {r.reassigned && <p className="text-sm text-slate-600">You asked for {r.doctor_name}, who isn&apos;t available, so the hospital gave you {r.assigned_doctor_name}.</p>}
          {r.admin_note && <p className="text-sm text-slate-500">{r.status === "declined" ? "Reason" : "Note"}: {r.admin_note}</p>}
          {(r.status === "pending" || r.status === "confirmed") && (
            <HospitalPlace name={r.hospital_name} place={r.hospital_place} phone={r.hospital_phone} />
          )}
        </div>
      </div>
      {r.status === "pending" && (
        <button onClick={() => act(`/api/appointment-requests/${r.id}/cancel/`, "POST", "Cancel this request?")}
                className="btn border border-red-200 bg-white px-3 py-1.5 text-sm text-red-700 hover:bg-red-50">Cancel</button>
      )}
    </li>
  );
}

function DirectRow({ e, act }: { e: ExternalAppointment; act: Act }) {
  return (
    <li id={`booked-direct-${e.id}`} aria-label={`${e.display_hospital}, ${fmtDateTime(e.start)}`} className={ROW}>
      <DateTile date={new Date(e.start)} time={fmtTime(e.start)} muted={e.status === "cancelled"} />
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <IconTile icon={TYPES.direct.icon} tone={TYPES.direct.tone} size="sm" />
        <div className="min-w-0">
          <p className="font-[650] text-[#00295c]">
            {e.hospital ? <Link href={`/hospitals/${e.hospital}`} className="hover:text-teal-700">{e.display_hospital}</Link> : e.display_hospital}
            {e.doctor_name ? ` · ${e.doctor_name}` : ""}
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-slate-600">
            <TypeBadge t="direct" /> {e.label}{e.booking_reference ? ` · Ref ${e.booking_reference}` : ""}
          </p>
          <p className="text-sm text-slate-500">We only send reminders for it.</p>
          {e.status !== "cancelled" && <HospitalPlace name={e.display_hospital} place={e.hospital_place} />}
        </div>
      </div>
      <button onClick={() => act(`/api/external-appointments/${e.id}/`, "DELETE", "Remove this appointment from MediConnect? (It won't cancel it with the hospital.)")}
              className="btn-ghost px-3 py-1.5 text-sm"><Icon name="close" className="h-3.5 w-3.5" /> Remove</button>
    </li>
  );
}
