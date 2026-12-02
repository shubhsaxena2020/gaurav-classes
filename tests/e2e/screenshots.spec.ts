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

// Phase 6 and 7 screens. Student and parent screens in Hindi (their default) at phone width; admin test screens at both widths.
const gid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
test(`phase 6-7 student and parent screenshots at 390px`, async ({ page, context }) => {
  test.setTimeout(300_000);
  mkdirSync(dir, { recursive: true });
  await page.setViewportSize({ width: 390, height: 844 });
  const shot = async (slug: string, full = true) => {
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${dir}/${slug}-390.png`, fullPage: full });
  };
  await page.goto("/login");
  await page.getByRole("button", { name: "Sign in" }).waitFor();
  await shot("login", false);
  await loginAs(page, ACCOUNTS.student);
  for (const [slug, path, ready] of [
    ["student-home", "/home", "home-fees"],
    ["student-batches", "/learn", "main"],
    ["student-batch", `/learn/${gid(301)}`, "main"],
    ["student-notes", `/learn/item/${gid(1602)}`, "main"],
    ["student-tests", "/learn/tests", "test-card"],
    ["student-test-intro", `/learn/tests/${gid(1702)}`, "start-test"],
    ["student-result", `/learn/tests/${gid(1701)}`, "result-score"],
    ["student-fees", "/learn/fees", "fee-summary"],
    ["student-attendance", "/learn/attendance", "attendance-card"],
  ] as const) {
    await page.goto(path);
    await (ready === "main" ? page.locator("main") : page.getByTestId(ready).first()).waitFor();
    if (slug === "student-result") for (const d of (await page.getByTestId("review-q").all()).slice(0, 2)) await d.locator("summary").click();
    await shot(slug);
  }
  // The timed attempt screen. On the deployed demo each serverless instance has its own in-memory data, so starting the
  // test and reading it back can land on different instances: try a few times until the same one answers.
  let runner = false;
  for (let i = 0; i < 6 && !runner; i++) {
    await page.goto(`/learn/tests/${gid(1702)}`);
    const start = page.getByTestId("start-test");
    if (await start.isVisible().catch(() => false)) await start.click();
    runner = await page.getByTestId("runner").waitFor({ timeout: 6000 }).then(() => true).catch(() => false);
  }
  if (runner) {
    await page.getByLabel(/180 degrees/).check().catch(() => {});
    await page.waitForTimeout(800);
    await shot("student-attempt", false);
  }
  await context.clearCookies();

  await loginAs(page, ACCOUNTS.parent);
  for (const [slug, path, ready] of [
    ["parent-home", "/home", "home-fees"],
    ["parent-attendance", "/parent/attendance", "attendance-card"],
    ["parent-fees", "/parent/fees", "fee-summary"],
    ["parent-results", "/parent/results", "result-card"],
    ["parent-result", `/parent/results/${gid(1701)}`, "result-score"],
  ] as const) {
    await page.goto(path);
    await page.getByTestId(ready).first().waitFor();
    await shot(slug);
  }
  await context.clearCookies();
});

for (const [name, width, height] of [
  ["1280", 1280, 800],
  ["390", 390, 844],
] as const) {
  test(`phase 6-7 admin test screens at ${name}px`, async ({ page, context }) => {
    test.setTimeout(240_000);
    mkdirSync(dir, { recursive: true });
    await page.setViewportSize({ width, height });
    const shot = async (slug: string, full = true) => {
      await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${dir}/${slug}-${name}.png`, fullPage: full });
    };
    await loginAs(page, ACCOUNTS.teacher);
    await page.goto("/tests");
    await page.getByTestId("test-list").waitFor();
    await shot("tests-list");
    await page.goto("/tests/bank");
    await page.getByTestId("bank-list").waitFor();
    await shot("question-bank");
    await page.goto("/tests/new");
    await page.getByRole("button", { name: "Select shown" }).click();
    await page.waitForTimeout(300);
    await shot("test-builder");
    await page.goto(`/tests/${gid(1701)}`);
    await page.getByText("Results published", { exact: true }).first().waitFor();
    await shot("test-detail");
    await page.goto(`/tests/${gid(1701)}/results`);
    await page.getByTestId("rank-table").waitFor();
    await shot("test-results");
    await context.clearCookies();
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto("/students");
    await page.getByRole("link", { name: /Aarav Demo Sharma/ }).click();
    await page.getByTestId("parent-card").waitFor();
    await shot("student-parent-link");
    await context.clearCookies();
  });
}

// Phase 8-9: staff screens at 1280, student and parent screens at 390.
test("phase 8-9 staff screenshots at 1280px", async ({ page }) => {
  test.setTimeout(240_000);
  mkdirSync(dir, { recursive: true });
  await page.setViewportSize({ width: 1280, height: 800 });
  const shot = async (slug: string) => {
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${dir}/${slug}-1280.png`, fullPage: true });
  };
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/announcements");
  await page.getByTestId("announcement-list").waitFor();
  await shot("announcements");
  await page.goto("/announcements/whatsapp?batch=00000000-0000-4000-8000-000000000301&m=Class%20tomorrow%20at%207%20AM");
  await page.getByTestId("wa-list").waitFor();
  await shot("whatsapp-list");
  await page.goto("/reports?r=collections");
  await page.getByTestId("rep-net").waitFor();
  await shot("reports-collections");
  await page.goto("/reports?r=attendance");
  await page.getByTestId("attendance-table").waitFor();
  await shot("reports-attendance");
  await page.goto("/ai");
  await page.getByTestId("ai-switches").waitFor();
  await shot("ai-settings");
  await page.goto("/notes");
  await page.getByTestId("notes-pending").waitFor();
  await shot("notes-review");
  await page.goto("/fees/reminders");
  await page.getByRole("button", { name: "Write drafts" }).click();
  await page.getByTestId("reminder-drafts").waitFor({ timeout: 15000 }).catch(() => {});
  await shot("fee-reminders");
  await page.goto("/tests/ai");
  await page.getByRole("button", { name: "Draft questions" }).waitFor();
  await shot("ai-question-drafts");
});

test("phase 8-9 student and parent screenshots at 390px", async ({ page, context }) => {
  test.setTimeout(240_000);
  mkdirSync(dir, { recursive: true });
  await page.setViewportSize({ width: 390, height: 844 });
  const shot = async (slug: string) => {
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${dir}/${slug}-390.png`, fullPage: true });
  };
  await loginAs(page, ACCOUNTS.student);
  await page.goto("/home");
  await page.getByTestId("home-notices").waitFor();
  await shot("student-home-notices");
  await page.goto("/learn/notes");
  await page.getByTestId("my-notes").waitFor();
  await shot("student-notes-upload");
  await context.clearCookies();
  await loginAs(page, ACCOUNTS.parent);
  await page.goto("/home");
  await page.getByTestId("home-notices").waitFor();
  await shot("parent-home-notices");
});
