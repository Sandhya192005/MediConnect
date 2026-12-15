"use client";

import { useParams } from "next/navigation";
import { LabPatientPage } from "@/components/LabPatients";

export default function LabPatientRoute() {
  const { id } = useParams<{ id: string }>();
  return <LabPatientPage patientId={decodeURIComponent(id)} />;
}
