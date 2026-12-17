import { expect, type APIRequestContext, test } from "@playwright/test";
import { API, e2e, login, uploadDocuments, chooseRequestKind } from "./helpers";

/**
 * Settings → MediConnect connection (owner request 2026-12-17): a new lab requests a connection from Settings,
 * withdraws it, gets connected, then leaves MediConnect with a reason. `manage.py e2e_cleanup` removes the lab.
 */
const token = async (request: APIRequestContext, email: string, password: string) =>
  ({ Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email, password } })).json()).access}` });

test("a lab requests, withdraws and leaves its MediConnect connection from Settings", async ({ page, request }) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const lab = { email: `e2e.lab.${stamp}@mediconnect.dev`, name: `E2E Settings Lab ${stamp}`, password: "Lab-E2e-4821!" };
  expect((await request.post(`${API}/api/auth/register-provider/`, { data: { kind: "lab", ...lab, city: "Chennai", phone: "044 2000" } })).status()).toBe(201);
  const L = await token(request, lab.email, lab.password);
  await uploadDocuments(request, L);

  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, lab.email, lab.password, "Lab");
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Settings" }).click();
  const box = page.getByRole("group", { name: "MediConnect connection" });
  await expect(box).toContainText("Not connected to MediConnect yet");

  // Request from Settings, then withdraw it.
  await box.getByRole("button", { name: "Request connection" }).click();
  await box.getByLabel("Lab address").fill("1 Test Street, Anna Nagar");
  await box.getByRole("button", { name: "Send request" }).click();
  await expect(box).toContainText("Waiting for MediConnect to connect your lab");
  await box.getByRole("button", { name: "Withdraw request" }).click();
  await expect(box).toContainText("Not connected to MediConnect yet");
  await expect(box.getByRole("button", { name: "Request connection" })).toBeVisible();

  // Connected (asked again and approved), then leaves with a reason.
  const req = await (await request.post(`${API}/api/provider/connection/`, { headers: L, data: { address: "1 Test Street, Anna Nagar", phone: "044 2000" } })).json();
  const B = await token(request, e2e().platform.email, e2e().password);
  expect((await request.post(`${API}/api/platform/provider-requests/${req.id}/approve/`, { headers: B, data: {} })).status()).toBe(200);
  await page.reload();
  await expect(box).toContainText("Connected to MediConnect");
  await box.getByRole("button", { name: "Leave MediConnect" }).click();
  const form = box.getByRole("form", { name: "Leave MediConnect" });
  await expect(form.getByRole("button", { name: "Leave MediConnect" })).toBeDisabled(); // a reason is needed
  await form.getByLabel(/Why are you leaving/).fill("Moving to a new building");
  await form.getByRole("button", { name: "Leave MediConnect" }).click();
  await expect(box).toContainText("You left MediConnect");
  await expect(box.getByRole("button", { name: "Ask again" })).toBeVisible();
  expect((await (await request.get(`${API}/api/provider/connection/`, { headers: L })).json()).connected).toBe(false);
});

test("a connected hospital sees Leave MediConnect in Settings", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, e2e().admin.email);
  await page.goto("/settings");
  const box = page.getByRole("group", { name: "MediConnect connection" });
  await expect(box).toContainText("Connected to MediConnect");
  await expect(box.getByRole("button", { name: "Leave MediConnect" })).toBeVisible();
});

test("a new doctor sends documents, is connected by MediConnect, then can be booked and open records", async ({ page, request }) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const doc = { email: `e2e.doc.${stamp}@mediconnect.dev`, password: "Doc-E2e-4821!" };
  expect((await request.post(`${API}/api/auth/register/`, { data: { ...doc, first_name: "Nila", last_name: `Doc${stamp}`, role: "doctor" } })).status()).toBe(201);
  const D = await token(request, doc.email, doc.password);
  // Not connected yet: no patient records by ID.
  const pid = e2e().patient.patient_id;
  expect((await request.get(`${API}/api/records/patients/${pid}/`, { headers: D })).status()).toBe(403);
  await uploadDocuments(request, D);

  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, doc.email, doc.password, "Doctor");
  const notice = page.getByRole("region", { name: "MediConnect connection" });
  await expect(notice).toContainText("Not connected to MediConnect yet");
  await notice.getByRole("link", { name: "Connect in Settings" }).click();
  const box = page.getByRole("group", { name: "MediConnect connection" });
  await expect(box).toContainText("patients can't book you");
  await box.getByRole("button", { name: "Request connection" }).click();
  await expect(box.getByText(/Medical council registration/).first()).toBeVisible();
  await box.getByRole("button", { name: "Send request" }).click();
  await expect(box).toContainText("Waiting for MediConnect to check your documents");
  await box.getByRole("button", { name: "Withdraw request" }).click();
  await expect(box.getByRole("button", { name: "Ask again" })).toBeVisible();

  // Asked again; the platform admin approves it on Connection Requests (Doctors section).
  expect((await request.post(`${API}/api/doctors/me/connection/`, { headers: D, data: {} })).status()).toBe(201);
  await page.getByRole("button", { name: "Log out" }).click();
  await login(page, e2e().platform.email);
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Connection Requests" }).click();
  await expect(page.getByRole("heading", { name: "Connection Requests" })).toBeVisible();
  await expect(page.getByTestId("waiting-doctors")).toBeVisible(); // the badge on Doctors
  await chooseRequestKind(page, "Doctors");
  const card = page.getByRole("listitem", { name: `Dr. Nila Doc${stamp}` });
  await expect(card).toContainText("Medical council registration");
  await card.getByRole("link", { name: `View details: Dr. Nila Doc${stamp}` }).click();
  await expect(page.getByText("Not connected · Request waiting")).toBeVisible();
  await expect(page.getByRole("region", { name: "Documents" })).toContainText("Government photo ID");
  await page.getByRole("link", { name: "Connection Requests" }).first().click();
  await chooseRequestKind(page, "Doctors");
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(card).toHaveCount(0); // gone from "Waiting"
  expect((await request.get(`${API}/api/records/patients/${pid}/`, { headers: D })).status()).toBe(200);
  expect((await (await request.get(`${API}/api/doctors/me/connection/`, { headers: D })).json()).connected).toBe(true);

  // Connected Doctors (same page as Connected Labs): listed, View details, then Disconnect with a reason.
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Connected Doctors" }).click();
  await page.getByLabel("Search connected doctors").fill(`Doc${stamp}`);
  const row = page.getByRole("listitem", { name: `Dr. Nila Doc${stamp}` });
  await row.getByRole("link", { name: `View Dr. Nila Doc${stamp}` }).click();
  await expect(page.getByRole("heading", { name: `Dr. Nila Doc${stamp}` })).toBeVisible();
  await expect(page.getByRole("region", { name: "Documents" })).toContainText("Medical council registration");
  await page.getByRole("link", { name: "Connected Doctors" }).first().click();
  await page.getByLabel("Search connected doctors").fill(`Doc${stamp}`);
  await row.getByRole("button", { name: "Disconnect" }).click();
  await row.getByLabel(`Reason for disconnecting Dr. Nila Doc${stamp}`).fill("Registration expired");
  await row.getByRole("button", { name: "Disconnect" }).click();
  await expect(row).toHaveCount(0);
  expect((await (await request.get(`${API}/api/doctors/me/connection/`, { headers: D })).json()).connected).toBe(false);
});
