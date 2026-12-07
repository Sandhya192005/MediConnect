import { expect, test, type APIRequestContext } from "@playwright/test";
import { API, e2e, login, tokenFor } from "./helpers";

/**
 * Profile photos (2026-12-07): upload on My Profile, the top bar, patients see the doctor's photo,
 * the doctor sees the patient's photo by patient ID, refusals and Remove.
 */

// A real 1×1 PNG: the server opens every upload as an image, so it must be a genuine picture.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

async function removePhoto(request: APIRequestContext, email: string) {
  const token = await tokenFor(request, email);
  await request.delete(`${API}/api/auth/me/photo/`, { headers: { Authorization: `Bearer ${token}` } });
}

test.afterAll(async ({ request }) => {
  // The E2E accounts are shared by every test: leave them without photos.
  await removePhoto(request, e2e().doctor.email);
  await removePhoto(request, e2e().patient.email);
});

test("a doctor uploads a photo; patients see it and the doctor sees the patient's", async ({ page, request }) => {
  const d = e2e();
  await removePhoto(request, d.doctor.email);
  await removePhoto(request, d.patient.email);

  // The doctor uploads a photo on My Profile.
  await login(page, d.doctor.email);
  await page.goto("/doctor/profile");
  const card = page.getByRole("region", { name: "Profile photo" });
  await expect(card.getByTestId("avatar-photo")).toHaveCount(0);

  // Not a picture: refused with a plain message.
  await card.getByLabel("Upload photo").setInputFiles({ name: "notes.png", mimeType: "image/png", buffer: Buffer.from("just text") });
  await expect(card.getByRole("alert")).toContainText("real photo");

  await card.getByLabel("Upload photo").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: PNG });
  await expect(card.getByRole("status")).toHaveText("Your photo was saved.");
  await expect(card.getByTestId("avatar-photo")).toBeVisible();
  await expect(page.getByTestId("topbar-photo")).toBeVisible(); // the top bar shows it at once
  await expect(card.getByLabel("Change photo")).toBeAttached();

  // The patient's photo (added through the API): the doctor sees it when looking the patient up by ID.
  const patient = await tokenFor(request, d.patient.email);
  const up = await request.post(`${API}/api/auth/me/photo/`, {
    headers: { Authorization: `Bearer ${patient}` },
    multipart: { photo: { name: "me.png", mimeType: "image/png", buffer: PNG } },
  });
  expect(up.status()).toBe(201);
  await page.goto(`/doctor/records?id=${d.patient.patient_id}`);
  await expect(page.getByRole("region", { name: "Patient" }).getByTestId("avatar-photo")).toBeVisible();

  // Patients see the doctor's photo on the doctor's page (a public image link).
  await page.getByRole("button", { name: "Log out" }).click();
  await login(page, d.patient.email);
  await page.goto(`/doctors/${d.doctor.id}`);
  const photo = page.getByTestId("avatar-photo").first();
  await expect(photo).toBeVisible();
  expect(await photo.getAttribute("src")).toMatch(new RegExp(`/api/photos/\\d+/\\d+/$`));
  await expect(page.getByTestId("topbar-photo")).toBeVisible(); // and their own photo in the top bar
});

test("removing the photo brings the initials back", async ({ page, request }) => {
  const d = e2e();
  const token = await tokenFor(request, d.doctor.email);
  await request.post(`${API}/api/auth/me/photo/`, {
    headers: { Authorization: `Bearer ${token}` },
    multipart: { photo: { name: "me.png", mimeType: "image/png", buffer: PNG } },
  });
  await login(page, d.doctor.email);
  await page.goto("/doctor/profile");
  const card = page.getByRole("region", { name: "Profile photo" });
  await expect(card.getByTestId("avatar-photo")).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await card.getByRole("button", { name: "Remove" }).click();
  await expect(card.getByRole("status")).toHaveText("Your photo was removed.");
  await expect(card.getByTestId("avatar-photo")).toHaveCount(0);
  await expect(page.getByTestId("topbar-photo")).toHaveCount(0);
  await expect(card.getByLabel("Upload photo")).toBeAttached();
});
