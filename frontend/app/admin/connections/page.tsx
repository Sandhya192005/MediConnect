"use client";

import { ConnectRequestsPage } from "@/components/ConnectRequests";
import { DoctorRequests } from "@/components/DoctorRequests";
import { HospitalConnectRequests } from "@/components/HospitalConnectRequests";
import { ProviderRequests } from "@/components/ProviderPlatform";

/**
 * Connection Requests (platform admin only): one page for every kind that asks to connect with MediConnect
 * (owner decision 2026-12-17, after trying one page per kind): hospitals, pharmacies, labs and doctors, with the
 * tabs All requests / Waiting / Accepted over all four sections.
 */
export default function ConnectionRequestsPage() {
  return (
    <ConnectRequestsPage title="Connection Requests" icon="hospital"
                         subtitle="Hospitals, pharmacies, labs and doctors that signed up and want to connect with MediConnect. Open their documents and check they are real before approving.">
      {(lists) => (
        <div className="space-y-6">
          <HospitalConnectRequests {...lists("hospitals")} />
          <ProviderRequests kind="pharmacy" {...lists("pharmacies")} />
          <ProviderRequests kind="lab" {...lists("labs")} />
          <DoctorRequests {...lists("doctors")} />
        </div>
      )}
    </ConnectRequestsPage>
  );
}
