import { expect, test } from "@playwright/test";
import { API, e2e, login, patientToken, uploadDocuments } from "./helpers";

/**
 * Patient Prescription & Tests (owner decisions 2026-12-01): the doctor adds a prescription, which reaches the
 * patient's records and any pharmacy that enters the patient ID; and names tests, never the lab: the patient
 * sees them on Lab Tests and books them at a lab they choose; the doctor sees where it was booked.
 * Each run signs up a fresh e2e.lab.* account; `manage.py e2e_cleanup` removes it with its orders.
 */
const PDF = Buffer.from("%PDF-1.4\n% MediConnect e2e prescription\n");

test("a doctor adds a prescription and recommends tests; the patient books them at a lab of their choice", async ({ page, request }) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  const lab = { email: `e2e.lab.${stamp}@mediconnect.dev`, name: `E2E Choice Lab ${stamp}`, password: "Lab-E2e-4821!" };
  expect((await request.post(`${API}/api/auth/register-provider/`, {
    data: { kind: "lab", email: lab.email, password: lab.password, name: lab.name, city: "Chennai", phone: "044 2000" },
  })).status()).toBe(201);
  const L = { Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email: lab.email, password: lab.password } })).json()).access}` };
  await uploadDocuments(request, L);
  const req = await (await request.post(`${API}/api/provider/connection/`, { headers: L, data: { address: "1 Test Street", phone: "044 2000" } })).json();
  const B = { Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: { email: e2e().platform.email, password: e2e().password } })).json()).access}` };
  expect((await request.post(`${API}/api/platform/provider-requests/${req.id}/approve/`, { headers: B, data: {} })).status()).toBe(200);
  await request.post(`${API}/api/lab/tests/`, { headers: L, data: { name: "Complete blood count", sample_type: "blood", price: "400", turnaround_hours: 12 } });

  // The doctor recommends two tests for the E2E patient; no lab is chosen.
  const { patient_id } = e2e().patient;
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, e2e().doctor.email);
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Patient Prescription & Tests" }).click();
  await expect(page).toHaveURL(/\/doctor\/lab-tests$/);
  await page.getByLabel("Patient ID").fill(patient_id.toLowerCase());

  // The prescription: into the patient's records.
  const rxTitle = `E2E prescription ${stamp}`;
  const rxForm = page.getByRole("form", { name: "Add a prescription" });
  // Written (2026-12-22): two medicines typed in; MediConnect makes the PDF.
  const writtenTitle = `E2E written prescription ${stamp}`;
  const first = rxForm.getByRole("listitem", { name: "Medicine 1" });
  // Where the doctor sees the patient (2026-12-22), for the prescription and the tests: the doctor's hospital
  // by default, or their own clinic.
  const place = page.getByRole("group", { name: "Where are you seeing this patient?" });
  await expect(place.getByRole("radio", { name: "E2E Partner Hospital" })).toBeChecked();
  await expect(place).toContainText("count towards E2E Partner Hospital's profit share");
  // The button always works; it says what's missing (2026-12-22).
  await rxForm.getByRole("button", { name: "Add to the patient's records" }).click();
  await expect(rxForm.getByRole("alert")).toHaveText("Write at least one medicine's name.");
  await first.getByLabel("Medicine").fill("Paracetamol 650");
  await first.getByLabel("Dose").fill("1 tablet");
  await first.getByLabel("Days").fill("5");
  await first.getByLabel("morning").check();
  await first.getByLabel("night").check();
  await first.getByLabel("Food").selectOption("after");
  await rxForm.getByRole("button", { name: "+ Add medicine" }).click();
  await rxForm.getByRole("listitem", { name: "Medicine 2" }).getByLabel("Medicine").fill("Cetirizine 10");
  await rxForm.getByLabel(/Advice/).fill("Drink plenty of water");
  await rxForm.getByLabel(/Title/).fill(writtenTitle);
  await rxForm.getByRole("button", { name: "Add to the patient's records" }).click();
  await expect(rxForm.getByRole("status")).toContainText("as a PDF");
  await expect(rxForm.getByRole("listitem", { name: "Medicine 2" })).toHaveCount(0); // the form is cleared

  // Uploaded as a file, the earlier way.
  await rxForm.getByRole("button", { name: "Upload a file" }).click();
  await place.getByRole("radio", { name: "My own clinic" }).check(); // from the evening clinic: no hospital share
  await expect(place).toContainText("E2E Partner Hospital gets no profit share from this prescription or these tests");
  await expect(place.getByLabel(/Clinic name/)).toBeVisible();
  await rxForm.getByLabel(/Prescription file/).setInputFiles({ name: "rx.pdf", mimeType: "application/pdf", buffer: PDF });
  await rxForm.getByLabel(/Title/).fill(rxTitle);
  await rxForm.getByRole("button", { name: "Add to the patient's records" }).click();
  await expect(rxForm.getByRole("status")).toContainText("Pharmacies see it when they enter the patient's ID");
  // No "Prescriptions you added" / "Tests you recommended" lists on this page (owner request 2026-12-22).
  await expect(page.getByText("Prescriptions you added")).toHaveCount(0);
  await expect(page.getByText("Tests you recommended")).toHaveCount(0);

  // The tests: back at the hospital; no lab is chosen.
  await place.getByRole("radio", { name: "E2E Partner Hospital" }).check();
  const testBox = page.getByRole("combobox", { name: "Tests" });
  await testBox.fill("Complete blood count");
  await page.getByRole("button", { name: "Add test" }).click();
  await testBox.fill("Lipid profile");
  await testBox.press("Enter");
  await expect(page.getByRole("list", { name: "Tests to recommend" }).getByRole("listitem")).toHaveCount(2);
  await page.getByLabel(/Note for the patient/).fill(`Fasting ${stamp}`);
  await page.getByRole("form", { name: "Recommend tests" }).getByRole("button", { name: "Add to the patient's records" }).click();
  await expect(page.getByRole("form", { name: "Recommend tests" }).getByRole("status")).toContainText("They book the tests at a lab they choose");

  // The patient sees it on Lab Tests and books it at the lab they pick: the matching test is ticked for them,
  // and the lab that doesn't list one of the tests says so.
  await page.getByRole("button", { name: "Log out" }).click();
  await login(page, e2e().patient.email);
  await page.goto("/patient/records");
  await expect(page.getByText(rxTitle)).toBeVisible();
  await expect(page.getByText(writtenTitle)).toBeVisible(); // the written one, as a PDF
  await expect(page.getByText(/^Uploaded by Dr\. /).first()).toBeVisible();
  // …and in My Prescriptions (2026-12-07), from the menu; there's no way for the patient to add one there.
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "My Prescriptions" }).click();
  await expect(page.getByRole("heading", { name: "My Prescriptions" })).toBeVisible();
  await expect(page.getByRole("region", { name: /^Prescriptions/ }).getByText(rxTitle)).toBeVisible();
  await expect(page.getByLabel("File")).toHaveCount(0);
  await page.goto("/patient/lab-tests");
  const recommended = page.getByRole("region", { name: /^Recommended by your doctor/ }).getByRole("listitem").filter({ hasText: `Fasting ${stamp}` });
  await expect(recommended).toContainText("Complete blood count, Lipid profile");
  // Book at a lab opens Pharmacies & Labs (Labs); the lab opened from there ticks the recommended tests.
  await recommended.getByRole("link", { name: "Book at a lab" }).click();
  await expect(page.getByRole("note")).toContainText("Booking the tests your doctor recommended");
  await page.getByLabel("Pharmacy or lab name").fill(lab.name);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("listitem", { name: lab.name }).getByRole("link", { name: lab.name, exact: true }).click();
  await expect(page.getByText(/recommends: Complete blood count, Lipid profile/)).toBeVisible();
  await expect(page.getByRole("note")).toContainText("doesn't list Lipid profile");
  await expect(page.getByRole("checkbox", { name: /Complete blood count/ })).toBeChecked();
  await page.getByRole("button", { name: /^Order 1 test/ }).click();
  await expect(page.getByRole("status")).toContainText(`Ordered at ${lab.name}`);
  await page.getByRole("link", { name: "See it in My Lab Orders" }).click(); // back to the recommendations
  await expect(page.getByRole("region", { name: /^Recommended by your doctor/ }).getByText(`Fasting ${stamp}`)).toHaveCount(0);

  // A pharmacy that enters the patient ID finds the doctor's prescription.
  const shop = { email: `e2e.pharmacy.${stamp}@mediconnect.dev`, password: "Shop-E2e-4821!" };
  expect((await request.post(`${API}/api/auth/register-provider/`, {
    data: { kind: "pharmacy", email: shop.email, password: shop.password, name: `E2E Rx Pharmacy ${stamp}`, city: "Chennai", phone: "044 2000" },
  })).status()).toBe(201);
  const S = { Authorization: `Bearer ${(await (await request.post(`${API}/api/auth/login/`, { data: shop })).json()).access}` };
  const found = await (await request.get(`${API}/api/pharmacy/patients/${patient_id}/prescriptions/`, { headers: S })).json();
  const rx = found.prescriptions.find((r: { title: string }) => r.title === rxTitle);
  expect(rx?.uploaded_by_doctor_name).toMatch(/^Dr\. /);

  // Leave the shared patient without an open order or this prescription.
  const P = { Authorization: `Bearer ${await patientToken(request)}` };
  await request.delete(`${API}/api/records/${rx.id}/`, { headers: P });
  const orders = await (await request.get(`${API}/api/labs/orders/`, { headers: P })).json();
  for (const o of orders.filter((x: { lab: { name: string }; status: string }) => x.lab.name === lab.name && x.status === "ordered")) {
    await request.post(`${API}/api/labs/orders/${o.id}/cancel/`, { headers: P });
  }
});
