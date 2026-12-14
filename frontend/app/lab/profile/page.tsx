"use client";

import { LabTestsPanel } from "@/components/LabWork";
import { ProviderProfilePage } from "@/components/ProviderPages";

export default function LabProfilePage() {
  return (
    <>
      <ProviderProfilePage kind="lab" />
      <LabTestsPanel />
    </>
  );
}
