import { expect, test } from "@playwright/test";
import { API, e2e, login } from "./helpers";

/**
 * Lab bills and the lab dashboard (owner request 2026-11-30, lab & pharmacy Step 5). A fresh lab makes a bill
 * from a walk-in order, edits it, marks it paid and prints it; the patient sees it in My Payments; the dashboard
 * counts it. `e2e_cleanup` removes the lab, its orders and bills.
 */
test("a lab bills an order, the patient sees the bill, the dashboard counts it", async ({ page, request }) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  const lab = { email: `e2e.lab.${stamp}@mediconnect.dev`, name: `E2E Bill Lab ${stamp}`, password: "Lab-E2e-4821!" };
  expect((await request.post(`${API}/api/auth/register-provider/`, {
    data: { kind: "lab", email: lab.email, password: lab.password, name: lab.name, city: "Chennai", phone: "044 2000" },
  })).status()).toBe(201);
  const L = { Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email: lab.email, password: lab.password } })).json()).access}` };
  const t = await (await request.post(`${API}/api/lab/tests/`, { headers: L, data: { name: "Thyroid profile", price: "600", turnaround_hours: 24 } })).json();
  expect((await request.post(`${API}/api/lab/orders/`, { headers: L, data: { patient_id: e2e().patient.patient_id, tests: [t.id] } })).status()).toBe(201);

  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, lab.email, lab.password, "Lab");

  // Make the bill from the order.
  await page.getByRole("link", { name: "Test Orders", exact: true }).click();
  const row = page.getByRole("listitem", { name: /Order for/ }).first();
  await row.getByRole("button", { name: "Make bill" }).click();
  await expect(row.getByText(/₹600 · Pending/)).toBeVisible();

  // Patients (2026-12-15): three customer lists; a walk-in without a hospital prescription is the lab's own customer.
  await page.getByRole("link", { name: "Patients", exact: true }).click();
  await expect(page.getByRole("tab", { name: "My Own Customers (1)" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Customers from Hospital (0)" })).toBeVisible();
  const patientRow = page.getByRole("listitem").filter({ hasText: e2e().patient.patient_id });
  await expect(patientRow).toContainText("Pending ₹600");
  // The patient's page has the bill: a home-collection line and a discount, then paid by UPI.
  await patientRow.getByRole("link", { name: /^Open (?!bill)/ }).click();
  const bill = page.getByRole("row", { name: /Bill [A-Z]/ }).first();
  await expect(bill).toContainText("Own customer");
  await bill.getByRole("button", { name: "Edit / mark paid" }).click();
  // The editor opens in the row below the bill.
  await page.getByRole("button", { name: "+ Add a line" }).click();
  await page.getByLabel("Line 2 price").fill("100");
  await page.getByLabel("Discount (₹)").fill("50");
  await expect(page.getByText("Total: ₹650.00")).toBeVisible();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(bill).toContainText("₹650"); // saved (the editor stays open)
  await page.getByLabel("Paid by").selectOption("upi");
  await page.getByRole("button", { name: "Mark as paid" }).click();
  await expect(page.getByRole("row", { name: /Bill [A-Z]/ }).first()).toContainText("UPI");
  await expect(page.getByRole("row", { name: /Bill [A-Z]/ }).first()).toContainText("Walk-in");

  // The printable bill.
  await page.getByRole("row", { name: /Bill [A-Z]/ }).first().getByRole("link", { name: /Print bill/ }).click();
  await expect(page.getByTestId("slip-total")).toHaveText("₹650.00");
  await expect(page.getByRole("article").getByText(lab.name)).toBeVisible();

  // The dashboard counts the money (never invented).
  await page.getByRole("link", { name: "Dashboard", exact: true }).click();
  await expect(page.getByText("Paid this month")).toBeVisible();
  await expect(page.locator("div.dash-card").filter({ hasText: "Paid this month" })).toContainText("₹650.00");
  await page.getByRole("button", { name: "Log out" }).click();

  // The patient sees it in My Payments.
  await login(page, e2e().patient.email);
  await page.goto("/patient/payments");
  const mine = page.getByRole("listitem", { name: /Lab bill / }).filter({ hasText: lab.name }).first();
  await expect(mine).toContainText("₹650");
  await mine.getByRole("link", { name: /Open lab bill/ }).click();
  await expect(page.getByTestId("slip-total")).toHaveText("₹650.00");
});
