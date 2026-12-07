import { expect, test } from "@playwright/test";
import { e2e, login } from "./helpers";

/**
 * Map phase C (owner request 2026-12-04): a patient presses "Read their website" on a lab from the map; the
 * scraper reads it in the background and the details appear with their source. The lab's website is the mock
 * site's lab page (http://mockhospital/lab/, set up by e2e_setup): no real website is ever read. The search
 * stays within 1 km of the E2E location, so it doesn't load new OpenStreetMap squares while 130_802 is fresh.
 */
test("a patient reads a lab's own website from the map", async ({ page, context }) => {
  test.setTimeout(180_000);
  const { lat, lng } = e2e().location;
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: lat, longitude: lng });
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, e2e().patient.email);
  await page.goto("/patient/places");
  await page.getByLabel("Distance").selectOption("1");
  await page.getByRole("button", { name: "Near me" }).click();

  const lab = page.getByRole("listitem", { name: e2e().mock_place.name });
  await expect(lab.getByTestId("place-badge")).toHaveText("From OpenStreetMap");
  await lab.getByRole("button", { name: "Read their website" }).click();
  const site = lab.getByRole("region", { name: `From ${e2e().mock_place.name}'s website` });
  await expect(site).toContainText("Phone: 044 4000 1234", { timeout: 90_000 });
  await expect(site).toContainText("12 Test Street, Mock Nagar, Chennai");
  await expect(site.getByRole("list", { name: "Services" })).toContainText("Home sample collection");
  await expect(site.getByRole("list", { name: "Tests and prices" })).toContainText("Complete Blood Count (CBC) · ₹350");
  await expect(site).not.toContainText("Free parking");
  await expect(site.getByRole("link", { name: "their page ↗" })).toHaveAttribute("href", "http://mockhospital/lab/");
  await expect(lab.getByRole("link", { name: "Call 044 4000 1234" })).toBeVisible(); // the phone from their website
  await expect(lab.getByRole("link", { name: /Book a test/ })).toHaveCount(0); // information only
});
