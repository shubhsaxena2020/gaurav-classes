import { test, expect, type Browser } from "@playwright/test";
import { ACCOUNTS, loginAs, openTimetableOption } from "./helpers";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const MATHS10 = id(301);

// Demo data lives in memory per server instance, so write-then-read flows only run against a single local server.
const deployed = (process.env.E2E_BASE_URL ?? "").includes("vercel.app");

async function jsFreeContext(browser: Browser, who: string) {
  const withJs = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const p = await withJs.newPage();
  await loginAs(p, who);
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, javaScriptEnabled: false });
  await ctx.addCookies(await withJs.cookies());
  await withJs.close();
  return { ctx, page: await ctx.newPage() };
}

test.describe("phase D: session attendance", () => {
  test.skip(deployed, "write-then-read needs a single server instance");
  test.describe.configure({ mode: "serial" });

  test("admin marks a class with leave and medical codes; the monthly page and the student's JS-free page show them", async ({ page, browser }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto(`/attendance/${MATHS10}`);
    await expect(page.getByTestId("roster").getByRole("button").first()).toBeVisible();
    // A live class or a retry may already have saved marks for today's batch.
    await page.getByRole("button", { name: "All present", exact: true }).click();
    // Tap once: absent. The menu on a marked row switches it to leave or medical.
    await page.getByRole("button", { name: /^Demo Student Present/ }).click();
    await page.getByLabel("Reason for Demo Student").selectOption("medical");
    await page.getByRole("button", { name: /^Aarav Demo Sharma Present/ }).click();
    await page.getByLabel("Reason for Aarav Demo Sharma").selectOption("leave");
    await expect(page.getByTestId("attendance-summary")).toContainText("1 leave");
    await expect(page.getByTestId("attendance-summary")).toContainText("1 medical");
    await page.getByRole("button", { name: "Save attendance" }).click();
    await expect(page.getByText(/Saved: \d+ present, 0 absent, 0 late, 1 leave, 1 medical\./)).toBeVisible();
    // The sheet reads back with the codes.
    await page.reload();
    await expect(page.getByRole("button", { name: /^Demo Student Medical/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Aarav Demo Sharma Leave/ })).toBeVisible();
    // Monthly report: new columns, and excused days do not lower the percentage.
    await page.goto(`/attendance/${MATHS10}/report`);
    const row = page.locator("tr", { hasText: "Demo Student" }).first();
    await expect(page.getByRole("columnheader", { name: "Medical" })).toBeVisible();
    await expect(row).not.toContainText("low");
    // The student sees it on /learn/attendance with scripts blocked.
    const s = await jsFreeContext(browser, ACCOUNTS.student);
    await s.page.goto("/learn/attendance");
    await expect(s.page.getByTestId("attendance-card").first()).toContainText("Medical 1");
    await expect(s.page.getByText("Medical").first()).toBeVisible();
    await s.ctx.close();
  });

  test("the landing page lists batches with a search box and today's marked state", async ({ page }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto("/attendance");
    await expect(page.getByRole("heading", { name: "Class 10 Morning" })).toBeVisible();
    await expect(page.getByText("Marked today").first()).toBeVisible();
    await expect(page.getByText(/Cancelled classes never count/)).toBeVisible();
  });

  test("an extra class can be kept out of the attendance percentage", async ({ page }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto("/timetable");
    await openTimetableOption(page, "Add an extra class");
    const form = page.locator("form", { has: page.locator('select[name="extraCounts"]') });
    await expect(form.locator('select[name="extraCounts"]')).toHaveValue("1");
    await expect(form.locator('select[name="extraCounts"] option')).toHaveCount(2);
    await form.getByLabel("Attendance percentage").selectOption("0");
    await expect(form.getByLabel("Attendance percentage")).toHaveValue("0");
  });
});
