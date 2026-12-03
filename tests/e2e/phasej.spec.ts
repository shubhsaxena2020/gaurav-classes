import { test, expect, type Browser } from "@playwright/test";
import { ACCOUNTS, loginAs } from "./helpers";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const MATHS10 = id(301);
const SCIENCE12 = id(302);
const deployed = (process.env.E2E_BASE_URL ?? "").includes("vercel.app");

/** A signed-in context with scripts blocked, like the student's phone on /home. */
async function jsFree(browser: Browser, who: string) {
  const withJs = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const p = await withJs.newPage();
  await loginAs(p, who);
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, javaScriptEnabled: false });
  await ctx.addCookies(await withJs.cookies());
  await withJs.close();
  return { ctx, page: await ctx.newPage() };
}

test.describe("phase J: notices, feedback, syllabus", () => {
  test.skip(deployed, "write-then-read needs a single server instance");
  test.describe.configure({ mode: "serial" });

  test("a student sees only the notices targeted at them, and an open is counted for staff", async ({ page, browser }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto("/announcements");
    const post = async (target: string, batch: string | null, title: string, category: string) => {
      await page.locator("select[name=target]").selectOption(target);
      if (batch) await page.locator("select[name=batchId]").selectOption(batch);
      await page.locator("select[name=category]").selectOption(category);
      await page.locator("input[name=title]").fill(title);
      await page.locator("textarea[name=body]").fill("Details follow.");
      await page.getByRole("button", { name: "Post" }).click();
      await expect(page.getByText("Announcement posted.")).toBeVisible();
    };
    await post("batch", MATHS10, "PJ maths batch notice", "exam");
    await post("batch", SCIENCE12, "PJ science batch notice", "fee");
    const s = await jsFree(browser, ACCOUNTS.student);
    await s.page.goto("/home");
    const notices = s.page.getByTestId("home-notices");
    await expect(notices).toContainText("PJ maths batch notice");
    await expect(notices).toContainText("Exam");
    await expect(notices).not.toContainText("PJ science batch notice");
    // "Mark read" is a plain form: the open is recorded and the staff count follows.
    const card = notices.locator("article", { hasText: "PJ maths batch notice" });
    await card.getByTestId("notice-mark-read").click();
    await expect(s.page.getByTestId("home-notices").locator("article", { hasText: "PJ maths batch notice" }).getByTestId("notice-mark-read")).toHaveCount(0);
    await s.ctx.close();
    await page.goto("/announcements");
    const mine = page.locator("article", { hasText: "PJ maths batch notice" });
    await expect(mine.getByTestId("read-counts")).toContainText(/students 1 of \d+/);
    const other = page.locator("article", { hasText: "PJ science batch notice" });
    await expect(other.getByTestId("read-counts")).toContainText("students 0 of");
  });

  test("an attended class can be rated once from the JS-free home screen; staff see only aggregates", async ({ page, browser }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto(`/attendance/${MATHS10}`);
    await expect(page.getByTestId("roster").getByRole("button").first()).toBeVisible();
    await page.getByRole("button", { name: "Save attendance" }).click(); // everyone present (replaces any earlier sheet today)
    await expect(page.getByText(/Saved: \d+ present/)).toBeVisible();
    const s = await jsFree(browser, ACCOUNTS.student);
    await s.page.goto("/home");
    const form = s.page.getByTestId("home-rate"); // one compact card: pick the class, tap 1-5
    await expect(form).toBeVisible();
    await expect(s.page.getByTestId("rate-form")).toHaveCount(0);
    const options = await form.getByTestId("rate-class").locator("option").count();
    await form.getByText("5", { exact: true }).click();
    await form.getByLabel(/Comment/).fill("Clear and quick");
    await form.getByRole("button", { name: "Send rating" }).click();
    await expect(s.page.getByTestId("home-flash")).toContainText("Thank you");
    if (options > 1) await expect(s.page.getByTestId("home-rate").getByTestId("rate-class").locator("option")).toHaveCount(options >= 10 ? 10 : options - 1); // the rated class leaves the list (the picker shows at most 10)
    else await expect(s.page.getByTestId("home-rate")).toHaveCount(0);
    await s.ctx.close();
    await page.goto("/feedback");
    await expect(page.getByTestId("feedback-batches")).toContainText("Class 10 Morning");
    await expect(page.getByText("Clear and quick")).toHaveCount(0);
  });

  test("a plan: admin adds units and marks one covered; the student reads the progress and cannot reach the page", async ({ page, browser }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto(`/syllabus/${MATHS10}`);
    const add = async (title: string, date: string) => {
      await page.getByLabel("Subject", { exact: true }).fill("Maths");
      await page.getByLabel("Unit", { exact: true }).fill(title);
      await page.getByLabel("Target date", { exact: true }).fill(date);
      await page.getByRole("button", { name: "Add unit" }).click();
      await expect(page.getByText(title, { exact: true })).toBeVisible();
    };
    await add("PJ Algebra", "2026-01-10");
    await add("PJ Geometry", "2099-01-10");
    await expect(page.getByText(/Behind by 1/).first()).toBeVisible();
    await page.locator("[data-testid=unit-row]", { hasText: "PJ Algebra" }).getByRole("button", { name: "Mark covered" }).click();
    await expect(page.locator("[data-testid=unit-row]", { hasText: "PJ Algebra" })).toHaveAttribute("data-covered", "1");
    await expect(page.getByText(/1 of 2 units covered \(50%\)/)).toBeVisible();
    await page.goto("/syllabus");
    await expect(page.getByTestId("syllabus-list")).toContainText("Class 10 Morning");
    const s = await jsFree(browser, ACCOUNTS.student);
    await s.page.goto("/home");
    await expect(s.page.getByTestId("home-syllabus")).toContainText("1 of 2 units covered");
    const denied = await s.page.goto("/syllabus");
    expect(denied?.url()).not.toMatch(/\/syllabus$/);
    await s.ctx.close();
  });
});
