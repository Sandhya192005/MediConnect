import { expect, type APIRequestContext, test } from "@playwright/test";
import { API, e2e, login, patientToken, uploadDocuments } from "./helpers";

/**
 * Connections phase 4 (owner request 2026-12-01): a lab connected with the E2E Partner Hospital sees the tests
 * that hospital's doctors recommended and the patient booked there, with its revenue; the
 * hospital sees the same requests and the total revenue only. A test the patient booked on their own is never
 * included. `manage.py e2e_cleanup` removes the lab with its orders and bills.
 */
const token = async (request: APIRequestContext, email: string, password: string) =>
  ({ Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email, password } })).json()).access}` });

test("a connected lab and hospital see the hospital's referred tests", async ({ page, request }) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const lab = { email: `e2e.lab.${stamp}@mediconnect.dev`, name: `E2E Report Lab ${stamp}`, password: "Lab-E2e-4821!" };
  expect((await request.post(`${API}/api/auth/register-provider/`, { data: { kind: "lab", ...lab, city: "Chennai", phone: "044 2000" } })).status()).toBe(201);
  const L = await token(request, lab.email, lab.password);
  await uploadDocuments(request, L);
  const req = await (await request.post(`${API}/api/provider/connection/`, { headers: L, data: { address: "1 Test Street", phone: "044 2000" } })).json();
  const B = await token(request, e2e().platform.email, e2e().password);
  expect((await request.post(`${API}/api/platform/provider-requests/${req.id}/approve/`, { headers: B, data: {} })).status()).toBe(200);
  const cbc = await (await request.post(`${API}/api/lab/tests/`, { headers: L, data: { name: "Complete blood count", sample_type: "blood", price: "400", turnaround_hours: 12 } })).json();
  // Connected: the lab asks, the hospital accepts.
  const hospitalId = e2e().partner_hospital.id;
  const link = await (await request.post(`${API}/api/provider/hospital-links/`, { headers: L, data: { hospital: hospitalId } })).json();
  const H = await token(request, e2e().admin.email, e2e().password);
  expect((await request.post(`${API}/api/hospital-admin/provider-links/${link.id}/accept/`, { headers: H, data: {} })).status()).toBe(200);
  // They agree the hospital gets 10 % (before any bill, so the bill below is shared).
  const ag = await (await request.post(`${API}/api/hospital-admin/provider-links/${link.id}/share/`, { headers: H, data: { hospital_percent: "10" } })).json();
  expect((await request.post(`${API}/api/provider/hospital-links/${link.id}/share/accept/`, { headers: L, data: { agreement: ag.pending.id } })).status()).toBe(200);

  // The E2E doctor (E2E Partner Hospital) recommends a CBC; the patient books it at this lab; the lab bills it.
  const D = await token(request, e2e().doctor.email, e2e().password);
  const rec = await (await request.post(`${API}/api/labs/recommendations/`, { headers: D, data: { patient_id: e2e().patient.patient_id, tests: ["Complete blood count"] } })).json();
  expect(rec.hospital_name).toBe(e2e().partner_hospital.name);
  const P = { Authorization: `Bearer ${await patientToken(request)}` };
  const order = await (await request.post(`${API}/api/labs/orders/`, { headers: P, data: { lab: (await (await request.get(`${API}/api/provider/profile/`, { headers: L })).json()).id, tests: [cbc.id], recommendation: rec.id } })).json();
  expect((await request.post(`${API}/api/lab/bills/`, { headers: L, data: { order: order.id } })).status()).toBe(201);
  // The patient also books a test on their own: never part of the hospital's details.
  const own = await (await request.post(`${API}/api/labs/orders/`, { headers: P, data: { lab: order.lab.id, tests: [cbc.id] } })).json();

  // The lab's view: one request, in progress, payment pending, ₹400 revenue and ₹400 pending.
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, lab.email, lab.password, "Lab");
  // Dashboard and Test Orders split hospital customers from the lab's own (2026-12-16): one of each here.
  await expect(page.getByText("From hospitals", { exact: true })).toBeVisible();
  // Hospital shares (2026-12-16): one row per connected hospital, ₹400 revenue from its patient's pending bill.
  const shareRow = page.getByRole("region", { name: /^Hospital shares/ }).getByRole("row", { name: e2e().partner_hospital.name });
  await expect(shareRow).toContainText("10% to the hospital");
  await expect(shareRow).toContainText("₹400.00");
  await expect(page.getByText(/From hospitals ₹0\.00 · your own ₹0\.00/)).toBeVisible(); // nothing paid yet
  // Revenue page (2026-12-16): ₹400 in total, split 90 % lab / 10 % hospital (the share is worked out in the background).
  await expect.poll(async () => Number((await (await request.get(`${API}/api/lab/revenue/`, { headers: L })).json()).hospitals[0]?.share), { timeout: 20_000 }).toBe(40);
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Revenue" }).click();
  await expect(page.getByTestId("revenue-total")).toHaveText("₹400.00");
  const who = page.getByRole("region", { name: "Who gets what" });
  await expect(who.getByRole("row", { name: lab.name })).toContainText("₹360.00");
  await expect(who.getByRole("row", { name: lab.name })).toContainText("90%");
  await expect(who.getByTestId("self-share")).toContainText(`90% with ${e2e().partner_hospital.name}`);
  await expect(who.getByTestId("self-share")).toContainText("100% of your own customers");
  await expect(who.getByRole("row", { name: e2e().partner_hospital.name })).toContainText("accepted · your lab 90%");
  await expect(who.getByRole("row", { name: e2e().partner_hospital.name })).toContainText("₹40.00");
  await expect(page.getByRole("img", { name: /^Revenue split:/ })).toBeVisible();
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Dashboard" }).click();
  // The request cards open Patients on that tab (owner request 2026-12-16): All, From hospitals, Your own customers.
  await page.getByRole("link", { name: "Open patients" }).nth(2).click();
  await expect(page).toHaveURL(/\/lab\/patients\?source=own/);
  await expect(page.getByRole("tab", { name: /^My Own Customers/ })).toHaveAttribute("aria-selected", "true");
  // Test Orders keeps its own tabs.
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Test Orders" }).click();
  await page.getByRole("tab", { name: "My Own Customers (1)" }).click();
  await expect(page.getByRole("tab", { name: "My Own Customers (1)" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab", { name: "Customers from Hospital (1)" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "All Customers (2)" })).toBeVisible();
  await page.getByRole("tab", { name: "Customers from Hospital (1)" }).click();
  await expect(page.getByRole("region", { name: "Orders (1)" })).toBeVisible();
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Connected Hospitals" }).click();
  await page.getByRole("link", { name: `View ${e2e().partner_hospital.name}` }).click();
  const row = page.getByRole("listitem", { name: `Test request ${order.id}` });
  await expect(row).toContainText(e2e().patient.patient_id);
  await expect(row).toContainText("Complete blood count");
  await expect(row.getByTestId("test-status")).toHaveText("In Progress");
  await expect(row.getByTestId("payment-status")).toHaveText("Payment pending");
  await expect(page.getByRole("listitem", { name: `Test request ${own.id}` })).toHaveCount(0);
  await expect(page.getByText("Total revenue").locator("..")).toContainText("₹400");
  await expect(page.getByText("Received", { exact: true })).toHaveCount(0); // no Received card (2026-12-16)

  // A walk-in whose prescription names the hospital (2026-12-02): the lab records it at its counter.
  // Since 2026-12-15 it is "Add report and bill" on the patient's page (report + bill in one step).
  await page.goto(`/lab/patients/${e2e().patient.patient_id}`);
  await page.getByRole("button", { name: "Add report and bill" }).click();
  const walkIn = page.getByRole("form", { name: "Walk-in patient report" });
  await walkIn.getByLabel("Test 1", { exact: true }).fill("Complete blood count");
  await expect(walkIn.getByLabel("Test 1 price")).toHaveValue(/^400/); // filled in from the lab's price list
  await walkIn.getByLabel("Report file").setInputFiles({ name: "cbc.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% e2e\n") });
  await walkIn.getByLabel(/^Prescription from/).selectOption({ label: e2e().partner_hospital.name });
  await walkIn.getByLabel(/^Phone/).fill("98400 33333");
  await walkIn.getByLabel(/^Address/).fill("8, Lake Road, Chennai");
  await walkIn.getByRole("button", { name: "Save report and bill" }).click();
  await expect(page.getByRole("status")).toContainText("waiting for payment");
  await expect(page.getByRole("row", { name: /Bill [A-Z]/ }).first()).toContainText(e2e().partner_hospital.name);
  // On Patients it is under Customers from Hospital.
  await page.goto("/lab/patients");
  await page.getByRole("tab", { name: /^Customers from Hospital/ }).click();
  await expect(page.getByRole("listitem").filter({ hasText: e2e().patient.patient_id })).toContainText(e2e().partner_hospital.name);
  await page.goto(`/lab/hospitals/${link.id}`);
  const counter = page.getByRole("listitem", { name: /^Test request / }).filter({ hasText: "recorded by the lab" });
  await expect(counter).toHaveCount(1);
  await expect(counter).toContainText(e2e().patient.patient_id);
  await page.getByRole("button", { name: "Log out" }).click();

  // The hospital's view: the same request, the revenue, never the lab's Received / Pending.
  await login(page, e2e().admin.email);
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Connect Labs" }).click();
  await page.getByRole("link", { name: `View ${lab.name}` }).click();
  // No long Test requests list here: each patient's tests are inside their page (2026-12-16).
  await expect(page.getByRole("region", { name: /^Test requests \(/ })).toHaveCount(0);
  await expect(page.getByText("Received", { exact: true })).toHaveCount(0);

  // Customers from the hospital (2026-12-16), like Patient Management: phone, address, Open bill, Open.
  const customers = page.getByRole("region", { name: /^Customers from your hospital/ });
  const customer = customers.getByRole("listitem", { name: "Esha Patient" });
  await expect(customer).toContainText("98400 33333 · 8, Lake Road, Chennai");
  await customer.getByRole("link", { name: /^Open bill / }).click();
  await expect(page.getByTestId("slip-total")).toContainText("400");
  await page.goBack();
  await customers.getByRole("link", { name: "Open Esha Patient" }).click();
  const card = page.getByRole("region", { name: "Customer" });
  await expect(card).toContainText(e2e().patient.patient_id);
  await expect(card).toContainText("98400 33333");
  await expect(card).not.toContainText("Received");
  await expect(page.getByRole("listitem", { name: `Test request ${order.id}` })).toContainText("Complete blood count");
  await expect(page.getByRole("listitem", { name: /^Test request / }).filter({ hasText: "recorded by the lab" })).toHaveCount(1);
  const bills = page.getByRole("region", { name: /^Bills \(/ });
  await expect(bills.getByRole("row", { name: /^Bill [A-Z0-9]+-\d{4}-/ }).first()).toContainText("Complete blood count");
  await bills.getByRole("link", { name: "Open bill" }).first().click();
  await expect(page.getByTestId("slip-total")).toBeVisible();

  // Leave the shared patient without open orders (the bill and orders go with the lab in e2e_cleanup).
  await request.post(`${API}/api/labs/orders/${own.id}/cancel/`, { headers: P });
});
