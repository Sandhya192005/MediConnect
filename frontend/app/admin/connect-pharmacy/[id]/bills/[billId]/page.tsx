"use client";

import { useParams } from "next/navigation";
import RoleGuard from "@/components/RoleGuard";
import SlipPage from "@/components/SlipPage";

/** A pharmacy bill of one of the hospital's customers (owner request 2026-12-16): the same printable bill, no profit. */
export default function ConnectedPharmacyBillPage() {
  const { id, billId } = useParams<{ id: string; billId: string }>();
  return (
    <RoleGuard role="hospital">
      <SlipPage endpoint={`/api/hospital-admin/provider-links/${id}/bills/${billId}/`} back={{ href: `/admin/connect-pharmacy/${id}`, label: "Pharmacy details" }} />
    </RoleGuard>
  );
}
