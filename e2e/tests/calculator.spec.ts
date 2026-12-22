import { test, expect } from "@playwright/test";
import { e2e, login } from "./helpers";

/** A floating calculator next to the chatbot for doctors, hospitals, labs and pharmacies (owner request 2026-12-22). */
test("a doctor uses the calculator", async ({ page }) => {
  test.setTimeout(90_000);
  const d = e2e();
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, d.doctor.email);
  await page.getByRole("button", { name: "Open calculator" }).click();
  const calc = page.getByRole("region", { name: "Calculator" });
  const result = calc.getByTestId("calc-result");

  // Tapping: 1000 + 18% = 1,180 (GST-style percent).
  for (const k of ["1", "0", "0", "0", "Plus", "1", "8", "Percent", "Equals"]) await calc.getByRole("button", { name: k, exact: true }).click();
  await expect(result).toHaveText("1,180");
  // Typing continues from the answer: × 2 = 2,360; then a new sum with brackets.
  await page.keyboard.type("*2");
  await page.keyboard.press("Enter");
  await expect(result).toHaveText("2,360");
  await page.keyboard.type("(2+3)*4");
  await page.keyboard.press("Enter");
  await expect(result).toHaveText("20");
  await expect(calc.getByRole("list", { name: "Recent sums" }).getByRole("listitem")).toHaveCount(3);
  // A mistake gets plain words, never a crash.
  await calc.getByRole("button", { name: "Clear" }).click();
  await page.keyboard.type("5/0");
  await page.keyboard.press("Enter");
  await expect(calc.getByRole("alert")).toHaveText("Can't divide by zero");

  // One panel at a time: the chat closes the calculator.
  await page.getByRole("button", { name: "Open assistant" }).click();
  await expect(calc).toHaveCount(0);
  await expect(page.getByRole("region", { name: "MediConnect assistant" })).toBeVisible();
  await page.getByRole("button", { name: "Open calculator" }).click();
  await expect(page.getByRole("region", { name: "MediConnect assistant" })).toHaveCount(0);
});

// Every role except patients has it (platform admin added 2026-12-22). One fresh browser per account.
for (const who of ["admin", "platform", "patient"] as const) {
  test(`calculator button for the ${who === "admin" ? "hospital" : who === "platform" ? "platform admin" : "patient"}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await login(page, e2e()[who].email);
    await expect(page.getByRole("button", { name: "Open assistant" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Open calculator" })).toHaveCount(who === "patient" ? 0 : 1);
    if (who === "patient") {
      // Patients: only on their bills (My Payments and each bill), owner request 2026-12-22.
      await page.getByRole("link", { name: "My Payments", exact: true }).click();
      await page.getByRole("button", { name: "Open calculator" }).click();
      await page.keyboard.type("1200-10%");
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("calc-result")).toHaveText("1,080");
      await page.getByRole("link", { name: "Dashboard", exact: true }).click();
      await expect(page.getByRole("button", { name: "Open calculator" })).toHaveCount(0);
      await expect(page.getByRole("region", { name: "Calculator" })).toHaveCount(0);
    }
  });
}
