import { redirect } from "next/navigation";

/** Patient Reports is part of Patients since 2026-12-15: each patient's page has their reports and bills. */
export default function Moved() {
  redirect("/lab/patients");
}
