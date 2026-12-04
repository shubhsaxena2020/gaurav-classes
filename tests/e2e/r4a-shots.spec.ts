import { test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { ACCOUNTS, loginAs } from "./helpers";

/** R4a screenshots (demo data only): SHOTS=1 npx playwright test r4a-shots --project=desktop */
test.skip(!process.env.SHOTS, "set SHOTS=1 to capture screenshots");
test.setTimeout(240_000);
const dir = "docs/screenshots/r4a";

async function settle(page: import("@playwright/test").Page) {
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(1500);
}

test("owner dashboard 1366 and 1440", async ({ page }) => {
  mkdirSync(dir, { recursive: true });
  await loginAs(page, ACCOUNTS.owner);
  for (const [w, h] of [[1366, 768], [1440, 900]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/dashboard");
    await settle(page);
    await page.screenshot({ path: `${dir}/owner-dashboard-${w}-fold.png` });
    await page.screenshot({ path: `${dir}/owner-dashboard-${w}-full.png`, fullPage: true });
  }
});

test("branch admin dashboard", async ({ page }) => {
  mkdirSync(dir, { recursive: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAs(page, ACCOUNTS.adminGeeta);
  await page.goto("/dashboard");
  await settle(page);
  await page.screenshot({ path: `${dir}/branch-admin-dashboard-1440.png`, fullPage: true });
});

test("students list with a freshly added lowercase student, admissions, reports, fees", async ({ page }) => {
  mkdirSync(dir, { recursive: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAs(page, ACCOUNTS.adminGeeta);
  await page.goto("/students/new");
  await page.getByLabel("Student name").fill("shubh demo student");
  await page.getByLabel("Student mobile").fill(`9${String(Date.now()).slice(-9)}`);
  await page.getByRole("button", { name: "Add student" }).click();
  await page.waitForURL(/\/students\/[0-9a-f-]{36}/);
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${dir}/student-profile-after-add-toast.png` });
  await page.goto("/students");
  await settle(page);
  await page.screenshot({ path: `${dir}/students-list-new-first.png` });
  await page.goto("/admissions");
  await settle(page);
  await page.screenshot({ path: `${dir}/admissions.png`, fullPage: true });
  await page.goto("/fees");
  await settle(page);
  await page.screenshot({ path: `${dir}/fees.png` });
  await page.context().clearCookies();
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/reports");
  await settle(page);
  await page.screenshot({ path: `${dir}/reports-charts.png`, fullPage: true });
  await page.context().addCookies([{ name: "gc_theme", value: "dark", url: page.url() }]);
  await page.goto("/dashboard");
  await settle(page);
  await page.screenshot({ path: `${dir}/owner-dashboard-1440-dark.png` });
});

test("student home on a phone @mobile", async ({ page }) => {
  mkdirSync(dir, { recursive: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await loginAs(page, ACCOUNTS.student);
  await page.goto("/home");
  await settle(page);
  await page.screenshot({ path: `${dir}/student-home-390.png`, fullPage: true });
});
