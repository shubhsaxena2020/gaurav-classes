import { test, expect, type Browser } from "@playwright/test";
import { ACCOUNTS, loginAs } from "./helpers";

// Demo data lives in memory per server instance, so write-then-read flows only run against a single local server.
const deployed = (process.env.E2E_BASE_URL ?? "").includes("vercel.app");

/** A day n days from today in India that is neither Saturday nor Sunday: Class 10 Morning meets Monday to Saturday at 07:00, so a one-day shift from here always lands on another class day (never on Sunday). */
function classDay(n: number) {
  const d = new Date(Date.now() + 5.5 * 3600_000 + n * 86_400_000);
  if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1);
  if (d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

async function inNewContext(browser: Browser, who: string) {
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const page = await ctx.newPage();
  await loginAs(page, who);
  return { ctx, page };
}

test.describe("phase C: closures and bulk changes", () => {
  test.skip(deployed, "write-then-read needs a single server instance");
  test.describe.configure({ mode: "serial" });
  const closed = classDay(40);
  const bulkDay = classDay(48);

  test("closure: preview lists the classes, publishing cancels them, teacher and student see it, undo restores", async ({ page, browser }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto("/timetable/closures");
    await page.getByLabel("First day", { exact: true }).fill(closed);
    await page.getByLabel("Name", { exact: true }).fill("E2E Founders Day");
    await page.getByRole("button", { name: "Preview what it cancels" }).click();
    await expect(page.getByTestId("closure-preview-summary")).toContainText(/\d+ classes? would be cancelled/);
    await expect(page.getByTestId("closure-classes")).toContainText("Class 10 Morning");
    // Previewing changed nothing: the class on that day is still live.
    await page.goto(`/timetable?date=${closed}`);
    await expect(page.locator("li[data-status]").filter({ hasText: "Class 10 Morning" }).first()).toHaveAttribute("data-status", "scheduled");

    await page.goto(`/timetable/closures?branch=00000000-0000-4000-8000-000000000101&from=${closed}&to=${closed}&title=E2E+Founders+Day&kind=holiday&preview=1`);
    await page.getByRole("button", { name: /^Publish and cancel/ }).click();
    await expect(page.getByText(/Closure published: \d+ classes? cancelled/)).toBeVisible();
    await page.goto("/timetable/closures");
    await expect(page.getByTestId("closures")).toContainText("E2E Founders Day");

    await page.goto(`/timetable?date=${closed}`);
    const cls = page.locator("li[data-status]").filter({ hasText: "Class 10 Morning" }).first();
    await expect(cls).toHaveAttribute("data-status", "cancelled");
    await expect(cls).toContainText("Cancelled");

    // The teacher sees the cancelled class and the calendar entry, but cannot open the admin screen.
    const t = await inNewContext(browser, ACCOUNTS.teacher);
    await t.page.goto(`/timetable?date=${closed}`);
    await expect(t.page.getByTestId("closure-calendar")).toContainText("E2E Founders Day");
    await expect(t.page.locator("li[data-status=cancelled]").first()).toBeVisible();
    await t.page.goto("/timetable/closures");
    await expect(t.page).toHaveURL(/\/portal$/); // turned away to the teacher home
    await t.page.goto("/inbox");
    await expect(t.page.getByTestId("inbox-item").first()).toContainText("E2E Founders Day");
    await t.ctx.close();

    // The student and a parent get exactly one notice for the closure.
    for (const who of [ACCOUNTS.student, ACCOUNTS.parent]) {
      const s = await inNewContext(browser, who);
      await s.page.goto("/inbox");
      await expect(s.page.getByTestId("inbox-item").filter({ hasText: "E2E Founders Day" })).toHaveCount(1);
      await s.ctx.close();
    }

    // R7: one centre, so the second admin login sees the closure too.
    const k = await inNewContext(browser, ACCOUNTS.adminKalyanpur);
    await k.page.goto("/timetable/closures");
    await expect(k.page.getByText("E2E Founders Day").first()).toBeVisible();
    await k.ctx.close();

    // Undo restores the class and tells people.
    await page.goto("/timetable/closures");
    await page.getByRole("button", { name: "Undo closure" }).first().click();
    await expect(page.getByText(/Undone recently:.*E2E Founders Day/)).toBeVisible(); // it left the calendar
    await page.goto(`/timetable?date=${closed}`);
    await expect(page.locator("li[data-status]").filter({ hasText: "Class 10 Morning" }).first()).toHaveAttribute("data-status", "scheduled");
    const s2 = await inNewContext(browser, ACCOUNTS.student);
    await s2.page.goto("/inbox");
    await expect(s2.page.getByTestId("inbox-item").filter({ hasText: "Closure cancelled: E2E Founders Day" })).toHaveCount(1);
    await s2.ctx.close();
  });

  test("bulk: the preview shows a clash and applying is refused; a clean shift applies, shows, and undoes in one step", async ({ page }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    // Moving Class 10 Morning one day later lands on the next morning class of the same batch: a clash, listed before anything is written.
    await page.goto("/timetable/bulk");
    await page.getByLabel("Batch (optional if you pick a teacher)").selectOption({ label: "Class 10 Morning" });
    await page.getByLabel("First day", { exact: true }).fill(bulkDay);
    await page.getByLabel("Move by days").fill("1");
    await page.getByLabel("Reason").selectOption("teacher_leave");
    await page.getByRole("button", { name: "Preview every affected class" }).click();
    await expect(page.getByTestId("bulk-preview-summary")).toContainText(/1 class would change.*1 has a problem/);
    await expect(page.getByTestId("bulk-items").locator("[data-clash='1']")).toContainText("This batch already has a class");
    await page.getByRole("button", { name: /^Apply to 1 class/ }).click();
    await expect(page.getByText(/cannot be changed as asked/)).toBeVisible();
    await page.goto(`/timetable?date=${bulkDay}`);
    await expect(page.locator("li[data-status]").filter({ hasText: "Class 10 Morning" }).first()).toHaveAttribute("data-status", "scheduled");

    // Two hours later (07:00 to 09:00) is clean.
    await page.goto("/timetable/bulk");
    await page.getByLabel("Batch (optional if you pick a teacher)").selectOption({ label: "Class 10 Morning" });
    await page.getByLabel("First day", { exact: true }).fill(bulkDay);
    await page.getByLabel("Move by minutes").fill("120");
    await page.getByLabel("Reason").selectOption("room_unavailable");
    await page.getByRole("button", { name: "Preview every affected class" }).click();
    await expect(page.getByTestId("bulk-preview-summary")).toContainText(/1 class would change in 1 batch; none has a clash/);
    await page.getByRole("button", { name: /^Apply to 1 class/ }).click();
    await expect(page.getByText(/Done: 1 class changed/)).toBeVisible();

    await page.goto(`/timetable?date=${bulkDay}`);
    const rows = page.locator("li[data-status]").filter({ hasText: "Class 10 Morning" });
    await expect(rows.first()).toHaveAttribute("data-status", "rescheduled");
    await expect(rows.nth(1)).toHaveAttribute("data-status", "scheduled");
    await expect(rows.nth(1)).toContainText("09:00");

    // One undo restores it.
    await page.goto("/timetable/bulk");
    await expect(page.getByTestId("bulk-recent")).toContainText("1 class,");
    await page.getByRole("button", { name: "Undo all" }).first().click();
    await expect(page.getByTestId("bulk-recent")).toContainText("Undone");
    await page.goto(`/timetable?date=${bulkDay}`);
    await expect(page.locator("li[data-status]").filter({ hasText: "Class 10 Morning" })).toHaveCount(1);
    await expect(page.locator("li[data-status]").filter({ hasText: "Class 10 Morning" }).first()).toHaveAttribute("data-status", "scheduled");
  });

  test("a student is turned away from both admin screens", async ({ browser }) => {
    const s = await inNewContext(browser, ACCOUNTS.student);
    for (const path of ["/timetable/bulk", "/timetable/closures"]) {
      await s.page.goto(path);
      await expect(s.page).toHaveURL(/\/home$/); // turned away to the student home
    }
    await s.ctx.close();
  });
});
