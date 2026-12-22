import { expect, test } from "@playwright/test";
import { API, bookAsPatient, cancelPatientBookings, e2e, login, patientToken, tomorrow } from "./helpers";

const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
const PASSWORD = "Start-pass-71!";

test("patient dashboard: Book Appointment menu, report download and the nearest hospital", async ({ browser, request }) => {
  // A fresh patient with one report (deleted by the next e2e_setup).
  const email = `e2e.new.dash.${Date.now()}@mediconnect.dev`;
  expect((await request.post(`${API}/api/auth/register/`, { data: { email, password: PASSWORD, first_name: "Dash", last_name: "Tester", phone: "9876543210", patient: { date_of_birth: "1995-05-01", gender: "female" } } })).status()).toBe(201);
  const token = (await (await request.post(`${API}/api/auth/login/`, { data: { email, password: PASSWORD } })).json()).access;
  const up = await request.post(`${API}/api/records/`, {
    headers: { Authorization: `Bearer ${token}` },
    multipart: { title: "Blood test", record_type: "lab_report", file: { name: "blood-test.pdf", mimeType: "application/pdf", buffer: PDF } },
  });
  expect(up.status()).toBe(201);

  // The browser is standing at the E2E partner hospital.
  const { lat, lng } = e2e().location;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, geolocation: { latitude: lat, longitude: lng }, permissions: ["geolocation"] });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/patient$/);

  await expect(page.getByText(/^Good (morning|afternoon|evening), Dash!/)).toBeVisible(); // same greeting for every role
  const menu = page.getByRole("navigation", { name: "Main menu" });
  await expect(menu.getByRole("link", { name: "Book Appointment" })).toHaveAttribute("href", "/doctors");

  // Recent medical reports: Download right from the dashboard.
  const reports = page.getByRole("region", { name: "Recent medical reports" });
  const [download] = await Promise.all([page.waitForEvent("download"), reports.getByRole("button", { name: "Download Blood test" }).click()]);
  expect(download.suggestedFilename()).toBe("blood-test.pdf");

  // Nearby hospitals: only after the patient asks, then the nearest one with distance and area.
  await page.getByRole("button", { name: "Use my location" }).click();
  const nearest = page.getByRole("link", { name: /Nearest to you/ });
  await expect(nearest).toContainText(e2e().partner_hospital.name);
  await expect(nearest).toContainText(/0\.0 km · .*Chennai/);
  await expect(nearest).toHaveAttribute("href", `/hospitals/${e2e().partner_hospital.id}`);
  await ctx.close();
});

test("an upcoming appointment shows where the hospital is: directions and a map", async ({ page, request }) => {
  await cancelPatientBookings(request);
  await bookAsPatient(request, undefined, "Directions test");
  await login(page, e2e().patient.email);
  await page.goto("/patient/appointments");
  const card = page.locator("li", { hasText: "Directions test" });
  await expect(card).toContainText("Chennai");

  // The E2E hospital's pin is verified, so directions go to its exact coordinates.
  const { lat, lng } = e2e().location;
  const directions = card.getByRole("link", { name: `Get directions to ${e2e().partner_hospital.name}` });
  await expect(directions).toHaveAttribute("href", `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${lat},${lng}`)}`);
  await expect(directions).toHaveAttribute("target", "_blank");

  await card.getByRole("button", { name: "Show on map" }).click();
  await expect(card.getByRole("region", { name: `Map of ${e2e().partner_hospital.name}` }).locator(".leaflet-container")).toBeVisible();
  await card.getByRole("button", { name: "Hide map" }).click();
  await expect(card.locator(".leaflet-container")).toHaveCount(0);
  await cancelPatientBookings(request);
});
test("a visit booked directly with a hospital that isn't on MediConnect shows how to get there", async ({ page, request }) => {
  // The mock-website hospital isn't a partner and its pin isn't verified, like MIOT. Patients book such hospitals
  // by phone or on their website (no requests through MediConnect since 2026-12-17) and add the visit for reminders.
  const headers = { Authorization: `Bearer ${await patientToken(request)}` };
  const mock = e2e().mock_hospital;
  const r = await request.post(`${API}/api/external-appointments/`, {
    headers, data: { hospital: mock.id, start: `${tomorrow()}T10:00:00+05:30`, notes: "Directions test" },
  });
  expect(r.status()).toBe(201);
  try {
    await login(page, e2e().patient.email);
    await page.goto("/patient/appointments");
    const card = page.locator(`#booked-direct-${(await r.json()).id}`);
    // Unverified pin: directions search the hospital's name and address instead of coordinates.
    const directions = card.getByRole("link", { name: `Get directions to ${mock.name}` });
    await expect(directions).toHaveAttribute("href", /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=E2E%20Mock%20Website%20Hospital/);
    await card.getByRole("button", { name: "Show on map" }).click();
    await expect(card.getByRole("region", { name: `Map of ${mock.name}` }).locator(".leaflet-container")).toBeVisible();
    await expect(card).toContainText("Approximate location");
  } finally {
    await request.delete(`${API}/api/external-appointments/${(await r.json()).id}/`, { headers });
  }
});