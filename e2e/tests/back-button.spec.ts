import { expect, test } from "@playwright/test";
import { e2e, login } from "./helpers";

/**
 * "← Back" (owner request 2026-12-17): on every page reached through a link (not a sidebar item). It goes back to
 * the page you came from; opened directly, it goes to the matching menu page.
 */
test("pages opened from a link have a Back button; menu pages don't", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const back = page.getByRole("button", { name: "Back", exact: true });
  await login(page, e2e().patient.email);
  await expect(page.getByRole("heading", { name: /Dashboard|Good (morning|afternoon|evening)/ }).first()).toBeVisible();
  await expect(back).toHaveCount(0); // the dashboard is a menu page

  const menu = page.getByRole("navigation", { name: "Main menu" });
  await menu.getByRole("link", { name: "My Medical Records" }).click();
  await expect(page.getByRole("heading", { name: "My Medical Records" })).toBeVisible();
  await expect(back).toHaveCount(0);

  // A page reached from a link: Back returns to where we came from.
  await page.getByRole("link", { name: /Access history/i }).first().click();
  await expect(page.getByRole("heading", { name: "Access History" })).toBeVisible();
  await back.click();
  await expect(page).toHaveURL(/\/patient\/records$/);

  // Opened directly (nothing to go back to in the app): Back goes to the matching menu page.
  await page.goto("/patient/records/access");
  await expect(page.getByRole("heading", { name: "Access History" })).toBeVisible();
  await back.click();
  await expect(page).toHaveURL(/\/patient\/records$/);

  // A hospital page (reached from Book Appointment) has it too.
  await page.goto(`/hospitals/${e2e().partner_hospital.id}`);
  await expect(back).toBeVisible();
  await expect(page.getByRole("link", { name: "← All hospitals" })).toHaveCount(0); // the old link is only for logged-out visitors
});
