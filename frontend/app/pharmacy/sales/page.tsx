import { redirect } from "next/navigation";

/** Sales & Bills is part of Customers since 2026-12-15: each customer's page has their prescriptions, a New sale and their bills. */
export default function Moved() {
  redirect("/pharmacy/customers");
}
