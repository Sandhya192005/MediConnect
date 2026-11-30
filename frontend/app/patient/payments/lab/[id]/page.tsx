"use client";

import { useParams } from "next/navigation";
import RoleGuard from "@/components/RoleGuard";
import SlipPage from "@/components/SlipPage";

/** One of the patient's lab bills, printable (Step 5). */
export default function PatientLabBillPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <RoleGuard role="patient">
      <SlipPage endpoint={`/api/labs/bills/${id}/`} back={{ href: "/patient/payments", label: "My payments" }} />
    </RoleGuard>
  );
}
