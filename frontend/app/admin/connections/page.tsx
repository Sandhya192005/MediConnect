"use client";

import { ConnectRequestsPage } from "@/components/ConnectRequests";
import { DoctorRequests } from "@/components/DoctorRequests";
import { HospitalConnectRequests } from "@/components/HospitalConnectRequests";
import { ProviderRequests } from "@/components/ProviderPlatform";

/**
 * Connection Requests (platform admin only): one page for every kind that asks to connect with MediConnect
 * (owner decision 2026-12-17). Buttons Doctors · Hospitals · Pharmacies · Labs, each with a badge of how many are
 * waiting; the chosen kind's waiting requests (accepted ones are on the Connected … pages, owner request 2026-12-18).
 */
export default function ConnectionRequestsPage() {
  return (
    <ConnectRequestsPage title="Connection Requests" icon="hospital"
                         subtitle="Doctors, hospitals, pharmacies and labs that signed up and want to connect with MediConnect. Open their documents and check they are real before approving."
                         sections={[
                           { name: "doctors", label: "Doctors", render: (p) => <DoctorRequests {...p} /> },
                           { name: "hospitals", label: "Hospitals", render: (p) => <HospitalConnectRequests {...p} /> },
                           { name: "pharmacies", label: "Pharmacies", render: (p) => <ProviderRequests kind="pharmacy" {...p} /> },
                           { name: "labs", label: "Labs", render: (p) => <ProviderRequests kind="lab" {...p} /> },
                         ]} />
  );
}
