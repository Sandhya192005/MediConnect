"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useHighlight } from "@/lib/highlight";
import { fmtDateTime, fmtTime, type ExternalAppointment } from "@/lib/types";
import ExternalAppointmentForm from "./ExternalAppointmentForm";
import { DateTile } from "./AppointmentList";
import HospitalPlace from "./HospitalPlace";

/** Appointments the patient booked directly with hospitals (reminders only). */
export default function ExternalAppointmentList() {
  const [items, setItems] = useState<ExternalAppointment[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  useHighlight(items); // a notification may open one of these (#request-<id> / #booked-direct-<id>)

  const load = useCallback(() => {
    api<ExternalAppointment[]>("/api/external-appointments/?when=upcoming").then(setItems).catch((e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);

  async function remove(id: number) {
    if (!window.confirm("Remove this appointment from MediConnect? (It won't cancel it with the hospital.)")) return;
    await api(`/api/external-appointments/${id}/`, { method: "DELETE" }).catch((e) => setError(errorMessage(e)));
    load();
  }

  return (
    <section aria-label="Booked directly with hospitals" className="dash-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-[650] text-[#00295c]">
            Booked directly with hospitals{items && items.length > 0 && <span className="font-normal text-slate-400"> ({items.length})</span>}
          </h2>
          <p className="text-sm text-slate-500">Appointments you made on a hospital&apos;s website or by phone. We only send reminders.</p>
        </div>
        <button onClick={() => setAdding(!adding)} className="btn-outline px-3 py-1.5 text-sm">
          {adding ? "Close" : "+ Add one"}
        </button>
      </div>
      {adding && <div className="mt-3"><ExternalAppointmentForm onSaved={load} /></div>}
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      {items && items.length > 0 && (
        <ul className="mt-4 divide-y divide-slate-100 overflow-hidden rounded-xl ring-1 ring-slate-200">
          {items.map((e) => (
            <li key={e.id} id={`booked-direct-${e.id}`} className="flex flex-wrap items-center gap-4 bg-white px-4 py-4 sm:px-5">
              <DateTile date={new Date(e.start)} time={fmtTime(e.start)} />
              <div className="min-w-0 flex-1">
                <p className="font-[650] text-[#00295c]">
                  {e.hospital ? <Link href={`/hospitals/${e.hospital}`} className="hover:text-teal-700">{e.display_hospital}</Link> : e.display_hospital}
                  {e.doctor_name ? ` · ${e.doctor_name}` : ""}
                </p>
                <p className="text-sm text-slate-600">{fmtDateTime(e.start)}{e.booking_reference ? ` · Ref ${e.booking_reference}` : ""}</p>
                <p className="mt-1 inline-block rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{e.label}</p>
                {e.status !== "cancelled" && <HospitalPlace name={e.display_hospital} place={e.hospital_place} />}
              </div>
              <button onClick={() => remove(e.id)} className="btn-ghost px-3 py-1.5 text-sm">Remove</button>
            </li>
          ))}
        </ul>
      )}
      {items && items.length === 0 && !adding && (
        <p className="mt-4 rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-500">None yet.</p>
      )}
    </section>
  );
}
