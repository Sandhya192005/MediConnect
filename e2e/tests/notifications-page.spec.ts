import { expect, test } from "@playwright/test";
import { bookAsPatient, cancelPatientBookings, clearNotifications, e2e, login, today } from "./helpers";

/**
 * Notifications page (owner request 2026-12-17): in every role's sidebar with the unread count; all notifications
 * by day, filters All / Recent (last 7 days) / Past, a date and a search (2026-12-22); opening one goes to its page.
 */
test("the Notifications page lists every notification and filters by recent, past, date and search", async ({ page, request }) => {
  await cancelPatientBookings(request);
  await clearNotifications(request, e2e().patient.email);
  const id = await bookAsPatient(request); // the doctor accepts: the patient gets "Appointment confirmed"

  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, e2e().patient.email);
  const link = page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: /^Notifications/ });
  await expect(link).toContainText(/\d/); // the unread count
  await link.click();
  await expect(page.getByRole("heading", { name: "Notifications", exact: true })).toBeVisible();
  const today_ = page.getByRole("region", { name: "Today" });
  await expect(today_.getByRole("listitem", { name: "Appointment confirmed" })).toBeVisible();

  const show = page.getByRole("group", { name: "Show" });
  await show.getByRole("button", { name: "Past" }).click();
  await expect(page.getByText("No notifications match")).toBeVisible();
  await show.getByRole("button", { name: "Recent" }).click();
  await expect(today_.getByRole("listitem", { name: "Appointment confirmed" })).toBeVisible();
  await show.getByRole("button", { name: "All" }).click();
  await page.getByLabel("Date").fill("2026-01-01");
  await expect(page.getByText("No notifications match")).toBeVisible();
  await page.getByLabel("Date").fill(today());
  await expect(today_.getByRole("listitem", { name: "Appointment confirmed" })).toBeVisible();
  await page.getByRole("button", { name: "Clear date" }).click();

  // Search (owner request 2026-12-22): words from the title or the message, any order and case.
  const search = page.getByRole("searchbox", { name: "Search notifications" });
  await search.fill("ACCEPTED confirmed"); // a word from the message and one from the title
  await expect(today_.getByRole("listitem", { name: "Appointment confirmed" })).toBeVisible();
  await expect(page.getByText(/matching$/)).toBeVisible();
  await search.fill("dental");
  await expect(page.getByText('Nothing matches "dental"')).toBeVisible();
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(today_.getByRole("listitem", { name: "Appointment confirmed" })).toBeVisible();

  // Opening it marks it read and goes to the appointment, outlined.
  await today_.getByRole("listitem", { name: "Appointment confirmed" }).first().getByRole("button").first().click();
  await expect(page).toHaveURL(new RegExp(`/patient/appointments#appointment-${id}$`));
  await expect(page.locator(`#appointment-${id}`)).toHaveClass(/highlight-flash/);
  await cancelPatientBookings(request);
});

test("every role has Notifications in its sidebar", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const email of [e2e().doctor.email, e2e().admin.email, e2e().platform.email]) {
    await login(page, email);
    await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: /^Notifications/ }).click();
    await expect(page.getByRole("heading", { name: "Notifications", exact: true })).toBeVisible();
    await expect(page.getByRole("searchbox", { name: "Search notifications" })).toBeVisible();
    await page.getByRole("button", { name: "Log out" }).first().click();
    await expect(page).toHaveURL(/\/login/);
  }
});
