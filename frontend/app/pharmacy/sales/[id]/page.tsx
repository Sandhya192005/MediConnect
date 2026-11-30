"use client";

import { useParams } from "next/navigation";
import RoleGuard from "@/components/RoleGuard";
import SlipPage from "@/components/SlipPage";

/** One counter sale, printable (Step 7): the hospital slip view, with the pharmacy's details. */
export default function PharmacySaleBillPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <RoleGuard role="pharmacy">
      <SlipPage endpoint={`/api/pharmacy/sales/${id}/`} back={{ href: "/pharmacy/sales", label: "Sales & bills" }} />
    </RoleGuard>
  );
}
