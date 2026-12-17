"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * The old Connection Requests page (until 2026-12-17) is now four pages: Connect Hospitals / Pharmacies / Labs /
 * Doctors. Old links (and old notifications) land here and go to Connect Hospitals, keeping a hospital's #item.
 */
export default function OldConnectionRequestsPage() {
  const router = useRouter();
  useEffect(() => {
    const hash = window.location.hash.startsWith("#hospital-request-") ? window.location.hash : "";
    router.replace(`/admin/connections/hospitals${hash}`);
  }, [router]);
  return null;
}
