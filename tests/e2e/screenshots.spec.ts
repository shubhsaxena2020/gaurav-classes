import { test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { ACCOUNTS, loginAs } from "./helpers";

/** Run with SHOTS=1. Against a deployed URL: E2E_BASE_URL=https://... SHOTS=1 npx playwright test screenshots */
test.skip(!process.env.SHOTS, "set SHOTS=1 to capture screenshots");

const dir = process.env.SHOTS_DIR ?? "docs/screenshots";

for (const [name, width, height] of [
  ["1280", 1280, 800],
  ["390", 390, 844],
] as const) {
  test(`dashboard screenshot at ${name}px`, async ({ page }) => {
    mkdirSync(dir, { recursive: true });
    await page.setViewportSize({ width, height });
    await loginAs(page, ACCOUNTS.owner);
    await page.goto("/dashboard");
    await page.getByRole("heading", { name: /Good day/ }).waitFor();
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${dir}/dashboard-${name}.png`, fullPage: false });
    if (name === "1280") {
      await page.goto("/staff");
      await page.getByText("Demo Teacher Maths").waitFor();
      await page.screenshot({ path: `${dir}/staff-1280.png` });
    }
  });
}

test("login screenshot at 1280px", async ({ page }) => {
  mkdirSync(dir, { recursive: true });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/login");
  await page.screenshot({ path: `${dir}/login-1280.png` });
});

// Phase 2 and 3 screens, at desktop and phone width.
for (const [name, width, height] of [
  ["1280", 1280, 800],
  ["390", 390, 844],
] as const) {
  test(`phase 2-3 screenshots at ${name}px`, async ({ page, context }) => {
    test.setTimeout(240_000);
    mkdirSync(dir, { recursive: true });
    await page.setViewportSize({ width, height });
    const shot = async (slug: string, full = true) => {
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${dir}/${slug}-${name}.png`, fullPage: full });
    };
    // Public form first (signed out).
    await page.goto("/register");
    await page.getByRole("heading", { name: "Request admission" }).waitFor();
    await shot("register");

    await loginAs(page, ACCOUNTS.owner);
    await page.goto("/students");
    await page.getByText("Aarav Demo Sharma").waitFor();
    await shot("students");
    await page.getByRole("link", { name: /Aarav Demo Sharma/ }).click();
    await page.getByRole("heading", { name: "Aarav Demo Sharma" }).waitFor();
    await shot("student-detail");
    await page.goto("/batches");
    await page.getByText("Class 10 Morning").first().waitFor();
    await shot("batches");
    await page.getByRole("link", { name: /Class 10 Morning/ }).first().click();
    await page.getByRole("heading", { name: "Class 10 Morning" }).waitFor();
    await shot("batch-detail");
    await page.goto("/admissions");
    await page.getByRole("heading", { name: "Admission requests" }).waitFor();
    await shot("admissions");
    await page.goto("/fees");
    await page.getByRole("heading", { name: "Fees", exact: true }).waitFor();
    await shot("fees");
    await page.goto("/fees/collect?q=Aarav");
    await page.getByRole("link", { name: /Aarav Demo Sharma/ }).click();
    await page.getByLabel("Amount received (Rs)").waitFor();
    await page.getByText("UPI", { exact: true }).click();
    await page.getByRole("img", { name: /UPI QR code/ }).waitFor();
    await page.waitForTimeout(500);
    await shot("collect");
    await page.goto("/fees/dues");
    await page.getByTestId("dues-total").waitFor();
    await shot("dues");
    await page.goto("/fees/payments");
    await page.getByRole("heading", { name: "Fees" }).first().waitFor().catch(() => {});
    await page.locator("a[href^='/receipts/']").first().waitFor();
    await shot("payments");
    await page.locator("a[href^='/receipts/']").first().click();
    await page.getByRole("article").waitFor();
    await shot("receipt");
    await page.goto("/fees/plans");
    await page.getByText("Class 10 Annual").waitFor();
    await shot("plans");
    await page.goto("/fees/close");
    await page.getByText("Cash expected in drawer").waitFor();
    await shot("cash-close");
    await page.goto("/programmes");
    await page.getByRole("heading", { name: "Programmes and subjects" }).waitFor();
    await shot("programmes");
    await context.clearCookies();
  });
}
