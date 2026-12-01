import { redirect } from "next/navigation";

/** The old "Lab Orders" page (until 2026-12-01): old notification links still land here. */
export default function OldDoctorLabOrdersRoute() {
  redirect("/doctor/lab-tests");
}
