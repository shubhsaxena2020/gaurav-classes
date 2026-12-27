import { test, expect, type Browser } from "@playwright/test";
import { ACCOUNTS, cancelForHoliday, loginAs, openTimetableOption, weekClasses } from "./helpers";

// Demo data lives in memory per server instance, so write-then-read flows only run against a single local server.
const deployed = (process.env.E2E_BASE_URL ?? "").includes("vercel.app");

/** The next day from tomorrow on that is not a Sunday (Class 10 Morning meets Monday to Saturday at 07:00). */
function classDay() {
  const d = new Date(Date.now() + 5.5 * 3600_000 + 86_400_000); // tomorrow in India
  if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

async function inNewContext(browser: Browser, who: string, javaScriptEnabled = true) {
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, javaScriptEnabled });
  const page = await ctx.newPage();
  if (javaScriptEnabled) await loginAs(page, who);
  else {
    // Sign in with JavaScript on, then keep the session cookie in a JS-free context.
    const withJs = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    const p = await withJs.newPage();
    await loginAs(p, who);
    await ctx.addCookies(await withJs.cookies());
    await withJs.close();
  }
  return { ctx, page };
}

test.describe("phase B: schedule changes reach students and parents", () => {
  test.skip(deployed, "write-then-read needs a single server instance");
  test.describe.configure({ mode: "serial" });
  const day = classDay();

  test("admin cancels a class; student and parent see it on /home without JavaScript; admin undoes it", async ({ page, browser }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto(`/timetable?date=${day}`);
    await cancelForHoliday(page, day, "Class 10 Morning");
    // The change is listed with an Undo button.
    await openTimetableOption(page, "Recent changes & undo");
    await expect(page.getByTestId("changes")).toContainText("Cancelled");

    // Both roles see the cancellation with JavaScript switched off.
    for (const who of [ACCOUNTS.student, ACCOUNTS.parent]) {
      const { ctx, page: home } = await inNewContext(browser, who, false);
      await home.goto("/home");
      const changes = home.getByTestId("schedule-changes");
      await expect(changes).toBeVisible();
      await expect(changes).toContainText("Class 10 Morning");
      await expect(changes).toContainText("Cancelled (Holiday)");
      await ctx.close();
    }

    // Undo it.
    await page.getByTestId("changes").getByRole("button", { name: "Undo" }).first().click();
    await expect(page.getByTestId("changes")).toContainText("Undone");
    await page.goto(`/timetable?date=${day}`);
    await expect(weekClasses(page, day, "Class 10 Morning")).toHaveAttribute("data-status", "scheduled");
    const { ctx, page: home } = await inNewContext(browser, ACCOUNTS.student, false);
    await home.goto("/home");
    await expect(home.getByTestId("schedule-changes")).toHaveCount(0);
    await ctx.close();
  });

  test("a clash is refused with a message and nothing changes; a teacher can cancel their own class but gets no substitute option", async ({ page, browser }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto(`/timetable?date=${day}`);
    const r = weekClasses(page, day, "Class 10 Morning");
    await r.getByRole("button", { name: /^Change / }).click();
    // Move onto 17:00 the same day: the Maths teacher teaches Class 9 Foundation then (Mon-Fri) or Class 12 Science (Sat 16:00).
    const move = page.getByRole("dialog", { name: "Change class" }).locator("form").filter({ has: page.getByRole("button", { name: "Move class" }) });
    await move.locator("input[name=moveStart]").fill("17:00");
    await move.locator("input[name=moveEnd]").fill("17:30");
    await move.locator("select[name=reasonCode]").selectOption("exam");
    await move.getByRole("button", { name: "Move class" }).click();
    await expect(move.getByRole("alert")).toContainText(/already (teaches|has)/);
    await expect(r).toHaveAttribute("data-status", "scheduled");

    const { ctx, page: t } = await inNewContext(browser, ACCOUNTS.teacher);
    await t.goto(`/timetable?date=${day}`);
    const tr = weekClasses(t, day, "Class 10 Morning");
    await expect(tr).toBeVisible();
    await tr.getByRole("button", { name: /^Change / }).click();
    const dialog = t.getByRole("dialog", { name: "Change class" });
    await expect(dialog.getByRole("button", { name: "Cancel this class" })).toBeVisible();
    await expect(dialog.getByText("Substitute teacher")).toHaveCount(0);
    await ctx.close();
  });
});
