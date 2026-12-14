import { redirect } from "next/navigation";

/** The Test Catalog page moved into Lab Profile → "Tests & prices" (owner request 2026-12-14). */
export default function LabTestsRoute() {
  redirect("/lab/profile#tests");
}
