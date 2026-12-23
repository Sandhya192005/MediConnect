import { expect, test } from "@playwright/test";
import { API, e2e, login, patientToken, uploadDocuments } from "./helpers";

/**
 * Chat between a patient and a lab about one order (owner request 2026-12-23). A fresh connected lab; the E2E
 * patient books a test, opens Chat on My Lab Orders and asks a question; the lab sees "1 new" on Test Orders,
 * reads it and answers; the patient sees the answer. The order is cancelled at the end (the shared patient keeps
 * no open order); `e2e_cleanup` removes the lab.
 */
test("a patient and a lab chat about an order", async ({ page, request }) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  const lab = { email: `e2e.lab.${stamp}@mediconnect.dev`, name: `E2E Chat Lab ${stamp}`, password: "Lab-E2e-4821!" };
  expect((await request.post(`${API}/api/auth/register-provider/`, {
    data: { kind: "lab", email: lab.email, password: lab.password, name: lab.name, city: "Chennai", phone: "044 2000" },
  })).status()).toBe(201);
  const L = { Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email: lab.email, password: lab.password } })).json()).access}` };
  await uploadDocuments(request, L);
  const req = await (await request.post(`${API}/api/provider/connection/`, { headers: L, data: { address: "1 Test Street", phone: "044 2000" } })).json();
  const B = { Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email: e2e().platform.email, password: e2e().password } })).json()).access}` };
  expect((await request.post(`${API}/api/platform/provider-requests/${req.id}/approve/`, { headers: B, data: {} })).status()).toBe(200);
  const t = await (await request.post(`${API}/api/lab/tests/`, { headers: L, data: { name: "Thyroid profile", sample_type: "blood", price: "500", turnaround_hours: 12 } })).json();

  // The patient books it (through the API: the booking page has its own tests).
  const P = { Authorization: `Bearer ${await patientToken(request)}` };
  const found = await (await request.get(`${API}/api/labs/?q=${encodeURIComponent(lab.name)}`, { headers: P })).json();
  const order = await (await request.post(`${API}/api/labs/orders/`, { headers: P, data: { lab: found[0].id, tests: [t.id] } })).json();

  // The patient asks on My Lab Orders.
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, e2e().patient.email);
  await page.goto("/patient/lab-tests");
  const mine = page.locator(`#lab-order-${order.id}`);
  await mine.getByRole("button", { name: /^Chat: Thyroid profile/ }).click();
  const chat = page.getByRole("region", { name: `Chat with ${lab.name}` });
  await expect(chat).toContainText("About: Thyroid profile");
  await chat.getByLabel("Message").fill("Do I need to fast for the thyroid test?");
  await chat.getByRole("button", { name: "Send" }).click();
  await expect(chat.getByTestId("chat-message")).toContainText(["Do I need to fast for the thyroid test?"]);
  await expect(chat.getByTestId("chat-message").last()).toContainText("Sent");
  await page.getByRole("button", { name: "Log out" }).click();

  // The lab sees "1 new" on the order, reads it and answers.
  await login(page, lab.email, lab.password, "Lab");
  await page.getByRole("link", { name: "Test Orders", exact: true }).click();
  const row = page.locator(`#lab-order-${order.id}`);
  await expect(row.getByTestId("chat-unread")).toHaveText("1");
  await row.getByRole("button", { name: /^Chat: Esha/ }).click();
  const labChat = page.getByRole("region", { name: /^Chat with Esha/ });
  await expect(labChat.getByTestId("chat-message").first()).toContainText("Do I need to fast for the thyroid test?");
  await expect(row.getByTestId("chat-unread")).toHaveCount(0); // read now
  await labChat.getByLabel("Message").fill("No fasting needed. Come any time before 11 am.");
  await labChat.getByLabel("Message").press("Enter"); // Enter sends
  await expect(labChat.getByTestId("chat-message").last()).toContainText("No fasting needed.");
  await page.getByRole("button", { name: "Log out" }).click();

  // The patient sees the answer (and the question shows "Seen").
  await login(page, e2e().patient.email);
  await page.goto("/patient/lab-tests");
  await expect(mine.getByTestId("chat-unread")).toHaveText("1");
  await mine.getByRole("button", { name: /^Chat: Thyroid profile/ }).click();
  await expect(chat.getByTestId("chat-message").last()).toContainText(lab.name);
  await expect(chat.getByTestId("chat-message").last()).toContainText("No fasting needed.");
  await expect(chat.getByTestId("chat-message").first()).toContainText("Seen");

  // Delete chat (2026-12-23): gone from the patient's view only; the lab keeps its copy.
  page.once("dialog", (d) => d.accept());
  await chat.getByRole("button", { name: "Delete chat" }).click();
  await expect(chat.getByTestId("chat-message")).toHaveCount(0);
  await expect(chat).toContainText("Ask the lab about these tests");
  const L2 = await (await request.get(`${API}/api/lab/orders/${order.id}/messages/`, { headers: L })).json();
  expect(L2.messages).toHaveLength(2);

  // Leave the shared patient without an open order.
  expect((await request.post(`${API}/api/labs/orders/${order.id}/cancel/`, { headers: P })).status()).toBe(200);
});
