import { expect, test } from "@playwright/test";
import { API, login } from "./helpers";

/**
 * Pharmacy medicines, shelves and stock (owner request 2026-11-30, lab & pharmacy Step 6). A fresh pharmacy adds a
 * rack, a medicine with its place (A-3-2) and a batch of stock; "find on shelf" lights up the box; the dashboard
 * counts it. Each run signs up a new e2e.pharmacy.* account; `manage.py e2e_cleanup` removes it.
 */
test("a pharmacy shelves a medicine, receives stock and finds it on the rack", async ({ page, request }) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  const shop = { email: `e2e.pharmacy.${stamp}@mediconnect.dev`, name: `E2E Pharmacy ${stamp}`, password: "Shop-E2e-4821!" };
  expect((await request.post(`${API}/api/auth/register-provider/`, {
    data: { kind: "pharmacy", email: shop.email, password: shop.password, name: shop.name, city: "Chennai" },
  })).status()).toBe(201);

  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, shop.email, shop.password, "Pharmacy");
  await expect(page).toHaveURL(/\/pharmacy$/);
  // The same greeting and wave as every role (owner request 2026-12-01).
  await expect(page.getByText(new RegExp(`^Good (morning|afternoon|evening), ${shop.name}! 👋$`))).toBeVisible();

  // A rack.
  await page.getByRole("link", { name: "Shelves", exact: true }).click();
  await page.getByRole("button", { name: "Add rack" }).click();
  const rackForm = page.getByRole("form", { name: "Add rack" });
  await rackForm.getByLabel("Rack name").fill("A");
  await rackForm.getByLabel("Rows").fill("4");
  await rackForm.getByLabel("Columns").fill("5");
  await rackForm.getByRole("button", { name: "Add rack" }).click();
  await expect(page.getByRole("grid", { name: "Rack A" })).toBeVisible();

  // A medicine with its place, then a batch of stock.
  await page.getByRole("link", { name: "Medicines", exact: true }).click();
  await page.getByRole("button", { name: "Add medicine" }).click();
  const form = page.getByRole("form", { name: "Add medicine" });
  await form.getByLabel("Brand name").fill("Dolo 650");
  await form.getByLabel("Generic name").fill("Paracetamol");
  await form.getByLabel("Strength").fill("650 mg");
  await form.getByLabel("Price per unit (₹)").fill("2");
  await form.getByLabel("Rack").selectOption({ label: "Rack A" });
  await form.getByLabel("Row").selectOption("3");
  await form.getByLabel("Column").selectOption("2");
  await form.getByRole("button", { name: "Add medicine" }).click();
  const row = page.getByRole("listitem", { name: "Dolo 650" });
  await expect(row).toContainText("A-3-2");
  await expect(row.getByTestId("stock")).toContainText("0 tablets");

  await row.getByRole("button", { name: "Stock of Dolo 650" }).click();
  const receive = row.getByRole("form", { name: "Receive stock of Dolo 650" });
  await receive.getByLabel("Batch number").fill("DL2611");
  const expiry = new Date(Date.now() + 200 * 864e5).toISOString().slice(0, 10);
  await receive.getByLabel("Expiry date").fill(expiry);
  await receive.getByLabel("Units received").fill("100");
  await receive.getByRole("button", { name: "Add batch" }).click();
  await expect(row.getByTestId("stock")).toContainText("100 tablets");
  await expect(row.getByRole("row", { name: "Batch DL2611" })).toBeVisible();

  // Find it on the shelves: the box A-3-2 lights up.
  await page.getByRole("link", { name: "Shelves", exact: true }).click();
  await page.getByLabel("Find a Medicine", { exact: true }).fill("paracet");
  await page.getByRole("button", { name: "Show Dolo 650 650 mg on the rack" }).click();
  const box = page.getByRole("gridcell", { name: /Row 3, column 2: 1 medicines/ });
  await expect(box).toHaveAttribute("data-lit", "true");
  await box.click();
  await expect(page.getByLabel("Box")).toContainText("Dolo 650 650 mg · 100 in stock");

  // The dashboard counts it.
  await page.getByRole("link", { name: "Dashboard", exact: true }).click();
  await expect(page.locator("div.dash-card").filter({ hasText: "Medicines stocked" })).toContainText("1");

  // The assistant talks to a pharmacy as a pharmacy (Step 10), not as a patient. Its opening text needs no OpenAI.
  await page.getByRole("button", { name: "Open assistant" }).click();
  await expect(page.getByRole("button", { name: "Where is Dolo 650?" })).toBeVisible();
  await expect(page.getByText("Find a heart doctor in Chennai")).toHaveCount(0);
});
