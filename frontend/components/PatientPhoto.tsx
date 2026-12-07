"use client";

import { usePatientPhoto } from "@/lib/photos";
import { IconTile } from "./DashboardShell";
import { Avatar } from "./PageHeader";

/**
 * The patient's photo for their care team (doctors and hospital accounts who look the patient up by ID, 2026-12-07);
 * the usual person tile when the patient has none.
 */
export default function PatientPhoto({ patientId, name }: { patientId: string; name: string }) {
  const photo = usePatientPhoto(patientId);
  return photo ? <Avatar name={name} size="lg" src={photo} /> : <IconTile icon="user" tone="teal" />;
}
