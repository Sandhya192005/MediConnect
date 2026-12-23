import { test, expect } from "@playwright/test";
import { e2e, login } from "./helpers";

const API = "http://localhost:8000";
const PASSWORD = "Search-E2e-4821!";
const PDF = Buffer.from("%PDF-1.4\n% e2e search test\n%%EOF\n");

/** Search on My Medical Records, My Prescriptions and My Payments (owner request 2026-12-22). */
test("a patient searches their records, prescriptions and payments", async ({ page, request }) => {
  test.setTimeout(120_000);
  // A fresh patient (deleted by e2e_cleanup) with two records and one hospital payment slip.
  const email = `e2e.new.search.${Date.now()}@mediconnect.dev`;
  expect((await request.post(`${API}/api/auth/register/`, { data: { email, password: PASSWORD, first_name: "Sara", last_name: "Search",
    phone: "9876543210", patient: { date_of_birth: "1995-05-01", gender: "female" } } })).status()).toBe(201);
  const T = { Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email, password: PASSWORD } })).json()).access}` };
  for (const [title, record_type] of [["Blood count", "lab_report"], ["Chest X-ray", "xray"]]) {
    expect((await request.post(`${API}/api/records/`, { headers: T,
      multipart: { title, record_type, file: { name: `${title}.pdf`, mimeType: "application/pdf", buffer: PDF } } })).status()).toBe(201);
  }
  const patientId = (await (await request.get(`${API}/api/auth/me/`, { headers: T })).json()).patient_id;
  const H = { Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email: e2e().admin.email, password: e2e().password } })).json()).access}` };
  expect((await request.post(`${API}/api/hospital-admin/patients/add/`, { headers: H, data: { patient_id: patientId } })).ok()).toBeTruthy();
  expect((await request.post(`${API}/api/hospital-admin/payments/`, { headers: H,
    data: { patient_id: patientId, items: [{ description: "Physiotherapy", quantity: 1, unit_price: "650" }] } })).status()).toBe(201);

  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, email, PASSWORD, "Patient");

  // Records: any words, any order, any case.
  await page.getByRole("link", { name: "My Medical Records", exact: true }).click();
  const box = page.getByRole("searchbox", { name: "Search my records" });
  await box.fill("x-RAY chest");
  await expect(page.getByText("My records (1 of 2)")).toBeVisible();
  await expect(page.getByText("Chest X-ray", { exact: true })).toBeVisible();
  await expect(page.getByText("Blood count", { exact: true })).toHaveCount(0);
  await box.fill("lab report"); // the type's name finds it too
  await expect(page.getByText("Blood count", { exact: true })).toBeVisible();
  await box.fill("dental");
  await expect(page.getByText("No records match")).toBeVisible();
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(page.getByText("My records (2)")).toBeVisible();

  // Prescriptions: none yet, so there is nothing to search and no box.
  await page.getByRole("link", { name: "My Prescriptions", exact: true }).click();
  await expect(page.getByText("No prescriptions yet")).toBeVisible();
  await expect(page.getByRole("searchbox")).toHaveCount(0);

  // Payments: one box for slips, lab bills and pharmacy bills.
  await page.getByRole("link", { name: "My Payments", exact: true }).click();
  const pay = page.getByRole("searchbox", { name: "Search my payments" });
  await pay.fill("physio");
  await expect(page.getByText(/^Bills \(1 of \d+\)$/)).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "Physiotherapy" })).toBeVisible();
  await pay.fill("e2e partner pending"); // hospital name + status
  await expect(page.getByText(/^Bills \(1 of \d+\)$/)).toBeVisible();
  await pay.fill("insulin");
  await expect(page.getByText("No bills match")).toBeVisible();
  await pay.press("Escape");
  await expect(page.getByText(/^Bills \(\d+\)$/)).toBeVisible();
  // One statement (2026-12-23): filters by where it's from and by status.
  await page.getByRole("group", { name: "From" }).getByRole("button", { name: /^Hospitals/ }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Physiotherapy" })).toBeVisible();
  await page.getByRole("group", { name: "From" }).getByRole("button", { name: /^Labs/ }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Physiotherapy" })).toHaveCount(0);
  await page.getByRole("group", { name: "From" }).getByRole("button", { name: /^All/ }).click();
  await page.getByRole("group", { name: "Status" }).getByRole("button", { name: "Paid", exact: true }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Physiotherapy" })).toHaveCount(0); // it's pending
  await page.getByRole("group", { name: "Status" }).getByRole("button", { name: "Waiting to be paid" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Physiotherapy" })).toBeVisible();
});
