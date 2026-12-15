"use client";

import { useParams } from "next/navigation";
import RoleGuard from "@/components/RoleGuard";
import SlipPage from "@/components/SlipPage";

/** One of the lab's bills, printable (Step 5): the hospital slip view, with the lab's details. */
export default function LabBillPrintPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <RoleGuard role="lab">
      <SlipPage endpoint={`/api/lab/bills/${id}/`} back={{ href: "/lab/patients", label: "Patients" }} />
    </RoleGuard>
  );
}
