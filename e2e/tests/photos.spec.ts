import { expect, test, type APIRequestContext } from "@playwright/test";
import { API, e2e, login, tokenFor } from "./helpers";

/**
 * Profile photos (2026-12-07): the top bar, patients see the doctor's photo, the doctor sees the patient's photo
 * by patient ID, and removing a photo brings the initials back. Photos are added through the API: the owner took
 * the upload card off the profile pages (2026-12-07).
 */

// A real 1×1 PNG: the server opens every upload as an image, so it must be a genuine picture.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

async function addPhoto(request: APIRequestContext, email: string) {
  const token = await tokenFor(request, email);
  const up = await request.post(`${API}/api/auth/me/photo/`, {
    headers: { Authorization: `Bearer ${token}` },
    multipart: { photo: { name: "me.png", mimeType: "image/png", buffer: PNG } },
  });
  expect(up.status()).toBe(201);
}

async function removePhoto(request: APIRequestContext, email: string) {
  const token = await tokenFor(request, email);
  await request.delete(`${API}/api/auth/me/photo/`, { headers: { Authorization: `Bearer ${token}` } });
}

test.afterAll(async ({ request }) => {
  // The E2E accounts are shared by every test: leave them without photos.
  await removePhoto(request, e2e().doctor.email);
  await removePhoto(request, e2e().patient.email);
});

test("patients see the doctor's photo and the doctor sees the patient's", async ({ page, request }) => {
  const d = e2e();
  await addPhoto(request, d.doctor.email);
  await addPhoto(request, d.patient.email);

  // The doctor: their own photo in the top bar, and the patient's photo when looking the patient up by ID.
  await login(page, d.doctor.email);
  await expect(page.getByTestId("topbar-photo")).toBeVisible();
  await page.goto(`/doctor/records?id=${d.patient.patient_id}`);
  await expect(page.getByRole("region", { name: "Patient" }).getByTestId("avatar-photo")).toBeVisible();

  // The patient sees the doctor's photo on the doctor's page (a public image link).
  await page.getByRole("button", { name: "Log out" }).click();
  await login(page, d.patient.email);
  await page.goto(`/doctors/${d.doctor.id}`);
  const photo = page.getByTestId("avatar-photo").first();
  await expect(photo).toBeVisible();
  expect(await photo.getAttribute("src")).toMatch(new RegExp(`/api/photos/\\d+/\\d+/$`));
  await expect(page.getByTestId("topbar-photo")).toBeVisible(); // and their own photo in the top bar
});

test("without a photo, initials are shown", async ({ page, request }) => {
  const d = e2e();
  await removePhoto(request, d.doctor.email);
  await login(page, d.doctor.email);
  await expect(page.getByTestId("topbar-photo")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Account menu for/ })).toContainText("ET");
});

test("every role adds, changes and removes its photo on Edit profile", async ({ page, request }) => {
  // Owner request 2026-12-22: the photo card is back, at the top of Edit profile (platform admin: Settings).
  const d = e2e();
  await removePhoto(request, d.doctor.email);
  await login(page, d.doctor.email);
  await page.goto("/settings");
  await expect(page.getByRole("region", { name: "Your photo" })).toHaveCount(0); // not on Settings
  await page.goto("/doctor/profile");
  await page.getByRole("button", { name: "Edit profile" }).click();
  const card = page.getByRole("region", { name: "Your photo" });
  await expect(card.getByTestId("avatar-photo")).toHaveCount(0);

  // Not a picture: refused with a plain message.
  await card.getByLabel("Upload photo").setInputFiles({ name: "notes.png", mimeType: "image/png", buffer: Buffer.from("just text") });
  await expect(card.getByRole("alert")).toContainText("real photo");

  await card.getByLabel("Upload photo").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: PNG });
  await expect(card.getByRole("status")).toHaveText("Your photo was saved.");
  await expect(card.getByTestId("avatar-photo")).toBeVisible();
  await expect(page.getByTestId("topbar-photo")).toBeVisible(); // the top bar shows it at once
  await expect(card.getByLabel("Change photo")).toBeAttached();

  page.once("dialog", (dialog) => dialog.accept());
  await card.getByRole("button", { name: "Remove" }).click();
  await expect(card.getByRole("status")).toHaveText("Your photo was removed.");
  await expect(page.getByTestId("topbar-photo")).toHaveCount(0);

  // A hospital account gets the same card for its logo.
  await page.getByRole("button", { name: "Log out" }).click();
  await login(page, d.admin.email);
  await page.goto("/admin/hospital");
  await page.getByRole("button", { name: "Edit profile" }).click();
  await expect(page.getByRole("region", { name: "Your logo" }).getByLabel("Upload logo")).toBeAttached();
});
