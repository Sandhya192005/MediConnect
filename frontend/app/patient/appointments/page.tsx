"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import AppointmentList from "@/components/AppointmentList";
import ExternalAppointmentList from "@/components/ExternalAppointmentList";
import RequestList from "@/components/RequestList";
import Icon from "@/components/Icons";
import PageHeader from "@/components/PageHeader";
import RoleGuard from "@/components/RoleGuard";
import TodayVisit from "@/components/TodayVisit";

function BookedBanner() {
  const booked = useSearchParams().get("booked");
  return booked ? (
    <p className="mb-4 flex items-start gap-2 rounded-xl border border-teal-200 bg-teal-50 p-4 text-sm text-teal-900"><Icon name="check" className="mt-0.5 h-4 w-4 shrink-0" />Your booking is received and your time is held. We&apos;ll tell you as soon as it&apos;s confirmed, and remind you 24 hours and 1 hour before.</p>
  ) : null;
}

export default function PatientAppointmentsPage() {
  return (
    <RoleGuard role="patient">
      <div className="mb-6">
        <PageHeader icon="calendar" title="My Appointments" subtitle="Your MediConnect bookings, requests and visits booked directly with hospitals.">
          <Link href="/doctors" className="btn-solid"><Icon name="search" className="h-4 w-4" /> Book new</Link>
        </PageHeader>
      </div>
      <Suspense>
        <BookedBanner />
      </Suspense>
      <div className="mb-6">
        <TodayVisit />
      </div>
      {/* Three matching panels (owner request 2026-12-23: a professional page). */}
      <div className="space-y-6">
        <section aria-label="MediConnect bookings" className="dash-card p-5">
          <div className="mb-4">
            <h2 className="text-base font-[650] text-[#00295c]">MediConnect bookings</h2>
            <p className="text-sm text-slate-500">Appointments you booked on MediConnect, with reminders, the queue and directions.</p>
          </div>
          <AppointmentList viewer="patient" />
        </section>
        <RequestList />
        <ExternalAppointmentList />
      </div>
    </RoleGuard>
  );
}
