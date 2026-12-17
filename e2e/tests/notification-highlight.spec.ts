import { expect, test } from "@playwright/test";
import { bookAsPatient, cancelPatientBookings, clearNotifications, e2e, login } from "./helpers";

/**
 * Notifications open the exact item (owner request 2026-12-17, phase 2): the link ends in "#appointment-<id>",
 * the list outlines that appointment, and clicking the notification again on the same page outlines it again.
 */
test("a notification opens My Appointments with that appointment outlined", async ({ page, request }) => {
  await cancelPatientBookings(request);
  await clearNotifications(request, e2e().patient.email);
  const id = await bookAsPatient(request); // the doctor accepts: the patient gets "Appointment confirmed"

  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, e2e().patient.email);
  const bell = page.getByRole("button", { name: /Notifications/ });
  await bell.click();
  await page.getByText("Appointment confirmed").first().click();
  await expect(page).toHaveURL(new RegExp(`/patient/appointments#appointment-${id}$`));
  const item = page.locator(`#appointment-${id}`);
  await expect(item).toHaveClass(/highlight-flash/);
  await expect(item).not.toHaveClass(/highlight-flash/, { timeout: 8000 }); // only for a few seconds

  // Already on the page: the same notification outlines it again.
  await bell.click();
  await page.getByText("Appointment confirmed").first().click();
  await expect(item).toHaveClass(/highlight-flash/);
  await cancelPatientBookings(request);
});
