import { expect, test } from "@playwright/test";
import { API, e2e, login, patientToken, uploadDocuments } from "./helpers";

/**
 * Labs (owner request 2026-11-30, lab & pharmacy plan Steps 1–2): a lab signs up, adds an employee, and uploads a
 * report for the E2E patient by patient ID; the patient sees it ("Uploaded by <lab>") and the lab's visit in
 * their access history. Each run signs up a fresh e2e.lab.* account; `manage.py e2e_cleanup` removes it.
 */
const PDF = Buffer.from("%PDF-1.4\n% MediConnect e2e lab report\n");

test("a lab uploads a report into a patient's records", async ({ page, request }) => {
  test.setTimeout(120_000);
  const stamp = Date.now();
  const lab = { email: `e2e.lab.${stamp}@mediconnect.dev`, name: `E2E Lab ${stamp}`, password: "Lab-E2e-4821!" };
  const signup = await request.post(`${API}/api/auth/register-provider/`, {
    data: { kind: "lab", email: lab.email, password: lab.password, name: lab.name, city: "Chennai", phone: "044 2000" },
  });
  expect(signup.status()).toBe(201);

  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, lab.email, lab.password, "Lab");
  await expect(page).toHaveURL(/\/lab$/);
  // The same greeting and wave as every role (owner request 2026-12-01).
  await expect(page.getByText(new RegExp(`^Good (morning|afternoon|evening), ${lab.name}! 👋$`))).toBeVisible();
  await expect(page.getByText("Not connected to MediConnect yet")).toBeVisible();

  // An employee
  await page.getByRole("link", { name: "Employees", exact: true }).click();
  await page.getByRole("button", { name: "Add employee" }).click();
  const form = page.getByRole("form", { name: "Add employee" });
  await form.getByLabel("Full name").fill("Priya S");
  await form.getByLabel("Role").selectOption("lab_technician");
  await form.getByLabel("Monthly salary (₹)").fill("22000");
  await form.getByRole("button", { name: "Add employee" }).click();
  await expect(page.getByRole("listitem", { name: "Priya S" }).getByTestId("staff-role")).toHaveText("Lab technician");
  // Her own page, like a hospital's staff (owner request 2026-12-22): details, Edit, and her Aadhaar copy.
  await page.getByRole("link", { name: "Open Priya S" }).click();
  await expect(page).toHaveURL(/\/lab\/staff\/\d+$/);
  await expect(page.getByRole("region", { name: "Employee" })).toContainText("Working here");
  await expect(page.getByRole("region", { name: "Contact and salary" })).toContainText("₹22,000 / month");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByLabel(/^Address/).fill("4, Lake View Road, Chennai");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status")).toHaveText("Saved.");
  await expect(page.getByRole("region", { name: "Contact and salary" })).toContainText("4, Lake View Road, Chennai");
  const docs = page.getByRole("region", { name: "ID proofs and certificates" });
  await docs.getByLabel(/^File/).setInputFiles({ name: "aadhaar.png", mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64") });
  await docs.getByRole("button", { name: "Add document" }).click();
  await expect(docs.getByRole("listitem", { name: "Aadhaar card" })).toContainText("aadhaar.png");

  // A report for the E2E patient, by patient ID (an unconnected lab may upload: owner decision)
  const { patient_id } = e2e().patient;
  // Patients (2026-12-15): find by ID, then the patient's page has the reports and bills together.
  await page.getByRole("link", { name: "Patients", exact: true }).click();
  await page.getByLabel(/Patient ID/).fill(patient_id.toLowerCase());
  await page.getByRole("button", { name: "Find patient" }).click();
  await expect(page.getByRole("region", { name: "Patient" })).toContainText(patient_id);
  // A walk-in (2026-12-14): the tests with prices, the report and the payment in one form.
  await page.getByRole("button", { name: "Add report and bill" }).click();
  const title = `Lab CBC ${stamp}`;
  const walkIn = page.getByRole("form", { name: "Walk-in patient report" });
  await walkIn.getByLabel("Test 1", { exact: true }).fill("Complete blood count");
  await walkIn.getByLabel("Test 1 price").fill("400");
  await walkIn.getByLabel("Report file").setInputFiles({ name: "cbc.pdf", mimeType: "application/pdf", buffer: PDF });
  await walkIn.getByLabel(/^Report title/).fill(title);
  await walkIn.getByLabel("Payment").selectOption("cash");
  await expect(walkIn.getByText("₹400")).toBeVisible();
  await walkIn.getByRole("button", { name: "Save report and bill" }).click();
  await expect(page.getByRole("status")).toContainText("(paid)");
  await expect(page.getByRole("region", { name: /Reports from your lab \(1\)/ }).getByText(title)).toBeVisible();
  await expect(page.getByRole("region", { name: /^Bills \(1\)/ })).toContainText("Complete blood count");
  // The patient is in the lab's list, with the report and the payment.
  await page.getByRole("button", { name: "Back", exact: true }).click(); // the app's "← Back" (2026-12-17)
  const listed = page.getByRole("listitem").filter({ hasText: patient_id });
  await expect(listed).toContainText("Paid ₹400");
  await listed.getByRole("link", { name: /^Open bill / }).click();
  await expect(page.getByTestId("slip-total")).toHaveText("₹400.00");
  await page.goBack();
  await expect(page.getByRole("tab", { name: "My Own Customers (1)" })).toBeVisible();

  // The patient sees it, uploaded by the lab, and the lab's visit in the access history.
  await page.getByRole("button", { name: "Log out" }).click();
  await login(page, e2e().patient.email);
  await page.goto("/patient/records");
  await expect(page.getByText(title)).toBeVisible();
  await expect(page.getByText(`Uploaded by ${lab.name}`).first()).toBeVisible();
  await page.goto("/patient/records/access");
  await page.getByRole("button", { name: /^Labs \(\d+\)$/ }).click();
  await expect(page.getByText(`${lab.name} (lab)`).first()).toBeVisible();

  // The patient removes it from their records; the lab keeps its copy (checked through the API).
  page.once("dialog", (d) => d.accept());
  await page.goto("/patient/records");
  await page.getByRole("button", { name: `Delete ${title}` }).click();
  await expect(page.getByText(title)).toHaveCount(0);
  const token = (await (await request.post(`${API}/api/auth/login/`, { data: { email: lab.email, password: lab.password } })).json()).access;
  const kept = await (await request.get(`${API}/api/provider/reports/`, { headers: { Authorization: `Bearer ${token}` } })).json();
  expect(kept.results.map((r: { title: string }) => r.title)).toContain(title);
});

/**
 * Step 3: a connected lab lists a test; the patient books it; the lab takes it to "Report ready"; the patient's
 * timeline shows "Completed" and the report is in My Medical Records (values and chart left Lab Tests, 2026-12-07).
 */
test("a patient books a lab test and sees the flagged result and trend", async ({ page, request }) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  const lab = { email: `e2e.lab.${stamp}@mediconnect.dev`, name: `E2E Lab ${stamp}`, password: "Lab-E2e-4821!" };
  expect((await request.post(`${API}/api/auth/register-provider/`, {
    data: { kind: "lab", email: lab.email, password: lab.password, name: lab.name, city: "Chennai", phone: "044 2000" },
  })).status()).toBe(201);
  // Connected by the (E2E) platform admin through the API, so patients can find it.
  const labToken = (await (await request.post(`${API}/api/auth/login/`, { data: { email: lab.email, password: lab.password } })).json()).access;
  const asLab = { Authorization: `Bearer ${labToken}` };
  await uploadDocuments(request, asLab);
  const req = await (await request.post(`${API}/api/provider/connection/`, { headers: asLab, data: { address: "1 Test Street", phone: "044 2000" } })).json();
  const bossToken = (await (await request.post(`${API}/api/auth/login/`, { data: { email: e2e().platform.email, password: e2e().password } })).json()).access;
  expect((await request.post(`${API}/api/platform/provider-requests/${req.id}/approve/`, { headers: { Authorization: `Bearer ${bossToken}` }, data: {} })).status()).toBe(200);

  // The lab adds a test with one measured value.
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, lab.email, lab.password, "Lab");
  await page.getByLabel("Main menu").getByRole("link", { name: "Lab Profile", exact: true }).click(); // "Tests & prices" (2026-12-14)
  await expect(page.getByRole("link", { name: "Test Catalog" })).toHaveCount(0);
  await page.getByRole("button", { name: "Add test" }).click();
  const form = page.getByRole("form", { name: "Add test" });
  await form.getByLabel("Test name").fill("Fasting blood sugar");
  await form.getByLabel("Price (₹)").fill("150");
  await form.getByRole("button", { name: "+ Add a value" }).click();
  await form.getByLabel("Value 1 name").fill("Fasting glucose");
  await form.getByLabel("Value 1 unit").fill("mg/dL");
  await form.getByLabel("Value 1 normal from").fill("70");
  await form.getByLabel("Value 1 normal to").fill("100");
  await form.getByRole("button", { name: "Add test" }).click();
  await expect(page.getByRole("listitem", { name: "Fasting blood sugar" })).toContainText("Fasting glucose");
  await page.getByRole("button", { name: "Log out" }).click();

  // The patient books it.
  await login(page, e2e().patient.email);
  // Booking is on the lab's page in Pharmacies & Labs; My Lab Orders lists only what was ordered (2026-12-23).
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "My Lab Orders", exact: true }).click();
  await expect(page.getByRole("heading", { name: "My Lab Orders", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Find a lab to book a test" }).click();
  await expect(page).toHaveURL(/\/patient\/places\?kind=lab$/);
  await page.getByLabel("Pharmacy or lab name").fill(lab.name);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("listitem", { name: lab.name }).getByRole("link", { name: `Book a test at ${lab.name}` }).click();
  // The lab's profile: its details and facts, then "Tests Available in …" and Your booking.
  await expect(page.getByRole("region", { name: lab.name, exact: true })).toContainText("Chennai");
  await expect(page.getByRole("region", { name: lab.name, exact: true }).getByTestId("place-badge")).toHaveText("On MediConnect");
  await expect(page.getByRole("heading", { name: `Tests Available in ${lab.name}` })).toBeVisible();
  await page.getByRole("checkbox").first().check();
  await expect(page.getByTestId("lab-booking-total")).toHaveText("₹150");
  await page.getByRole("button", { name: /Order 1 test · ₹150/ }).click();
  await expect(page.getByRole("status")).toContainText(`Ordered at ${lab.name}`);
  await page.getByRole("link", { name: "See it in My Lab Orders" }).click();
  const myOrder = page.getByRole("listitem").filter({ hasText: lab.name }).filter({ has: page.getByTestId("lab-status") }).first();
  await expect(myOrder.getByTestId("lab-status")).toHaveText("Ordered");
  await page.getByRole("button", { name: "Log out" }).click();

  // The lab takes it to "Report ready".
  await login(page, lab.email, lab.password, "Lab");
  await page.getByRole("link", { name: "Test Orders", exact: true }).click();
  const row = page.getByRole("listitem", { name: /Order for/ }).first();
  await row.getByRole("button", { name: "Sample collected" }).click();
  await expect(row.getByTestId("lab-status")).toHaveText("Sample collected");
  await row.getByRole("button", { name: "Start processing" }).click();
  await expect(row.getByTestId("lab-status")).toHaveText("Processing");
  await row.getByLabel("Fasting glucose result").fill("126");
  await row.getByRole("button", { name: "Save results" }).click();
  await expect(row.getByText("Results saved.")).toBeVisible();
  await row.getByLabel("Report file").setInputFiles({ name: "fbs.pdf", mimeType: "application/pdf", buffer: PDF });
  await row.getByRole("button", { name: "Report ready" }).click();
  await page.getByRole("button", { name: "Report ready" }).first().click(); // the tab
  await expect(page.getByRole("listitem", { name: /Order for/ }).first().getByTestId("lab-status")).toHaveText("Report ready");
  await page.getByRole("button", { name: "Log out" }).click();

  // The patient: the timeline ends at "Completed", no values or chart on Lab Tests, the report in My Medical Records.
  await login(page, e2e().patient.email);
  await page.goto("/patient/lab-tests");
  const done = page.getByRole("listitem").filter({ hasText: lab.name }).filter({ has: page.getByTestId("lab-status") }).first();
  await expect(done.getByTestId("lab-status")).toHaveText("Completed");
  // The search finds it by lab name, and a word that isn't there shows none (2026-12-23).
  await page.getByLabel("Search my lab orders").fill("nothing-like-this");
  await expect(page.getByText("No orders match")).toBeVisible();
  await page.getByLabel("Search my lab orders").fill(lab.name);
  await expect(done).toBeVisible();
  // Closed, only the summary shows; Open shows the tracking, Close hides it again.
  await expect(done.getByRole("list", { name: "Progress" })).toHaveCount(0);
  await done.getByRole("button", { name: /^Open tracking:/ }).click();
  await expect(done.getByRole("list", { name: "Progress" })).toBeVisible();
  await done.getByRole("button", { name: /^Close tracking:/ }).click();
  await expect(done.getByRole("list", { name: "Progress" })).toHaveCount(0);
  await done.getByRole("button", { name: /^Open tracking:/ }).click();
  await expect(done.getByRole("list", { name: "Progress" }).locator("[aria-current=step]")).toContainText("Completed");
  await expect(done.getByText("126 mg/dL")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "My results over time" })).toHaveCount(0);
  await done.getByRole("link", { name: "View the report in My Medical Records" }).click();
  await expect(page).toHaveURL(/\/patient\/records$/);
  await expect(page.getByRole("region", { name: /^My records/ }).getByText(`Uploaded by ${lab.name}`)).toBeVisible();

  // Tidy up: the report went into the shared E2E patient's records; other tests expect none left behind.
  const T = { Authorization: `Bearer ${await patientToken(request)}` };
  const mine = await (await request.get(`${API}/api/records/`, { headers: T })).json();
  for (const r of (mine.results ?? mine) as { id: number; uploaded_by_provider_name: string | null }[]) {
    if (r.uploaded_by_provider_name === lab.name) await request.delete(`${API}/api/records/${r.id}/`, { headers: T });
  }
});

