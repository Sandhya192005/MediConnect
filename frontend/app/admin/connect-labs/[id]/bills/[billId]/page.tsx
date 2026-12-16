"use client";

import { useParams } from "next/navigation";
import RoleGuard from "@/components/RoleGuard";
import SlipPage from "@/components/SlipPage";

/** A lab bill of one of the hospital's referred customers (owner request 2026-12-16): the same printable bill. */
export default function ConnectedLabBillPage() {
  const { id, billId } = useParams<{ id: string; billId: string }>();
  return (
    <RoleGuard role="hospital">
      <SlipPage endpoint={`/api/hospital-admin/provider-links/${id}/bills/${billId}/`} back={{ href: `/admin/connect-labs/${id}`, label: "Lab details" }} />
    </RoleGuard>
  );
}
