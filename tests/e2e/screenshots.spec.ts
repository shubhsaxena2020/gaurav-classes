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

// Phase 4 and 5 screens: teacher attendance (phone first), timetable, content manager, student library, watermarked player.
for (const [name, width, height] of [
  ["1280", 1280, 800],
  ["390", 390, 844],
] as const) {
  test(`phase 4-5 screenshots at ${name}px`, async ({ page, context }) => {
    test.setTimeout(240_000);
    mkdirSync(dir, { recursive: true });
    await page.setViewportSize({ width, height });
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const shot = async (slug: string, full = true) => {
      await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {}); // an embedded video can keep the network busy
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${dir}/${slug}-${name}.png`, fullPage: full });
    };
    // Teacher: attendance sheet (a few taps first so absent and late rows show), monthly report.
    await loginAs(page, ACCOUNTS.teacher);
    await page.goto("/attendance");
    await page.getByRole("heading", { name: "Attendance", exact: true }).waitFor();
    await shot("attendance-batches");
    await page.goto(`/attendance/${id(305)}`);
    await page.getByTestId("roster").waitFor();
    for (const n of ["04", "11"]) await page.getByRole("button", { name: new RegExp(`Demo Pupil ${n},`) }).click();
    const late = page.getByRole("button", { name: /Demo Pupil 08,/ });
    await late.click();
    await late.click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot("attendance-sheet", false); // the first screen, with the sticky save bar
    await shot("attendance-sheet-full");
    await page.goto(`/attendance/${id(301)}/report`);
    await page.getByText("Diya Demo Verma").waitFor();
    await shot("attendance-report");
    await page.goto("/content");
    await page.getByRole("heading", { name: "Content library" }).waitFor();
    await page.getByRole("link", { name: /Open library/ }).first().click();
    await page.getByRole("heading", { name: "Class 10 Morning" }).waitFor();
    await page.getByText("Algebra notes (PDF)").waitFor();
    await shot("content-manager");
    await context.clearCookies();

    // Admin: weekly timetable and a refused clash.
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto("/timetable");
    await page.getByTestId("week").waitFor();
    await page.locator("select[name=batchId]").selectOption({ label: "Class 10 Morning (Geeta Nagar)" });
    await page.locator("input[name=start]").fill("08:00");
    await page.locator("input[name=end]").fill("09:30");
    await page.getByRole("button", { name: "Add class" }).click();
    await page.locator("p[role=alert]").waitFor();
    await shot("timetable-clash");
    await context.clearCookies();

    // Student: library and the player with the watermark.
    await loginAs(page, ACCOUNTS.student);
    await page.goto("/learn");
    await page.getByRole("heading", { name: "My learning" }).waitFor();
    await shot("student-learning");
    await page.goto(`/learn/${id(301)}`);
    await page.getByText("Algebra notes (PDF)").waitFor();
    await shot("student-library");
    await page.goto(`/learn/item/${id(1601)}`);
    await page.getByTestId("watermark").waitFor();
    await page.waitForTimeout(4000); // let the embedded player draw
    await shot("player-watermark");
    await context.clearCookies();
  });
}