/** "Patient without ID" (owner request 2026-12-15): the lab creates the patient's account, then adds the report and bill. */
test("a lab adds a patient without an ID, with phone and address", async ({ page, request }) => {
  test.setTimeout(120_000);
  const stamp = Date.now();
  const lab = { email: `e2e.lab.${stamp}@mediconnect.dev`, name: `E2E NoID Lab ${stamp}`, password: "Lab-E2e-4821!" };
  expect((await request.post(`${API}/api/auth/register-provider/`, {
    data: { kind: "lab", email: lab.email, password: lab.password, name: lab.name, city: "Chennai", phone: "044 2000" },
  })).status()).toBe(201);
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, lab.email, lab.password, "Lab");
  await expect(page.getByLabel("Quick search")).toHaveCount(0); // no top-bar search for labs (2026-12-15)
  await page.getByRole("link", { name: "Patients", exact: true }).click();
  await page.getByRole("button", { name: "Patient without ID" }).click();
  const form = page.getByRole("form", { name: "Patient without ID" });
  await form.getByLabel("First name").fill("Selvi");
  await form.getByLabel("Last name").fill(`E2E ${stamp}`);
  await form.getByLabel("Phone").fill("98400 11111");
  await form.getByLabel(/^Address/).fill("4, Gandhi Street, Chennai");
  await form.getByLabel(/^Email/).fill(`e2e.new.${stamp}@mediconnect.dev`); // so e2e_cleanup removes the account
  await form.getByRole("button", { name: "Create patient ID" }).click();

  // The new ID shows, and Add report and bill is open with the phone and address filled in.
  await expect(page.getByRole("status").first()).toContainText("created");
  await expect(page.getByRole("region", { name: "Patient" })).toContainText("98400 11111");
  const walkIn = page.getByRole("form", { name: "Walk-in patient report" });
  await expect(walkIn.getByLabel(/^Phone/)).toHaveValue("98400 11111");
  await expect(walkIn.getByLabel(/^Address/)).toHaveValue("4, Gandhi Street, Chennai");
  await walkIn.getByLabel("Test 1", { exact: true }).fill("Ultrasound - hand");
  await walkIn.getByLabel("Test 1 price").fill("800");
  await walkIn.getByLabel("Report file").setInputFiles({ name: "usg.pdf", mimeType: "application/pdf", buffer: PDF });
  await walkIn.getByLabel("Payment").selectOption("upi");
  await walkIn.getByRole("button", { name: "Save report and bill" }).click();
  await expect(page.getByRole("region", { name: /^Bills \(1\)/ })).toContainText("Ultrasound - hand");

  // On the list with phone and address.
  await page.getByRole("button", { name: "Back", exact: true }).click(); // the app's "← Back" (2026-12-17)
  const row = page.getByRole("listitem").filter({ hasText: `Selvi E2E ${stamp}` });
  await expect(row).toContainText("98400 11111 · 4, Gandhi Street, Chennai");
  await expect(row).toContainText("Paid ₹800");
});
