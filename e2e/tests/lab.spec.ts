import { expect, test } from "@playwright/test";
import { API, e2e, login } from "./helpers";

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

  // A report for the E2E patient, by patient ID (an unconnected lab may upload: owner decision)
  const { patient_id } = e2e().patient;
  await page.getByRole("link", { name: "Patient reports", exact: true }).click();
  await page.getByLabel("Patient ID").fill(patient_id.toLowerCase());
  await page.getByRole("button", { name: "Find patient" }).click();
  await expect(page.getByRole("region", { name: "Patient" })).toContainText(patient_id);
  const title = `Lab CBC ${stamp}`;
  await page.getByLabel("File").setInputFiles({ name: "cbc.pdf", mimeType: "application/pdf", buffer: PDF });
  await page.getByLabel("Title").fill(title);
  await page.getByRole("button", { name: "Upload record" }).click();
  await expect(page.getByRole("region", { name: /Reports from your lab \(1\)/ }).getByText(title)).toBeVisible();
  await expect(page.getByRole("region", { name: /Recent uploads/ }).getByText(title)).toBeVisible();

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
