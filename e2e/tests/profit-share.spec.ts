import { expect, type APIRequestContext, test } from "@playwright/test";
import { API, e2e, login, patientToken } from "./helpers";

/**
 * Profit share (owner request 2026-12-04, map phase D): the E2E Partner Hospital proposes 10 % to a connected
 * pharmacy, which accepts; a sale on the hospital's prescription is then shared automatically by the background
 * worker (Celery): 2 units at ₹25, bought at ₹15 → profit ₹20 → hospital ₹2.00, pharmacy ₹18.00. Both see the
 * shares; the hospital never sees the profit. `manage.py e2e_cleanup` removes the pharmacy.
 */
const PDF = Buffer.from("%PDF-1.4\n% MediConnect e2e prescription\n");
const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const token = async (request: APIRequestContext, email: string, password: string) =>
  ({ Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email, password } })).json()).access}` });

test("a connected hospital and pharmacy agree a share, and each sale is shared automatically", async ({ page, request }) => {
  test.setTimeout(240_000);
  const stamp = Date.now();
  const shop = { email: `e2e.pharmacy.${stamp}@mediconnect.dev`, name: `E2E Share Pharmacy ${stamp}`, password: "Shop-E2e-4821!" };
  expect((await request.post(`${API}/api/auth/register-provider/`, { data: { kind: "pharmacy", ...shop, city: "Chennai", phone: "044 2000" } })).status()).toBe(201);
  const S = await token(request, shop.email, shop.password);
  const H = await token(request, e2e().admin.email, e2e().password);
  const shopId = (await (await request.get(`${API}/api/provider/profile/`, { headers: S })).json()).id;
  const link = await (await request.post(`${API}/api/hospital-admin/provider-links/`, { headers: H, data: { provider: shopId } })).json();
  expect((await request.post(`${API}/api/provider/hospital-links/${link.id}/accept/`, { headers: S, data: {} })).status()).toBe(200);
  const azi = await (await request.post(`${API}/api/pharmacy/medicines/`, { headers: S, data: { brand_name: "Azithral", strength: "500 mg", sale_price: "25.00" } })).json();
  await request.post(`${API}/api/pharmacy/medicines/${azi.id}/batches/`, { headers: S, data: { batch_no: "AZ1", expiry_date: day(200), received_quantity: 10, purchase_price: "15.00" } });
  const D = await token(request, e2e().doctor.email, e2e().password);
  const rx = await (await request.post(`${API}/api/records/prescriptions/`, {
    headers: D, multipart: { patient_id: e2e().patient.patient_id, title: `E2E share prescription ${stamp}`, file: { name: "rx.pdf", mimeType: "application/pdf", buffer: PDF } },
  })).json();

  // The hospital proposes 10 % on the connection's details.
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, e2e().admin.email);
  await page.goto(`/admin/connect-pharmacy/${link.id}`);
  // The % box is closed until Propose a share is clicked (owner request 2026-12-16).
  await expect(page.getByRole("form", { name: "Propose a share" })).toHaveCount(0);
  await page.getByRole("button", { name: "Propose a share" }).click();
  const propose = page.getByRole("form", { name: "Propose a share" });
  await propose.getByLabel(/Hospital's share/).fill("10");
  await propose.getByRole("button", { name: "Send proposal" }).click();
  await expect(page.getByText("You proposed: hospital 10.00%")).toBeVisible();
  await page.getByRole("button", { name: "Log out" }).click();

  // The pharmacy accepts it.
  await login(page, shop.email, shop.password, "Pharmacy");
  await page.goto(`/pharmacy/hospitals/${link.id}`);
  await page.getByRole("button", { name: "Accept 10.00%" }).click();
  await expect(page.getByTestId("share-agreed")).toContainText("hospital 10.00% · pharmacy 90.00%");
  // Once agreed the form stays hidden; only "Propose a new share" shows (owner request 2026-12-16).
  await expect(page.getByRole("form", { name: "Propose a share" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Propose a new share" })).toBeVisible();

  // A sale on the hospital's prescription: the background worker works out the shares.
  const sale = await (await request.post(`${API}/api/pharmacy/sales/`, { headers: S, data: { items: [{ medicine: azi.id, quantity: 2 }], method: "upi", prescription: rx.id } })).json();
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId("share-hospital-total")).toHaveText("₹2.00", { timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  await expect(page.getByTestId("share-business-total")).toHaveText("₹18.00");
  await expect(page.getByRole("listitem", { name: `Order ${sale.number}` }).getByTestId("row-share"))
    .toContainText("hospital ₹2.00 · pharmacy ₹18.00");
  // Revenue page (2026-12-16): the sale's total in the middle, profit ₹20, hospital ₹2, the pharmacy the rest.
  const rupees = (v: number) => `₹${v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Revenue" }).click();
  await expect(page.getByTestId("revenue-total")).toHaveText(rupees(Number(sale.total)));
  await expect(page.getByTestId("revenue-profit")).toHaveText("₹20.00");
  const who = page.getByRole("region", { name: "Who gets what" });
  await expect(who.getByRole("row", { name: e2e().partner_hospital.name })).toContainText("₹2.00");
  await expect(who.getByRole("row", { name: shop.name })).toContainText(rupees(Number(sale.total) - 2));
  await page.getByRole("button", { name: "Log out" }).click();

  // The hospital sees the same shares, never the pharmacy's profit.
  await login(page, e2e().admin.email);
  await page.goto(`/admin/connect-pharmacy/${link.id}`);
  await expect(page.getByTestId("share-hospital-total")).toHaveText("₹2.00");
  await expect(page.getByTestId("share-business-total")).toHaveText("₹18.00");
  await expect(page.getByText("Profit", { exact: true })).toHaveCount(0);

  await request.delete(`${API}/api/records/${rx.id}/`, { headers: { Authorization: `Bearer ${await patientToken(request)}` } });
});
