"use client";

import { useParams } from "next/navigation";
import { PharmacyCustomerPage } from "@/components/PharmacyCustomers";

export default function PharmacyCustomerRoute() {
  const { key } = useParams<{ key: string }>();
  return <PharmacyCustomerPage customerKey={decodeURIComponent(key)} />;
}
