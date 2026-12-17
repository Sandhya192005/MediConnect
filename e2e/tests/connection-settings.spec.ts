import { expect, type APIRequestContext, test } from "@playwright/test";
import { API, e2e, login, uploadDocuments } from "./helpers";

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
