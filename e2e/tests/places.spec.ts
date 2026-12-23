import { expect, test } from "@playwright/test";
import { API, e2e, login, uploadDocuments } from "./helpers";

/**
 * Pharmacies & Labs (owner request 2026-12-04, map phase B): the patient sees every pharmacy and lab near them.
 * An approved lab takes bookings online; a signed-up pharmacy MediConnect hasn't approved is "call or visit".
 * The search stays within 1 km of central Chennai, inside the OpenStreetMap square 130_802 loaded on 2026-12-04,
 * so it never calls OpenStreetMap while that square is fresh (24 h); if it isn't, the places from OpenStreetMap
 * load in the background and this test still passes on the two businesses it creates.
 * `manage.py e2e_cleanup` removes them.
 */
const SPOT = { latitude: 13.06, longitude: 80.25 };

test("a patient sees every pharmacy and lab near them, and which ones take orders online", async ({ page, context, request }) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const B = { Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email: e2e().platform.email, password: e2e().password } })).json()).access}` };
  const make = async (kind: "lab" | "pharmacy", name: string, approve: boolean, lat: number, lng: number) => {
    const biz = { email: `e2e.${kind}.${stamp}.${approve ? "a" : "u"}@mediconnect.dev`, password: "Biz-E2e-4821!" };
    expect((await request.post(`${API}/api/auth/register-provider/`, { data: { kind, name, ...biz, city: "Chennai", phone: "044 2000" } })).status()).toBe(201);
    const T = { Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: biz })).json()).access}` };
    expect((await request.patch(`${API}/api/provider/profile/`, { headers: T, data: { latitude: lat, longitude: lng } })).status()).toBe(200);
    if (approve) {
      await uploadDocuments(request, T);
      const req = await (await request.post(`${API}/api/provider/connection/`, { headers: T, data: { address: "1 Test Street", phone: "044 2000" } })).json();
      expect((await request.post(`${API}/api/platform/provider-requests/${req.id}/approve/`, { headers: B, data: {} })).status()).toBe(200);
      if (kind === "lab") await request.post(`${API}/api/lab/tests/`, { headers: T, data: { name: "Complete blood count", price: "400", turnaround_hours: 12 } });
    }
  };
  const lab = `E2E Map Lab ${stamp}`;
  const shop = `E2E Map Pharmacy ${stamp}`;
  await make("lab", lab, true, 13.0605, 80.2505);
  await make("pharmacy", shop, false, 13.0612, 80.2512);
  // A signed-up pharmacy that never placed its map pin (like "PQR Pharmacy", 2026-12-04): found by its name.
  const nopin = `E2E Nopin Pharmacy ${stamp}`;
  expect((await request.post(`${API}/api/auth/register-provider/`, {
    data: { kind: "pharmacy", name: nopin, email: `e2e.pharmacy.${stamp}.n@mediconnect.dev`, password: "Biz-E2e-4821!", city: "Chennai", phone: "044 3000" },
  })).status()).toBe(201);

  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation(SPOT);
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, e2e().patient.email);
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Pharmacies & Labs" }).click();
  await page.getByLabel("Distance").selectOption("1");
  await page.getByRole("button", { name: "Near me" }).click();

  const labRow = page.getByRole("listitem", { name: lab });
  await expect(labRow.getByTestId("place-badge")).toHaveText("On MediConnect");
  await expect(labRow.getByRole("link", { name: "Book a test" })).toHaveAttribute("href", /^\/patient\/places\/mc-\d+$/); // the lab's own page
  const shopRow = page.getByRole("listitem", { name: shop });
  await expect(shopRow.getByTestId("place-badge")).toHaveText("Not verified by MediConnect");
  await expect(shopRow.getByRole("link", { name: "Call 044 2000" })).toBeVisible();
  await expect(shopRow.getByRole("link", { name: /Book a test|Check medicine stock/ })).toHaveCount(0);
  await expect(page.locator("path.leaflet-interactive").first()).toBeVisible(); // pins on the map

  await expect(page.getByRole("listitem", { name: nopin })).toHaveCount(0); // Near me alone can't measure it
  await page.getByLabel("Pharmacy or lab name").fill("Nopin");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const found = page.getByRole("listitem", { name: nopin });
  await expect(found).toContainText("No map pin yet");
  await expect(found.getByRole("link", { name: "Call 044 3000" })).toBeVisible();
  await expect(found.getByRole("button", { name: "Show on map" })).toHaveCount(0);
  await page.getByRole("button", { name: "Clear", exact: true }).click();

  // By name alone, without Near me or a city (owner report 2026-12-04: "where is the search button?").
  await page.goto("/patient/places");
  await page.getByLabel("Pharmacy or lab name").fill("Nopin");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("listitem", { name: nopin })).toContainText("No map pin yet");
  await page.getByRole("button", { name: "Clear", exact: true }).click(); // a searched name also filters Near me
  await page.getByLabel("Distance").selectOption("1");
  await page.getByRole("button", { name: "Near me" }).click();

  // Each place has its own page, like a hospital's (2026-12-04).
  await labRow.getByRole("link", { name: lab, exact: true }).click();
  await expect(page.getByRole("heading", { name: lab, exact: true })).toBeVisible();
  await expect(page.getByRole("list", { name: "Tests" })).toContainText("Complete blood count");
  await expect(page.getByRole("heading", { name: `Tests Available in ${lab}` })).toBeVisible(); // booked right here (2026-12-23)
  await expect(page.getByRole("button", { name: /^Order/ })).toBeDisabled(); // nothing ticked yet
  await page.goBack();
  await page.getByRole("listitem", { name: shop }).getByRole("link", { name: shop }).click();
  await expect(page.getByText("isn't verified by MediConnect yet")).toBeVisible();
  await expect(page.getByRole("link", { name: "Call 044 2000" }).first()).toBeVisible();
  await page.goto("/patient/places");
  await page.getByLabel("Distance").selectOption("1");
  await page.getByRole("button", { name: "Near me" }).click();

  // Labs only: the pharmacy goes, the lab stays.
  await page.getByRole("group", { name: "Kind" }).getByRole("button", { name: "Labs" }).click();
  await expect(page.getByRole("listitem", { name: shop })).toHaveCount(0);
  await expect(page.getByRole("listitem", { name: lab })).toBeVisible();
});
