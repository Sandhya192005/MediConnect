import { expect, type APIRequestContext, test } from "@playwright/test";
import { API, e2e, login, uploadDocuments } from "./helpers";

/**
 * Hospital ↔ pharmacy / lab connections (owner request 2026-12-01, phase 1). The E2E Partner Hospital invites
 * a fresh pharmacy, which accepts; a fresh lab asks the hospital, which declines with a note; then the hospital
 * disconnects the pharmacy with a reason. `manage.py e2e_cleanup` removes the test businesses and their links.
 */
async function connectedBusiness(request: APIRequestContext, kind: "pharmacy" | "lab", stamp: number) {
  const biz = { email: `e2e.${kind}.${stamp}@mediconnect.dev`, name: `E2E Link ${kind === "lab" ? "Lab" : "Pharmacy"} ${stamp}`, password: "Biz-E2e-4821!" };
  expect((await request.post(`${API}/api/auth/register-provider/`, {
    data: { kind, email: biz.email, password: biz.password, name: biz.name, city: "Chennai", phone: "044 2000" },
  })).status()).toBe(201);
  const T = { Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email: biz.email, password: biz.password } })).json()).access}` };
  await uploadDocuments(request, T);
  const req = await (await request.post(`${API}/api/provider/connection/`, { headers: T, data: { address: "1 Test Street", phone: "044 2000" } })).json();
  const B = { Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email: e2e().platform.email, password: e2e().password } })).json()).access}` };
  expect((await request.post(`${API}/api/platform/provider-requests/${req.id}/approve/`, { headers: B, data: {} })).status()).toBe(200);
  return biz;
}

test("hospitals connect with pharmacies and labs: invite, accept, decline, disconnect", async ({ page, request }) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const shop = await connectedBusiness(request, "pharmacy", stamp);
  const lab = await connectedBusiness(request, "lab", stamp);
  const hospital = e2e().partner_hospital.name;
  await page.setViewportSize({ width: 1280, height: 900 });

  // The hospital invites the pharmacy.
  await login(page, e2e().admin.email);
  const menu = page.getByRole("navigation", { name: "Main menu" });
  await menu.getByRole("link", { name: "Connect Pharmacy" }).click();
  await page.getByLabel("Search pharmacies").fill(shop.name);
  const found = page.getByRole("listitem", { name: `Find ${shop.name}` });
  await found.getByRole("button", { name: "Connect" }).click();
  await found.getByLabel(`Message to ${shop.name}`).fill("Our patients often come to you");
  await found.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByRole("status")).toContainText(`Request sent to ${shop.name}`);
  await expect(found.getByText("Waiting for an answer")).toBeVisible();
  await expect(page.getByRole("region", { name: /^Sent requests/ }).getByRole("listitem", { name: shop.name })).toBeVisible();
  await page.getByRole("button", { name: "Log out" }).click();

  // The pharmacy accepts.
  await login(page, shop.email, shop.password, "Pharmacy");
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Connected Hospitals" }).click();
  const invite = page.getByRole("region", { name: /^Requests for you/ }).getByRole("listitem", { name: hospital });
  await expect(invite).toContainText("Our patients often come to you");
  await invite.getByRole("button", { name: "Accept" }).click();
  await expect(page.getByRole("region", { name: /^Connected \(/ }).getByRole("listitem", { name: hospital })).toBeVisible();
  await page.getByRole("button", { name: "Log out" }).click();

  // The lab asks the hospital.
  await login(page, lab.email, lab.password, "Lab");
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Connected Hospitals" }).click();
  await page.getByLabel("Search hospitals").fill(hospital);
  const h = page.getByRole("listitem", { name: `Find ${hospital}` });
  await h.getByRole("button", { name: "Connect" }).click();
  await h.getByRole("button", { name: "Send request" }).click();
  await expect(h.getByText("Waiting for an answer")).toBeVisible();
  await page.getByRole("button", { name: "Log out" }).click();

  // The hospital declines the lab with a note, and disconnects the pharmacy with a reason.
  await login(page, e2e().admin.email);
  await menu.getByRole("link", { name: "Connect Labs" }).click();
  const ask = page.getByRole("region", { name: /^Requests for you/ }).getByRole("listitem", { name: lab.name });
  await ask.getByRole("button", { name: "Decline" }).click();
  await ask.getByLabel(`Reason for declining ${lab.name}`).fill("We have our own lab");
  await ask.getByRole("button", { name: "Decline" }).click();
  await expect(page.getByRole("region", { name: /^Past/ }).getByRole("listitem", { name: lab.name })).toContainText("We have our own lab");

  await menu.getByRole("link", { name: "Connect Pharmacy" }).click();
  const linked = page.getByRole("region", { name: /^Connected \(/ }).getByRole("listitem", { name: shop.name });
  await linked.getByRole("button", { name: "Disconnect" }).click();
  await linked.getByLabel(`Reason for disconnecting ${shop.name}`).fill("Test finished");
  await linked.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByRole("region", { name: /^Past/ }).getByRole("listitem", { name: shop.name })).toContainText("Test finished");
});
