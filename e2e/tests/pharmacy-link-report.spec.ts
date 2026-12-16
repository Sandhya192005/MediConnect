import { expect, test } from "@playwright/test";
import { API, e2e, login, patientToken, uploadDocuments } from "./helpers";

/**
 * Connections phase 3 (owner request 2026-12-01): a pharmacy connected with the E2E Partner Hospital sees the
 * purchases made on that hospital's prescriptions, with its profit; the hospital sees the same orders without
 * the profit. A sale without a prescription is never included. `manage.py e2e_cleanup` removes the pharmacy.
 */
const PDF = Buffer.from("%PDF-1.4\n% MediConnect e2e prescription\n");
const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const token = async (request: import("@playwright/test").APIRequestContext, email: string, password: string) =>
  ({ Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email, password } })).json()).access}` });

test("a connected pharmacy and hospital see the hospital's prescription purchases", async ({ page, request }) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const shop = { email: `e2e.pharmacy.${stamp}@mediconnect.dev`, name: `E2E Report Pharmacy ${stamp}`, password: "Shop-E2e-4821!" };
  expect((await request.post(`${API}/api/auth/register-provider/`, { data: { kind: "pharmacy", ...shop, city: "Chennai", phone: "044 2000" } })).status()).toBe(201);
  const S = await token(request, shop.email, shop.password);
  await uploadDocuments(request, S);
  const req = await (await request.post(`${API}/api/provider/connection/`, { headers: S, data: { address: "1 Test Street", phone: "044 2000" } })).json();
  const B = await token(request, e2e().platform.email, e2e().password);
  expect((await request.post(`${API}/api/platform/provider-requests/${req.id}/approve/`, { headers: B, data: {} })).status()).toBe(200);
  // Connected with the E2E Partner Hospital: the hospital invites, the pharmacy accepts.
  const H = await token(request, e2e().admin.email, e2e().password);
  const shopId = (await (await request.get(`${API}/api/provider/profile/`, { headers: S })).json()).id;
  const link = await (await request.post(`${API}/api/hospital-admin/provider-links/`, { headers: H, data: { provider: shopId } })).json();
  expect((await request.post(`${API}/api/provider/hospital-links/${link.id}/accept/`, { headers: S, data: {} })).status()).toBe(200);

  // The E2E doctor (who works at the E2E Partner Hospital) adds a prescription for the E2E patient.
  const D = await token(request, e2e().doctor.email, e2e().password);
  const rxTitle = `E2E link prescription ${stamp}`;
  const rx = await (await request.post(`${API}/api/records/prescriptions/`, {
    headers: D, multipart: { patient_id: e2e().patient.patient_id, title: rxTitle, file: { name: "rx.pdf", mimeType: "application/pdf", buffer: PDF } },
  })).json();
  expect(rx.issued_by_hospital_name).toBe(e2e().partner_hospital.name);

  // The pharmacy sells on it (cost ₹15, price ₹25, 2 units), and sells something else without a prescription.
  const azi = await (await request.post(`${API}/api/pharmacy/medicines/`, { headers: S, data: { brand_name: "Azithral", strength: "500 mg", sale_price: "25.00" } })).json();
  await request.post(`${API}/api/pharmacy/medicines/${azi.id}/batches/`, { headers: S, data: { batch_no: "AZ1", expiry_date: day(200), received_quantity: 10, purchase_price: "15.00" } });
  const sale = await (await request.post(`${API}/api/pharmacy/sales/`, { headers: S, data: { items: [{ medicine: azi.id, quantity: 2 }], method: "upi", prescription: rx.id, customer_phone: "98400 44444", customer_address: "6, Beach Road, Chennai" } })).json();
  expect(sale.number).toBeTruthy();
  await request.post(`${API}/api/pharmacy/sales/`, { headers: S, data: { items: [{ medicine: azi.id, quantity: 1 }], method: "cash", customer_name: "Walk-in" } });

  // The pharmacy's view: one order, the patient, the prescription, ₹50 sales and ₹20 profit.
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, shop.email, shop.password, "Pharmacy");
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Connected Hospitals" }).click();
  await page.getByRole("link", { name: `View ${e2e().partner_hospital.name}` }).click();
  await expect(page.getByRole("heading", { name: e2e().partner_hospital.name })).toBeVisible();
  const order = page.getByRole("listitem", { name: `Order ${sale.number}` });
  await expect(order).toContainText(e2e().patient.patient_id);
  await expect(order).toContainText("Azithral 500 mg");
  await expect(order.getByTestId("payment-status")).toHaveText("Completed");
  await expect(order.getByText(rxTitle)).toBeVisible();
  await expect(page.getByText("Walk-in")).toHaveCount(0);
  await expect(page.getByText("Total sales").locator("..")).toContainText("₹50");
  await expect(page.getByText("Profit", { exact: true }).locator("..")).toContainText("₹20");
  await page.getByRole("button", { name: "Log out" }).click();

  // The hospital's view: the same order, never the profit.
  await login(page, e2e().admin.email);
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Connect Pharmacy" }).click();
  await page.getByRole("link", { name: `View ${shop.name}` }).click();
  await expect(page.getByText("Profit", { exact: true })).toHaveCount(0);
  // No long Orders list here: each customer's orders are inside their page (2026-12-16).
  await expect(page.getByRole("region", { name: /^Orders \(/ })).toHaveCount(0);

  // Customers from the hospital (2026-12-16), like Patient Management: phone, address, Open bill, Open; no profit.
  const customers = page.getByRole("region", { name: /^Customers from your hospital/ });
  const customer = customers.getByRole("listitem", { name: "Esha Patient" });
  await expect(customer).toContainText("98400 44444 · 6, Beach Road, Chennai");
  await customer.getByRole("link", { name: /^Open bill / }).click();
  await expect(page.getByTestId("slip-total")).toContainText("50");
  await page.goBack();
  await customers.getByRole("link", { name: "Open Esha Patient" }).click();
  const card = page.getByRole("region", { name: "Customer" });
  await expect(card).toContainText(e2e().patient.patient_id);
  await expect(card).toContainText("98400 44444 · 6, Beach Road, Chennai");
  const bills = page.getByRole("region", { name: /^Bills \(/ });
  await expect(bills.getByRole("row", { name: `Bill ${sale.number}` })).toContainText("Azithral 500 mg (Tablet) × 2");
  await expect(page.getByRole("listitem", { name: `Order ${sale.number}` }).getByText(rxTitle)).toBeVisible(); // its prescription
  await expect(page.getByText("Profit", { exact: true })).toHaveCount(0);
  await bills.getByRole("link", { name: "Open bill" }).first().click();
  await expect(page.getByTestId("slip-total")).toContainText("50");
  await page.goBack();

  // The patient deletes the prescription: the sale stays in the report, the prescription isn't shown any more.
  const del = await request.delete(`${API}/api/records/${rx.id}/`, { headers: { Authorization: `Bearer ${await patientToken(request)}` } });
  expect(del.status()).toBe(204);
  await page.reload();
  const kept = page.getByRole("listitem", { name: `Order ${sale.number}` });
  await expect(kept).toContainText("This prescription was removed from the records.");
  await expect(page.getByText(rxTitle)).toHaveCount(0);
  await page.getByRole("link", { name: shop.name }).click();
  await expect(page.getByText("Total sales").locator("..")).toContainText("₹50");
});
