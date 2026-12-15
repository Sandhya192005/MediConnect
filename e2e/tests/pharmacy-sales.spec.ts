import { expect, test } from "@playwright/test";
import { API, e2e, login } from "./helpers";

/**
 * Counter sales (owner request 2026-11-30, lab & pharmacy Step 7). A fresh pharmacy sells at the counter: stock
 * comes off the batch that expires first; an Rx medicine needs the prescription note; a cancelled sale puts the
 * stock back; the E2E patient sees the bill in My Payments. `e2e_cleanup` removes the pharmacy.
 */
const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

test("a pharmacy sells at the counter, first expiry first, and the patient sees the bill", async ({ page, request }) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  const shop = { email: `e2e.pharmacy.${stamp}@mediconnect.dev`, name: `E2E Sales Pharmacy ${stamp}`, password: "Shop-E2e-4821!" };
  expect((await request.post(`${API}/api/auth/register-provider/`, { data: { kind: "pharmacy", ...shop, city: "Chennai" } })).status()).toBe(201);
  const P = { Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email: shop.email, password: shop.password } })).json()).access}` };
  const dolo = await (await request.post(`${API}/api/pharmacy/medicines/`, { headers: P, data: { brand_name: "Dolo", strength: "650 mg", generic_name: "Paracetamol", sale_price: "2.00" } })).json();
  await request.post(`${API}/api/pharmacy/medicines/${dolo.id}/batches/`, { headers: P, data: { batch_no: "LATE", expiry_date: day(300), received_quantity: 20 } });
  await request.post(`${API}/api/pharmacy/medicines/${dolo.id}/batches/`, { headers: P, data: { batch_no: "SOON", expiry_date: day(20), received_quantity: 5 } });
  const azi = await (await request.post(`${API}/api/pharmacy/medicines/`, { headers: P, data: { brand_name: "Azithral", strength: "500 mg", sale_price: "25.00", prescription_required: true } })).json();
  await request.post(`${API}/api/pharmacy/medicines/${azi.id}/batches/`, { headers: P, data: { batch_no: "AZ1", expiry_date: day(200), received_quantity: 6 } });

  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, shop.email, shop.password, "Pharmacy");
  // Customers (2026-12-15) replaces Sales & Bills: "Patient without ID" opens the counter (a quick sale, no account).
  await page.getByRole("link", { name: "Customers", exact: true }).click();
  await expect(page.getByRole("link", { name: "Sales & Bills" })).toHaveCount(0);
  await expect(page.getByLabel("Quick search")).toHaveCount(0); // no top-bar search for pharmacies (2026-12-15)
  await page.getByRole("button", { name: "Patient without ID" }).click();
  const counter = page.getByRole("region", { name: "Counter" });

  // Sell 8 Dolo to the E2E patient by UPI.
  await counter.getByLabel("Add a medicine").fill("dolo");
  await counter.getByRole("list", { name: "Matches" }).getByRole("button", { name: /Dolo 650 mg/ }).click();
  await counter.getByLabel("Quantity of Dolo 650 mg").fill("8");
  await counter.getByLabel(/Patient ID/).fill(e2e().patient.patient_id);
  // The ID fills in the patient's details from their account (2026-12-15).
  await expect(counter.getByTestId("patient-found")).toContainText("Esha Patient");
  await expect(counter.getByLabel(/Customer name/)).toHaveValue("Esha Patient");
  await counter.getByLabel(/^Phone/).fill("98400 12345");
  await counter.getByLabel(/^Address/).fill("12, Lake Road, Chennai");
  await counter.getByLabel("Paid by").selectOption("upi");
  await counter.getByRole("button", { name: "Sell · ₹16.00" }).click();
  await expect(page.getByRole("status")).toContainText("Sold:");

  // The customer is listed with phone, address and medicines; no hospital prescription = own customer.
  const patientRow = page.getByRole("listitem").filter({ hasText: e2e().patient.patient_id });
  await expect(patientRow).toContainText("98400 12345");
  await expect(patientRow).toContainText("12, Lake Road, Chennai");
  await expect(patientRow).toContainText("Dolo 650 mg (Tablet)");
  await expect(patientRow).toContainText("Own customer");
  await page.getByRole("tab", { name: /Customers from Hospital/ }).click();
  await expect(page.getByRole("tab", { name: /Customers from Hospital/ })).toContainText("(0)");
  await page.getByRole("tab", { name: /My Own Customers/ }).click();
  await expect(page.getByRole("listitem").filter({ hasText: e2e().patient.patient_id })).toBeVisible();
  await page.getByRole("tab", { name: /All Customers/ }).click();

  // The bill shows which batches it took: 5 from SOON (expires first), 3 from LATE.
  const bill = await (await request.get(`${API}/api/pharmacy/sales/?q=Dolo`, { headers: P })).json();
  expect(bill.sales[0].items[0].batches.map((b: { batch_no: string; quantity: number }) => [b.batch_no, b.quantity])).toEqual([["SOON", 5], ["LATE", 3]]);

  // An Rx medicine for a walk-in without a patient ID (the counter is blank again): Sell stays off until the
  // prescription is noted. The buyer is grouped by phone.
  await counter.getByLabel("Add a medicine").fill("azith");
  await counter.getByRole("list", { name: "Matches" }).getByRole("button", { name: /Azithral/ }).click();
  await expect(counter.getByLabel(/Patient ID/)).toHaveValue("");
  const sellRx = counter.getByRole("button", { name: /^Sell · ₹25.00/ });
  await expect(sellRx).toBeDisabled();
  await counter.getByLabel(/Prescription seen/).fill("Dr. Asha, Lake Hospital, 29 Nov");
  await counter.getByLabel(/Customer name/).fill("Kumar");
  await counter.getByLabel(/^Phone/).fill("94440 55555");
  await sellRx.click();
  await expect(page.getByRole("status")).toContainText("₹25.00");

  // Kumar's page has his bill: cancel it, its unit goes back.
  await page.getByRole("listitem").filter({ hasText: "94440 55555" }).getByRole("link", { name: "Open Kumar" }).click();
  await expect(page.getByRole("region", { name: "Customer" })).toContainText("Kumar");
  const rxSale = page.getByRole("row", { name: /Sale / }).filter({ hasText: "Azithral" }).first();
  await rxSale.getByRole("button", { name: "Cancel" }).click();
  await page.getByLabel("Reason for cancelling").fill("Billed by mistake");
  await page.getByRole("button", { name: "Cancel sale (stock goes back)" }).click();
  await expect(page.getByRole("row", { name: /Sale / }).filter({ hasText: "Azithral" }).first()).toContainText("Cancelled: Billed by mistake");
  const aziNow = await (await request.get(`${API}/api/pharmacy/medicines/${azi.id}/`, { headers: P })).json();
  expect(aziNow.stock).toBe(6);
  const doloNow = await (await request.get(`${API}/api/pharmacy/medicines/${dolo.id}/`, { headers: P })).json();
  expect(doloNow.stock).toBe(17);
  await page.getByRole("button", { name: "Log out" }).click();

  // The patient sees the Dolo bill.
  await login(page, e2e().patient.email);
  await page.goto("/patient/payments");
  const mine = page.getByRole("listitem", { name: /Pharmacy bill / }).filter({ hasText: shop.name }).first();
  await expect(mine).toContainText("₹16.00");
  await mine.getByRole("link", { name: /Open pharmacy bill/ }).click();
  await expect(page.getByTestId("slip-total")).toHaveText("₹16.00");
});
