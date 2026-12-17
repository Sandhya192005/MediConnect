"use client";

import { ConnectRequestsPage } from "@/components/ConnectRequests";
import { DoctorRequests } from "@/components/DoctorRequests";

export default function ConnectDoctorsPage() {
  return (
    <ConnectRequestsPage title="Connect Doctors" icon="stethoscope" prefix="doctor-request"
                         subtitle="Doctors who want to connect with MediConnect. Open their medical council registration, degree and photo ID and check they are real before approving. Until then patients can't book them and they can't open patients' records.">
      {(p) => <DoctorRequests {...p} />}
    </ConnectRequestsPage>
  );
}
