import { expect, test } from "@playwright/test";
import { API, e2e, login, patientToken, tokenFor } from "./helpers";

/**
 * Prescription fill (owner request 2026-11-30, lab & pharmacy Step 8). The E2E doctor adds a prescription (only
 * doctors may, 2026-12-07); a
 * fresh pharmacy finds it by patient ID (and nothing else), fills it at the counter (the Rx medicine needs no note
 * when the prescription is linked), and the prescription shows "Filled here". The patient sees the pharmacy's look
 * under "Pharmacies" in their access history. `e2e_cleanup` removes the pharmacy.
 */
const PDF = Buffer.from("%PDF-1.4\n% MediConnect e2e prescription\n");
const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

test("a pharmacy fills a patient's prescription by patient ID", async ({ page, request }) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  // The doctor adds the patient's prescription (Patient Prescription & Tests).
  const title = `Dr. Asha – antibiotics ${stamp}`;
  const up = await request.post(`${API}/api/records/prescriptions/`, {
    headers: { Authorization: `Bearer ${await tokenFor(request, e2e().doctor.email)}` },
    multipart: { title, patient_id: e2e().patient.patient_id, file: { name: "rx.pdf", mimeType: "application/pdf", buffer: PDF } },
  });
  expect(up.status()).toBe(201);

  // A pharmacy with an Rx medicine in stock.
  const shop = { email: `e2e.pharmacy.${stamp}@mediconnect.dev`, name: `E2E Rx Pharmacy ${stamp}`, password: "Shop-E2e-4821!" };
  expect((await request.post(`${API}/api/auth/register-provider/`, { data: { kind: "pharmacy", ...shop, city: "Chennai" } })).status()).toBe(201);
  const P = { Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email: shop.email, password: shop.password } })).json()).access}` };
  const azi = await (await request.post(`${API}/api/pharmacy/medicines/`, { headers: P, data: { brand_name: "Azithral", strength: "500 mg", sale_price: "25.00", prescription_required: true } })).json();
  await request.post(`${API}/api/pharmacy/medicines/${azi.id}/batches/`, { headers: P, data: { batch_no: "AZ1", expiry_date: day(200), received_quantity: 10 } });

  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, shop.email, shop.password, "Pharmacy");
  // Customers (2026-12-15): find the patient by ID; their page has the prescriptions.
  await page.getByRole("link", { name: "Customers", exact: true }).click();
  await page.getByLabel(/^Patient ID/).fill(e2e().patient.patient_id.toLowerCase());
  await page.getByRole("button", { name: "Find patient" }).click();
  const rx = page.getByRole("listitem", { name: `Prescription ${title}` });
  await expect(rx).toBeVisible();
  await rx.getByRole("button", { name: "Fill this prescription" }).click();

  // The counter (filled in with the patient ID): linked, so the Rx medicine sells without a note.
  const counter = page.getByRole("region", { name: "Counter" });
  await expect(counter.getByRole("note")).toContainText(`Filling ${title}`);
  await counter.getByLabel("Add a medicine").fill("azith");
  await counter.getByRole("list", { name: "Matches" }).getByRole("button", { name: /Azithral/ }).click();
  await expect(counter.getByLabel(/Patient ID/)).toHaveValue(e2e().patient.patient_id);
  await counter.getByLabel("Quantity of Azithral 500 mg").fill("3");
  await expect(counter.getByLabel(/Prescription seen/)).toHaveCount(0);
  await counter.getByRole("button", { name: "Sell · ₹75.00" }).click();
  await expect(page.getByRole("status")).toContainText("Sold:");

  // The prescription shows it was filled here, and the bill is on the same page.
  await expect(page.getByRole("region", { name: /^Bills \(1\)/ })).toContainText("Azithral 500 mg (Tablet) ×3");
  const filled = page.getByRole("listitem", { name: `Prescription ${title}` }).getByLabel("Filled here");
  await expect(filled).toContainText("Azithral 500 mg (Tablet) ×3");
  // Open bill (2026-12-15): straight to the printable bill.
  await filled.getByRole("link", { name: /^Open bill / }).click();
  await expect(page.getByTestId("slip-total")).toBeVisible();
  await page.goBack();
  await page.getByRole("button", { name: "Log out" }).click();

  // The patient sees the pharmacy's look and the bill.
  await login(page, e2e().patient.email);
  await page.goto("/patient/records/access");
  await page.getByRole("button", { name: /^Pharmacies \(\d+\)$/ }).click();
  await expect(page.getByText(`${shop.name} (pharmacy)`).first()).toBeVisible();
  await page.goto("/patient/payments");
  await expect(page.getByRole("listitem", { name: /Pharmacy bill / }).filter({ hasText: shop.name }).first()).toContainText("₹75.00");

  // Tidy up: the shared E2E patient's records are expected to be empty by other tests.
  const rxId = (await up.json()).id;
  expect((await request.delete(`${API}/api/records/${rxId}/`, { headers: { Authorization: `Bearer ${await patientToken(request)}` } })).status()).toBe(204);
});
