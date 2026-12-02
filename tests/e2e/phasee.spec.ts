import { test, expect, type Browser, type Page } from "@playwright/test";
import { ACCOUNTS, loginAs } from "./helpers";

// Demo data lives in memory per server instance, so write-then-read flows only run against a single local server.
const deployed = (process.env.E2E_BASE_URL ?? "").includes("vercel.app");

/** The next day from tomorrow on that is not a Sunday (Class 10 Morning meets Monday to Saturday at 07:00). */
function classDay() {
  const d = new Date(Date.now() + 5.5 * 3600_000 + 86_400_000);
  if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** A context for `who`; with JavaScript off it keeps only the session cookie of a normal sign-in. */
async function inNewContext(browser: Browser, who: string, javaScriptEnabled = true) {
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, javaScriptEnabled });
  const page = await ctx.newPage();
  if (javaScriptEnabled) await loginAs(page, who);
  else {
    const withJs = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    const p = await withJs.newPage();
    await loginAs(p, who);
    await ctx.addCookies(await withJs.cookies());
    await withJs.close();
  }
  return { ctx, page };
}

const row = (page: Page) => page.locator("li[data-status]").filter({ hasText: "Class 10 Morning" });

test.describe("phase E: notification centre", () => {
  test.skip(deployed, "write-then-read needs a single server instance");
  test.describe.configure({ mode: "serial" });
  const day = classDay();
  let eventHref = "";

  test("cancelling a class notifies the student and parent: JS-free badge, mark read by plain form, teacher inbox", async ({ page, browser }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto(`/timetable?date=${day}`);
    const r = row(page).first();
    await expect(r).toBeVisible();
    await r.getByText("Change", { exact: true }).click();
    await r.locator("select[name=reasonCode]").first().selectOption("holiday");
    await r.getByRole("button", { name: "Cancel this class" }).click();
    await expect(row(page).first()).toHaveAttribute("data-status", "cancelled");

    for (const who of [ACCOUNTS.student, ACCOUNTS.parent]) {
      const student = who === ACCOUNTS.student;
      const { ctx, page: home } = await inNewContext(browser, who, false);
      await home.goto("/home");
      expect(await home.locator("script[src]").count()).toBe(0);
      await expect(home.getByTestId("home-unread")).toContainText(/\d+ new/);
      // The changed class carries a New badge.
      await expect(home.getByTestId("schedule-changes").getByTestId("class-new").first()).toBeVisible();
      await home.goto("/inbox");
      await expect(home.getByTestId("inbox-item").first()).toContainText("Class cancelled");
      await expect(home.getByTestId("inbox-item").first()).toContainText("Reason: Holiday");
      if (student) {
        // One row marked read by a plain form POST (no JavaScript in this context).
        await home.getByRole("button", { name: "Mark read" }).first().click();
        await expect(home).toHaveURL(/\/inbox/);
        await expect(home.getByTestId("inbox-item").first()).toHaveAttribute("data-unread", "false");
        // Earlier specs in a full run leave other unread items for this student: clear them with the page's Mark all read form.
        if (await home.getByRole("button", { name: "Mark all read" }).count()) {
          await home.getByRole("button", { name: "Mark all read" }).click();
          await expect(home.getByTestId("inbox-item").first()).toHaveAttribute("data-unread", "false");
        }
      } else {
        // Mark all read from the home card.
        await home.goto("/home");
        await home.getByRole("button", { name: "Mark all read" }).click();
        await expect(home).toHaveURL(/\/home$/);
      }
      await home.goto("/home");
      await expect(home.getByTestId("home-unread")).toHaveCount(0);
      await expect(home.getByTestId("class-new")).toHaveCount(0);
      await ctx.close();
    }

    // The teacher of the batch has it in their inbox with an unread badge in the menu.
    const t = await inNewContext(browser, ACCOUNTS.teacher);
    await t.page.goto("/inbox");
    await expect(t.page.getByTestId("inbox-item").first()).toContainText("Class cancelled");
    await t.ctx.close();
  });

  test("staff see who is not yet informed; one tap opens WhatsApp and records it; a second send is refused", async ({ page, context }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto("/notifications");
    const first = page.getByTestId("event-row").first();
    await expect(first).toContainText("Class cancelled");
    await expect(first).toContainText("not yet informed");
    await first.getByRole("link", { name: "Open" }).click();
    await expect(page.getByTestId("family-list")).toBeVisible();
    eventHref = new URL(page.url()).pathname;
    const families = page.getByTestId("family-row");
    // Student and parent already opened it in the app, so they are on the "Opened in the app" tab, not the pending list.
    const pendingBefore = await families.count();
    expect(pendingBefore).toBeGreaterThan(0);
    await expect(page.getByTestId("family-list")).not.toContainText("Demo Student");

    // No network in tests: answer the WhatsApp page ourselves.
    await context.route("https://wa.me/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<p>whatsapp</p>" }));
    const target = families.first();
    const who = (await target.locator("p").first().innerText()).trim();
    const studentId = await target.locator("input[name=student]").inputValue();
    // The form opens WhatsApp in a new tab; headless Chromium delays that tab, so point the form at this tab to follow the redirect.
    await target.locator("form").evaluate((f) => ((f as HTMLFormElement).target = "_self"));
    await target.getByRole("button", { name: /^WhatsApp/ }).click();
    await page.waitForURL(/^https:\/\/wa\.me\//);
    expect(page.url()).toMatch(/^https:\/\/wa\.me\/91\d{10}\?text=/);
    expect(decodeURIComponent(page.url())).toContain("Class cancelled");
    await page.goto(eventHref);

    // The family left the pending list and is on the "Sent on WhatsApp" tab.
    await page.reload();
    await expect(page.getByTestId("family-list")).not.toContainText(who);
    await page.getByRole("link", { name: /^Sent on WhatsApp/ }).click();
    await expect(page.getByTestId("family-list")).toContainText(who);
    await expect(page.getByTestId("family-list")).toContainText("sent by Demo Admin Geeta");
    await expect(page.getByTestId("family-list").getByRole("button", { name: /^WhatsApp/ })).toHaveCount(0);

    // A second tap (replayed POST) is refused with a message and does not redirect to WhatsApp.
    const id = eventHref.split("/").pop()!;
    const res = await page.request.post("/api/notifications/wa", { form: { event: id, student: studentId, back: eventHref }, maxRedirects: 0 });
    expect(res.status()).toBe(303);
    expect(decodeURIComponent(res.headers()["location"].replaceAll("+", " "))).toContain("Already messaged by Demo Admin Geeta");
    expect(res.headers()["location"]).not.toContain("wa.me");
  });

  test("another branch cannot open the notice; a student cannot open the staff pages; then the admin undoes the cancel", async ({ page, browser }) => {
    const k = await inNewContext(browser, ACCOUNTS.adminKalyanpur);
    await k.page.goto("/notifications");
    await expect(k.page.getByText("Class 10 Morning")).toHaveCount(0);
    const res = await k.page.goto(eventHref);
    expect(res?.status()).toBe(404);
    await k.ctx.close();

    const s = await inNewContext(browser, ACCOUNTS.student);
    await s.page.goto("/notifications");
    await expect(s.page).toHaveURL(/\/home$/); // a student is sent back to their own home
    await s.ctx.close();

    // Undo the cancel (keeps the demo data as it was); everyone gets a "back as scheduled" notice.
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto(`/timetable?date=${day}`);
    await page.getByTestId("changes").getByRole("button", { name: "Undo" }).first().click();
    await expect(page.getByTestId("changes")).toContainText("Undone");
    const st = await inNewContext(browser, ACCOUNTS.student, false);
    await st.page.goto("/inbox");
    await expect(st.page.getByTestId("inbox-item").first()).toContainText("Schedule change undone");
    await st.ctx.close();
  });

  test("an announcement lands in the inbox of its batch only", async ({ page, browser }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto("/announcements");
    await page.locator("select[name=target]").selectOption("batch");
    await page.locator("select[name=batchId]").selectOption("00000000-0000-4000-8000-000000000301");
    const title = `Unit test on Friday ${Date.now() % 100000}`;
    await page.getByLabel("Title").fill(title);
    await page.getByLabel("Message").fill("Chapters one to three.");
    await page.getByRole("button", { name: "Post" }).click();
    await expect(page.getByTestId("announcement-list")).toContainText(title);
    const s = await inNewContext(browser, ACCOUNTS.student);
    await s.page.goto("/inbox");
    await expect(s.page.getByTestId("inbox-list")).toContainText(title);
    await s.ctx.close();
  });
});
