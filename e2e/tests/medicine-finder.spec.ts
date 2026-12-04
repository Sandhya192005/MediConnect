import { expect, test } from "@playwright/test";
import { API, e2e, login, uploadDocuments } from "./helpers";

/**
 * Medicine finder (owner request 2026-11-30, lab & pharmacy Step 9). A fresh connected pharmacy pins itself near
 * the patient and stocks Dolo (paracetamol). The E2E patient searches with a typo, near them (the browser's
 * location is faked) and by city, and sees "In stock" (never a count). `e2e_cleanup` removes the pharmacy.
 */
test.use({ geolocation: { latitude: 13.085, longitude: 80.2101 }, permissions: ["geolocation"] });
const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

test("a patient finds a pharmacy that has a medicine in stock", async ({ page, request }) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  const shop = { email: `e2e.pharmacy.${stamp}@mediconnect.dev`, name: `E2E Finder Pharmacy ${stamp}`, password: "Shop-E2e-4821!" };
  expect((await request.post(`${API}/api/auth/register-provider/`, { data: { kind: "pharmacy", ...shop, city: "Chennai" } })).status()).toBe(201);
  const P = { Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email: shop.email, password: shop.password } })).json()).access}` };
  await uploadDocuments(request, P);
  const req = await (await request.post(`${API}/api/provider/connection/`, { headers: P, data: { address: "2nd Avenue, Anna Nagar", phone: "044 2626 2626" } })).json();
  const B = { Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email: e2e().platform.email, password: e2e().password } })).json()).access}` };
  expect((await request.post(`${API}/api/platform/provider-requests/${req.id}/approve/`, { headers: B, data: {} })).status()).toBe(200);
  // Its own pin, about 1 km from the patient.
  const prof = await (await request.patch(`${API}/api/provider/profile/`, { headers: P, data: { latitude: 13.092, longitude: 80.215 } })).json();
  expect(prof.location_verified).toBe(true);
  const dolo = await (await request.post(`${API}/api/pharmacy/medicines/`, { headers: P, data: { brand_name: `Dolo${stamp}`, generic_name: "Paracetamol", strength: "650 mg", sale_price: "2.00" } })).json();
  await request.post(`${API}/api/pharmacy/medicines/${dolo.id}/batches/`, { headers: P, data: { batch_no: "D1", expiry_date: day(200), received_quantity: 40 } });

  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, e2e().patient.email);
  await page.getByRole("link", { name: "Find a Medicine", exact: true }).click();

  // Near me, with a typo; the search index is updated in the background, so give it a moment.
  await page.getByRole("button", { name: "Near me" }).click();
  await expect(page.getByText("Near you", { exact: true })).toBeVisible();
  const found = page.getByRole("listitem", { name: shop.name });
  await expect(async () => {
    await page.getByLabel("Medicine", { exact: true }).fill("paracetmol");
    await page.getByRole("button", { name: "Find" }).click();
    await expect(found).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 30_000 });
  await expect(found).toContainText("In stock");
  await expect(found).toContainText(/km away/);
  await expect(found).not.toContainText("40");  // never the number of units
  await expect(found.getByRole("link", { name: /Get directions/ })).toHaveAttribute("href", /13\.092/);
  await expect(page.locator("path.leaflet-interactive").first()).toBeVisible();

  // By city, without the location.
  await page.getByRole("button", { name: "Use a city instead" }).click();
  await page.getByLabel("City").fill("Chennai");
  await page.getByLabel("Medicine", { exact: true }).fill(`dolo${stamp}`);
  await page.getByRole("button", { name: "Find" }).click();
  await expect(page.getByRole("listitem", { name: shop.name })).toContainText(`Dolo${stamp} 650 mg`);
});
