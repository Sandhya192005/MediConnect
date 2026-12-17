"use client";

import { ConnectRequestsPage } from "@/components/ConnectRequests";
import { HospitalConnectRequests } from "@/components/HospitalConnectRequests";

export default function ConnectHospitalsPage() {
  return (
    <ConnectRequestsPage title="Connect Hospitals" icon="hospital" prefix="hospital-request"
                         subtitle="Hospitals that signed up and want patients to find and book them. Open their documents and check they are real before approving.">
      {(p) => <HospitalConnectRequests {...p} />}
    </ConnectRequestsPage>
  );
}
