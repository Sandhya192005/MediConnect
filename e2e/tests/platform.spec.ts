import { expect, test } from "@playwright/test";
import { API, e2e, login, chooseRequestKind } from "./helpers";

test("platform admin sees platform totals, usage charts and hospital growth", async ({ page }) => {
  await login(page, e2e().platform.email);
  await expect(page.getByText("Platform overview")).toBeVisible();
  await expect(page.getByText(/^Good (morning|afternoon|evening), Priya!/)).toBeVisible(); // same greeting for every role

  // Totals for the whole platform, with the growth line under each.
  for (const label of ["Patient accounts", "Doctor accounts", "Connected Hospitals", "Hospital accounts", "Appointments this month"]) {
    await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
  }
  await expect(page.getByRole("region", { name: "Platform usage" }).getByRole("img", { name: /Active patients and doctors/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Recent activity" })).toBeVisible();

  // Reports & Analytics: usage and hospital growth, with the connected hospitals table.
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Reports & Analytics" }).click();
  await expect(page.getByRole("heading", { name: "Reports & Analytics" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Platform usage" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Hospital growth" })).toBeVisible();
  await expect(page.getByRole("img", { name: /Connected Hospitals at the end of each month, last 12 months/ })).toBeVisible();
  await expect(page.getByRole("img", { name: /Connected Hospitals and hospital accounts/ })).toBeVisible();
  const table = page.getByRole("region", { name: /^Connected Hospitals \(/ });
  const partnerRow = table.getByRole("row", { name: /E2E Partner Hospital/ });
  await expect(partnerRow).toBeVisible();
  await expect(partnerRow.getByText("Yes")).toBeVisible(); // it has a hospital login (e2e.admin)

  // Changing the period reloads the charts for that range.
  await page.getByRole("button", { name: "24 months" }).click();
  await expect(page.getByRole("img", { name: /Connected Hospitals at the end of each month, last 24 months/ })).toBeVisible();
});

test("hospital admins don't get the platform reports", async ({ page }) => {
  await login(page, e2e().admin.email);
  const menu = page.getByRole("navigation", { name: "Main menu" });
  await expect(menu.getByRole("link", { name: "Reports & Analytics" })).toHaveCount(0);
  await page.goto("/admin/reports");
  // A hospital account gets its own hospital's reports at the same address (2026-11-20), never the platform's.
  await expect(page.getByRole("heading", { name: "Reports", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Hospital growth" })).toHaveCount(0);
});

test("a signed-up hospital sends its documents and asks to connect; the platform admin asks for changes, declines, approves, then disconnects it", async ({ page, browser, request }) => {
  const stamp = Date.now();
  const name = `E2E Signup Hospital ${stamp}`; // removed by e2e_setup / e2e_cleanup
  const email = `e2e.new.hospital.${stamp}@mediconnect.dev`;
  const password = "Strong@pass1";
  expect((await request.post(`${API}/api/auth/register-hospital/`, {
    data: { first_name: "Lalitha", email, password, hospital_name: name, hospital_city: "Chennai" },
  })).status()).toBe(201);

  // The hospital asks to connect from its dashboard.
  const hospitalCtx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const hospital = await hospitalCtx.newPage();
  await hospital.goto("/login");
  await hospital.getByRole("tab", { name: "Hospital" }).click();
  await hospital.getByLabel("Email").fill(email);
  await hospital.getByLabel("Password", { exact: true }).fill(password);
  await hospital.getByRole("button", { name: "Log in" }).click();
  const box = hospital.getByRole("region", { name: "Connection" });
  await box.getByRole("button", { name: "Request connection" }).click();
  await box.getByLabel("Hospital address").fill("Lake Road, Anna Nagar");
  await box.getByLabel("Hospital phone").fill("044 1234 5678");
  await box.getByLabel(/Message to MediConnect/).fill("We have 3 doctors");
  // Documents first (owner request 2026-12-04): sending without the required ones is refused.
  await box.getByRole("button", { name: "Send request" }).click();
  await expect(box).toContainText("Upload these documents first: Clinical Establishment registration certificate, Biomedical waste authorisation (TNPCB).");
  const pdf = (n: string) => ({ name: n, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% e2e test document\n%%EOF\n") });
  const docs = box.getByRole("region", { name: "Documents" });
  await docs.getByLabel("Upload Clinical Establishment registration certificate").setInputFiles(pdf("ce-certificate.pdf"));
  await expect(docs.getByRole("listitem", { name: "Clinical Establishment registration certificate" })).toContainText("ce-certificate.pdf");
  await docs.getByLabel("Upload Biomedical waste authorisation (TNPCB)").setInputFiles(pdf("bmw.pdf"));
  await expect(docs.getByRole("listitem", { name: "Biomedical waste authorisation (TNPCB)" })).toContainText("bmw.pdf");
  await box.getByRole("button", { name: "Send request" }).click();
  await expect(box).toContainText("Waiting for MediConnect to connect your hospital");

  // The platform admin opens the documents, then asks for changes with a note...
  await login(page, e2e().platform.email);
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Connection Requests" }).click();
  await expect(page.getByRole("heading", { name: "Connection Requests" })).toBeVisible();
  // Doctors · Hospitals · Pharmacies · Labs, each with a badge of how many are waiting (owner request 2026-12-17).
  await expect(page.getByTestId("waiting-hospitals")).toBeVisible();
  await chooseRequestKind(page, "Hospitals");
  await expect(page.getByRole("button", { name: /^Waiting \(\d+\)$/ })).toHaveAttribute("aria-pressed", "true");
  const card = page.getByRole("listitem", { name });
  await expect(card).toContainText("We have 3 doctors");
  await card.getByRole("button", { name: "Open Clinical Establishment registration certificate" }).click();
  const viewer = page.getByRole("dialog", { name: "Clinical Establishment registration certificate" });
  await expect(viewer).toContainText("ce-certificate.pdf");
  await expect(viewer.locator('iframe[src^="blob:"]')).toHaveCount(1); // the private file, fetched with the token
  await viewer.getByRole("button", { name: "Close" }).click();
  // View details before deciding (owner request 2026-12-17): the full profile and the documents, then back.
  await card.getByRole("link", { name: `View details: ${name}` }).click();
  await expect(page.getByText("Not connected · Request waiting")).toBeVisible();
  const docsBox = page.getByRole("region", { name: "Documents" });
  await expect(docsBox).toContainText("Clinical Establishment registration certificate");
  await docsBox.getByRole("button", { name: "Open Clinical Establishment registration certificate" }).click();
  await expect(page.getByRole("dialog", { name: "Clinical Establishment registration certificate" })).toContainText("ce-certificate.pdf");
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await page.getByRole("link", { name: "Connection Requests" }).first().click();
  await chooseRequestKind(page, "Hospitals");
  await card.getByRole("button", { name: "Ask for changes" }).click();
  await expect(page.getByText(/Tell the hospital what to fix/)).toBeVisible();
  await card.getByLabel(`Note to ${name}`).fill("Please add your Fire NOC.");
  await card.getByRole("button", { name: "Ask for changes" }).click();
  await expect(card).toHaveCount(0); // gone from "Waiting"

  // ...the hospital sees the note, adds the document and sends the same request again...
  await hospital.reload();
  await expect(box).toContainText("MediConnect asked for changes");
  await expect(box).toContainText("Please add your Fire NOC.");
  await box.getByRole("button", { name: "Fix and send again" }).click();
  await docs.getByLabel("Upload Fire NOC").setInputFiles(pdf("fire-noc.pdf"));
  await expect(docs.getByRole("listitem", { name: "Fire NOC" })).toContainText("fire-noc.pdf");
  await box.getByRole("button", { name: "Send again" }).click();
  await expect(box).toContainText("Waiting for MediConnect");

  // ...the platform admin declines with a reason...
  await page.reload();
  await chooseRequestKind(page, "Hospitals");
  await expect(card.getByRole("button", { name: "Open Fire NOC" })).toBeVisible();
  await card.getByRole("button", { name: "Decline" }).click();
  await expect(page.getByText(/Tell the hospital why/)).toBeVisible(); // (not getByRole("alert"): Next.js has an empty one too)
  await card.getByLabel(`Note to ${name}`).fill("Please add the full street address.");
  await card.getByRole("button", { name: "Decline" }).click();
  await expect(card).toHaveCount(0);

  // ...the hospital sees why and asks again (its documents are kept)...
  await hospital.reload();
  await expect(box).toContainText("Please add the full street address.");
  await box.getByRole("button", { name: "Ask again" }).click();
  await box.getByLabel("Hospital address").fill("Lake Road, Anna Nagar, Chennai");
  await box.getByRole("button", { name: "Send request" }).click();
  await expect(box).toContainText("Waiting for MediConnect");

  // ...and is approved: patients can now see it, and the banner is gone.
  await page.reload();
  await chooseRequestKind(page, "Hospitals");
  await page.getByRole("listitem", { name }).getByRole("button", { name: "Approve" }).click();
  await expect(page.getByRole("listitem", { name })).toHaveCount(0);
  // The same request is now under Accepted (tabs: All requests / Waiting / Accepted, owner request 2026-12-17).
  await page.getByRole("group", { name: "Show" }).getByRole("button", { name: /^Accepted/ }).click();
  await expect(page.getByRole("listitem", { name })).toContainText("Connected");
  await page.getByRole("group", { name: "Show" }).getByRole("button", { name: /^All requests/ }).click();
  await expect(page.getByRole("listitem", { name })).toHaveCount(2); // the declined request (sent again after changes) and the accepted one
  const listed = await (await request.get(`${API}/api/hospitals/`)).json();
  expect(listed.map((h: { name: string }) => h.name)).toContain(name);
  await hospital.reload();
  await expect(hospital.getByText("Hospital overview")).toBeVisible();
  await expect(box).toHaveCount(0);

  // Connected Hospitals (2026-11-20, replaced "Add hospital"): the platform admin disconnects it with a reason.
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Connected Hospitals" }).click();
  await page.getByLabel("Search connected hospitals").fill(name);
  const connected = page.getByRole("listitem", { name });
  await expect(connected).toContainText(`Hospital account: ${email}`);
  await expect(page.getByRole("button", { name: "Add hospital" })).toHaveCount(0); // the old form is gone

  // View details (2026-11-30): the hospital's profile, staff counts and pin, then back to the list.
  await connected.getByRole("link", { name: `View ${name}` }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(page.getByRole("region", { name: "Contact" })).toContainText(email);
  await expect(page.getByRole("region", { name: /^Staff working now/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Location" })).toBeVisible();
  await page.getByRole("link", { name: "Connected Hospitals" }).first().click();
  await page.getByLabel("Search connected hospitals").fill(name);
  await connected.getByRole("button", { name: "Disconnect" }).click();
  await connected.getByLabel(/Reason/).fill("Licence expired.");
  await connected.getByRole("button", { name: `Disconnect ${name}` }).click();
  await expect(page.getByRole("status")).toContainText(`${name} was disconnected`);
  await expect(connected).toHaveCount(0);
  const after = await (await request.get(`${API}/api/hospitals/`)).json();
  expect(after.map((h: { name: string }) => h.name)).not.toContain(name);

  // The hospital sees why and can ask again.
  await hospital.reload();
  await expect(box).toContainText("Disconnected from MediConnect");
  await expect(box).toContainText("Licence expired.");
  await expect(box.getByRole("button", { name: "Ask again" })).toBeVisible();
  await hospitalCtx.close();
});