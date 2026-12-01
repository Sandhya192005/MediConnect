"use client";

import { useParams } from "next/navigation";
import RoleGuard from "@/components/RoleGuard";
import SlipPage from "@/components/SlipPage";

/** One of the patient's pharmacy bills, printable (Step 7). */
export default function PatientPharmacyBillPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <RoleGuard role="patient">
      <SlipPage endpoint={`/api/pharmacy/my-bills/?id=${encodeURIComponent(id)}`} back={{ href: "/patient/payments", label: "My Payments" }} />
    </RoleGuard>
  );
}
