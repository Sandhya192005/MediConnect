import { expect, test } from "@playwright/test";
import { API, e2e, login, uploadDocuments } from "./helpers";

/**
 * Home sample collection (owner request 2026-11-30, lab & pharmacy Step 4). A fresh connected lab with one
 * phlebotomist sets its hours in the app; the E2E patient books a test with a home visit for tomorrow; the lab sees
 * the visit and marks the sample collected (the home collector is filled in). `e2e_cleanup` removes the lab.
 */
test("a patient books a home visit and the lab collects the sample", async ({ page, request }) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  const lab = { email: `e2e.lab.${stamp}@mediconnect.dev`, name: `E2E Home Lab ${stamp}`, password: "Lab-E2e-4821!" };
  expect((await request.post(`${API}/api/auth/register-provider/`, {
    data: { kind: "lab", email: lab.email, password: lab.password, name: lab.name, city: "Chennai", phone: "044 2000" },
  })).status()).toBe(201);
  const L = { Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email: lab.email, password: lab.password } })).json()).access}` };
  await uploadDocuments(request, L);
  const req = await (await request.post(`${API}/api/provider/connection/`, { headers: L, data: { address: "1 Test Street", phone: "044 2000" } })).json();
  const B = { Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email: e2e().platform.email, password: e2e().password } })).json()).access}` };
  expect((await request.post(`${API}/api/platform/provider-requests/${req.id}/approve/`, { headers: B, data: {} })).status()).toBe(200);
  await request.post(`${API}/api/provider/staff/`, { headers: L, data: { kind: "phlebotomist", full_name: "Priya Home", join_date: "2026-01-01", monthly_salary: "18000" } });
  await request.post(`${API}/api/lab/tests/`, { headers: L, data: { name: "Fasting blood sugar", sample_type: "blood", price: "150", turnaround_hours: 6, home_collection: true } });

  // The lab sets its hours in the app.
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, lab.email, lab.password, "Lab");
  await page.getByRole("link", { name: "Home Collection", exact: true }).click();
  await expect(page.getByText(/Collectors: Priya Home/)).toBeVisible();
  await page.getByRole("button", { name: "Every day 7–10 AM" }).click();
  await page.getByRole("button", { name: "Save hours" }).click();
  await expect(page.getByText("Hours saved.")).toBeVisible();
  await page.getByRole("button", { name: "Log out" }).click();

  // The patient orders with a home visit tomorrow (the picker opens on tomorrow).
  await login(page, e2e().patient.email);
  await page.goto(`/patient/places?q=${encodeURIComponent(lab.name)}`); // a name search, from the address
  await page.getByRole("listitem", { name: lab.name }).getByRole("link", { name: lab.name, exact: true }).click();
  await expect(page.getByRole("region", { name: "Home collection hours" })).toBeVisible();
  await page.getByRole("checkbox", { name: /Fasting blood sugar/ }).check();
  await page.getByLabel("Collect the sample at my home").check();
  await page.getByRole("radiogroup", { name: "Time" }).getByRole("radio").first().click();
  await page.getByLabel("Address for the visit").fill("12 Lake Road, Anna Nagar, Chennai");
  await page.getByLabel("Phone for the collector").fill("98400 12345");
  await page.getByRole("button", { name: /Order 1 test/ }).click();
  await expect(page.getByRole("status")).toContainText("A collector will come");
  await page.getByRole("link", { name: "See it in My Lab Orders" }).click();
  const mine = page.getByRole("listitem").filter({ hasText: lab.name }).filter({ has: page.getByTestId("lab-status") }).first();
  await mine.getByRole("button", { name: /^Open tracking:/ }).click(); // tracking opens on Open (2026-12-23)
  await expect(mine.getByTestId("home-visit")).toContainText("Priya Home");
  await page.getByRole("button", { name: "Log out" }).click();

  // The lab sees the visit with the address, then collects the sample.
  await login(page, lab.email, lab.password, "Lab");
  await page.getByRole("link", { name: "Home Collection", exact: true }).click();
  await expect(page.getByRole("listitem", { name: /Visit to/ }).first()).toContainText("12 Lake Road, Anna Nagar, Chennai");
  await page.getByRole("link", { name: "Test Orders", exact: true }).click();
  const row = page.getByRole("listitem", { name: /Order for/ }).first();
  await expect(row.getByTestId("home-visit")).toContainText("Priya Home");
  await row.getByRole("button", { name: "Sample collected" }).click();
  await expect(row.getByTestId("lab-status")).toHaveText("Sample collected");
  await expect(row.getByText("Sample by Priya Home.")).toBeVisible();
  await expect(row.getByTestId("home-visit")).toContainText("sample collected");
});
