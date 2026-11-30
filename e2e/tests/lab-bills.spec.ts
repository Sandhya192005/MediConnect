import { expect, test } from "@playwright/test";
import { API, e2e, login } from "./helpers";

/**
 * Lab bills and the lab dashboard (owner request 2026-11-30, lab & pharmacy Step 5). A fresh lab makes a bill
 * from a walk-in order, edits it, marks it paid and prints it; the patient sees it in My payments; the dashboard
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
  await page.getByRole("link", { name: "Test orders", exact: true }).click();
  const row = page.getByRole("listitem", { name: /Order for/ }).first();
  await row.getByRole("button", { name: "Make bill" }).click();
  await expect(row.getByText(/₹600 · Pending/)).toBeVisible();

  // Edit it on Bills: a home-collection line and a discount; then mark it paid by UPI.
  await page.getByRole("link", { name: "Bills", exact: true }).click();
  const bill = page.getByRole("listitem", { name: /Bill / }).first();
  await bill.getByRole("button", { name: "Edit / mark paid" }).click();
  await bill.getByRole("button", { name: "+ Add a line" }).click();
  await bill.getByLabel("Line 2 price").fill("100");
  await bill.getByLabel("Discount (₹)").fill("50");
  await expect(bill.getByText("Total: ₹650.00")).toBeVisible();
  await bill.getByRole("button", { name: "Save changes" }).click();
  await expect(bill.getByText("Thyroid profile, Home collection")).toBeVisible(); // saved (the editor stays open)
  await bill.getByLabel("Paid by").selectOption("upi");
  await bill.getByRole("button", { name: "Mark as paid" }).click();
  await page.getByRole("button", { name: "Paid", exact: true }).click();
  await expect(page.getByRole("listitem", { name: /Bill / }).first()).toContainText("by UPI");

  // The printable bill.
  await page.getByRole("listitem", { name: /Bill / }).first().getByRole("link", { name: /Print bill/ }).click();
  await expect(page.getByTestId("slip-total")).toHaveText("₹650.00");
  await expect(page.getByRole("article").getByText(lab.name)).toBeVisible();

  // The dashboard counts the money (never invented).
  await page.getByRole("link", { name: "Dashboard", exact: true }).click();
  await expect(page.getByText("Paid this month")).toBeVisible();
  await expect(page.locator("div.dash-card").filter({ hasText: "Paid this month" })).toContainText("₹650.00");
  await page.getByRole("button", { name: "Log out" }).click();

  // The patient sees it in My payments.
  await login(page, e2e().patient.email);
  await page.goto("/patient/payments");
  const mine = page.getByRole("listitem", { name: /Lab bill / }).filter({ hasText: lab.name }).first();
  await expect(mine).toContainText("₹650");
  await mine.getByRole("link", { name: /Open lab bill/ }).click();
  await expect(page.getByTestId("slip-total")).toHaveText("₹650.00");
});
