import { expect, test, type Browser, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { ACCOUNTS, expectNoHorizontalScroll, loginAs } from "./helpers";

/** Round R6: win photos, the public results page, homework lock and reminders, the .ics download, teacher remark edit. */
const baseURL = () => test.info().project.use.baseURL;
async function as(browser: Browser, who: string) {
  const ctx = await browser.newContext({ baseURL: baseURL() });
  const page = await ctx.newPage();
  await loginAs(page, who);
  return { ctx, page };
}
const stamp = Date.now().toString(36);
// A real 1x1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const PDF = Buffer.from("%PDF-1.4\n%R6 e2e\n1 0 obj\n<<>>\nendobj\n");
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function serious(page: Page) {
  await page.waitForLoadState("networkidle").catch(() => {});
  const out = await new AxeBuilder({ page }).exclude("iframe").withTags(TAGS).analyze();
  return out.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")}`);
}

test.describe("R6", () => {
  test("wins: photo upload is validated, the public page shows first names only, private photos stay private", async ({ browser }) => {
    const a = await as(browser, ACCOUNTS.adminGeeta);
    await a.page.goto("/wins");
    const form = a.page.getByTestId("win-form");
    // a PDF is not a photo
    await form.getByLabel("Student", { exact: true }).fill(`Bad File ${stamp}`);
    await form.getByLabel("Exam").fill("JEE Main 2026");
    await form.getByLabel("Rank or score").fill("AIR 1");
    await form.getByLabel("Photo (optional)").setInputFiles({ name: "x.png", mimeType: "image/png", buffer: PDF });
    await form.getByRole("button", { name: "Post win" }).click();
    await expect(a.page.getByText(/PNG or JPEG/).first()).toBeVisible();
    // a public win with a photo, a consented one that stays off the public page, a private one
    const post = async (name: string, opts: { photo: boolean; consent: boolean; pub: boolean }) => {
      await form.getByLabel("Student", { exact: true }).fill(name);
      await form.getByLabel("Exam").fill("NEET 2026");
      await form.getByLabel("Rank or score").fill("AIR 77");
      if (opts.photo) await form.getByLabel("Photo (optional)").setInputFiles({ name: "pic.png", mimeType: "image/png", buffer: PNG });
      if (opts.consent) await form.getByLabel(/The family agreed/).check();
      if (opts.pub) await form.getByLabel(/public results page/).check();
      await form.getByRole("button", { name: "Post win" }).click();
      await expect(a.page.getByText("Win posted").first()).toBeVisible();
      await a.page.goto("/wins");
    };
    await post(`Pooja${stamp} Surname Public`, { photo: true, consent: true, pub: true });
    await post(`Karan${stamp} Surname Consent`, { photo: true, consent: true, pub: false });
    await post(`Meera${stamp} Surname Private`, { photo: true, consent: false, pub: false });
    expect(await a.page.getByTestId("win-photo").count()).toBeGreaterThanOrEqual(3);

    // anyone, no login: the public page
    const anon = await browser.newContext({ baseURL: baseURL() });
    const pub = await anon.newPage();
    await pub.goto("/results");
    await expect(pub.getByRole("heading", { level: 1, name: "Our results" })).toBeVisible();
    const card = pub.getByTestId("public-win").filter({ hasText: `Pooja${stamp}` });
    await expect(card).toHaveCount(1);
    await expect(card.getByRole("heading", { level: 2 })).toHaveText(`Pooja${stamp}`);
    await expect(pub.locator("body")).not.toContainText("Surname");
    await expect(pub.locator("body")).not.toContainText(`Karan${stamp}`);
    await expect(pub.locator("body")).not.toContainText(`Meera${stamp}`);
    const img = card.locator("img");
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0);
    // the same page needs no script of its own and does not grow a horizontal scrollbar
    await pub.setViewportSize({ width: 390, height: 800 });
    await expectNoHorizontalScroll(pub);
    // photo route: public photo opens for a stranger; the others are a plain 404
    const html = await pub.content();
    const publicId = /\/api\/wins\/([0-9a-f-]{36})\/photo/.exec(html)![1];
    expect((await anon.request.get(`/api/wins/${publicId}/photo`)).status()).toBe(200);
    const r = await anon.request.get(`/api/wins/${publicId}/photo`);
    expect(r.headers()["content-type"]).toBe("image/png");
    expect(r.headers()["x-content-type-options"]).toBe("nosniff");
    expect((await anon.request.get(`/api/wins/00000000-0000-4000-8000-000000000000/photo`)).status()).toBe(404);
    expect((await anon.request.get(`/api/wins/not-an-id/photo`)).status()).toBe(404);
    await anon.close();

    // a student sees the photo of the consented win only, and no private photo opens for them
    const s = await as(browser, ACCOUNTS.student);
    await s.page.goto("/wins");
    const list = s.page.getByTestId("wins-list");
    await expect(list.getByTestId("win").filter({ hasText: `Karan${stamp} Surname Consent` }).getByTestId("win-photo")).toBeVisible();
    await expect(list.getByTestId("win").filter({ hasText: "A student" }).first().getByTestId("win-photo")).toHaveCount(0);
    const src = async (name: string) => (await a.page.getByTestId("win").filter({ hasText: name }).getByTestId("win-photo").getAttribute("src"))!;
    expect((await s.page.request.get(await src(`Karan${stamp} Surname Consent`))).status()).toBe(200);
    expect((await s.page.request.get(await src(`Pooja${stamp} Surname Public`))).status()).toBe(200);
    expect((await s.page.request.get(await src(`Meera${stamp} Surname Private`))).status()).toBe(404);
    await s.ctx.close();
    await a.ctx.close();
  });

  test("homework: a teacher closes and reopens submissions, auto-lock is set at creation, a reminder reaches the student", async ({ browser }) => {
    const t = await as(browser, ACCOUNTS.teacher);
    await t.page.goto("/homework");
    const form = t.page.getByTestId("homework-form");
    await form.getByLabel("Batch").selectOption({ index: 0 });
    const title = `Reminder DPP ${stamp}`;
    await form.getByLabel("Title").fill(title);
    await form.getByLabel("Due on").fill(new Date(Date.now() + 86_400_000 + 5.5 * 3_600_000).toISOString().slice(0, 10));
    await form.getByLabel(/Close submissions after the due date/).check();
    await form.getByRole("button", { name: "Assign" }).click();
    await expect(t.page.getByText("Homework assigned")).toBeVisible();
    await t.page.goto("/homework");
    const row = t.page.getByTestId("homework-row").filter({ hasText: title });
    await expect(row).toContainText("Closes after due date");

    // the owner runs the jobs (the same tick as the daily cron): the student is reminded
    const o = await as(browser, ACCOUNTS.owner);
    await o.page.goto("/system");
    await o.page.getByRole("button", { name: "Run jobs now" }).click();
    await expect(o.page).toHaveURL(/\/system\?ran=/);
    await o.ctx.close();
    const s = await as(browser, ACCOUNTS.student);
    await s.page.goto("/inbox");
    await expect(s.page.getByTestId("inbox-item").filter({ hasText: `Homework due tomorrow: ${title}` })).toHaveCount(1);
    // a second run sends nothing more
    const o2 = await as(browser, ACCOUNTS.owner);
    await o2.page.goto("/system");
    await o2.page.getByRole("button", { name: "Run jobs now" }).click();
    await expect(o2.page).toHaveURL(/\/system\?ran=/);
    await o2.ctx.close();
    await s.page.goto("/inbox");
    await expect(s.page.getByTestId("inbox-item").filter({ hasText: `Homework due tomorrow: ${title}` })).toHaveCount(1);

    // lock by hand: the student can no longer mark it
    await s.page.goto("/homework");
    const item = s.page.getByTestId("homework").filter({ hasText: title });
    await expect(item.getByRole("button", { name: "Mark done" })).toBeVisible();
    await row.getByTestId("homework-lock-toggle").click();
    await expect(t.page.getByText("Submissions closed")).toBeVisible();
    await s.page.reload();
    const closed = s.page.getByTestId("homework").filter({ hasText: title });
    await expect(closed.getByTestId("homework-closed")).toBeVisible();
    await expect(closed.getByRole("button", { name: "Mark done" })).toHaveCount(0);
    await t.page.reload();
    await expect(t.page.getByTestId("homework-row").filter({ hasText: title }).getByTestId("homework-locked")).toBeVisible();
    // reopen
    await t.page.getByTestId("homework-row").filter({ hasText: title }).getByTestId("homework-lock-toggle").click();
    await expect(t.page.getByText("Submissions reopened")).toBeVisible();
    await s.page.reload();
    await expect(s.page.getByTestId("homework").filter({ hasText: title }).getByRole("button", { name: "Mark done" })).toBeVisible();
    await s.ctx.close();
    await t.ctx.close();
  });

  test("remarks: the author edits, the parent reads the new text, others cannot, the audit log notes it", async ({ browser }) => {
    const t = await as(browser, ACCOUNTS.teacher);
    await t.page.goto("/remarks");
    await t.page.getByLabel("Find a student to write about").fill("Demo Student");
    await t.page.getByRole("button", { name: "Find", exact: true }).click();
    const card = t.page.getByTestId("remark-student").filter({ hasText: /^Demo Student(?! Two)/ }).first();
    await card.getByLabel("Remark").fill(`First draft ${stamp}`);
    await card.getByRole("button", { name: "Save remark" }).click();
    await expect(t.page.getByText("Remark saved")).toBeVisible();
    await t.page.goto("/remarks");
    const item = t.page.getByTestId("remark").filter({ hasText: `First draft ${stamp}` });
    await item.getByTestId("remark-edit").locator("summary").click();
    await item.getByTestId("remark-edit").getByLabel("Remark").fill(`Second draft ${stamp}`);
    await item.getByRole("button", { name: "Save changes" }).click();
    await expect(t.page.getByText("Remark updated")).toBeVisible();
    await t.page.goto("/remarks");
    const edited = t.page.getByTestId("remark").filter({ hasText: `Second draft ${stamp}` });
    await expect(edited).toHaveCount(1);
    await expect(edited.getByTestId("remark-edited")).toBeVisible();
    await expect(t.page.getByTestId("remark").filter({ hasText: `First draft ${stamp}` })).toHaveCount(0);
    // the parent sees the new text; an admin sees it but has no edit control
    const p = await as(browser, ACCOUNTS.parent);
    await p.page.goto("/progress");
    await expect(p.page.getByTestId("remark-list")).toContainText(`Second draft ${stamp}`);
    await expect(p.page.getByTestId("remark-edit")).toHaveCount(0);
    await p.ctx.close();
    const a = await as(browser, ACCOUNTS.adminGeeta);
    await a.page.goto("/remarks");
    await expect(a.page.getByTestId("remark").filter({ hasText: `Second draft ${stamp}` })).toHaveCount(1);
    await expect(a.page.getByTestId("remark-edit")).toHaveCount(0);
    await a.page.goto("/audit");
    await expect(a.page.getByText("Teacher remark edited").first()).toBeVisible();
    await a.ctx.close();
    await t.ctx.close();
  });

  test("calendar: the .ics download is a valid calendar for the signed-in person only", async ({ browser }) => {
    const anon = await browser.newContext({ baseURL: baseURL() });
    expect((await anon.request.get("/api/calendar/ics")).status()).toBe(401);
    await anon.close();
    for (const who of [ACCOUNTS.student, ACCOUNTS.parent, ACCOUNTS.teacher, ACCOUNTS.adminGeeta]) {
      const u = await as(browser, who);
      await u.page.goto("/calendar");
      const href = await u.page.getByTestId("ics-link").getAttribute("href");
      expect(href).toMatch(/^\/api\/calendar\/ics\?month=\d{4}-\d{2}$/);
      const r = await u.page.request.get(href!);
      expect(r.status()).toBe(200);
      expect(r.headers()["content-type"]).toContain("text/calendar");
      expect(r.headers()["content-disposition"]).toContain(".ics");
      const body = await r.text();
      expect(body.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")).toBe(true);
      expect(body.endsWith("END:VCALENDAR\r\n")).toBe(true);
      expect(body).toContain("TZID:Asia/Kolkata");
      expect(body).not.toMatch(/[^\r]\n/); // every line break is CRLF
      for (const line of body.split("\r\n")) expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(75);
      expect((body.match(/BEGIN:VEVENT/g) ?? []).length).toBe((body.match(/END:VEVENT/g) ?? []).length);
      if (who === ACCOUNTS.student) {
        expect(body).toMatch(/DTSTART;TZID=Asia\/Kolkata:\d{8}T\d{6}/); // classes are timed
        expect(body).not.toContain("Demo Student Two");
      }
      await u.ctx.close();
    }
    // a bad month falls back to this month rather than failing
    const s = await as(browser, ACCOUNTS.student);
    expect((await s.page.request.get("/api/calendar/ics?month=garbage&months=99")).status()).toBe(200);
    await s.ctx.close();
  });

  test("accessibility: serious and critical axe findings are zero on the new and changed pages at 1440 and 390", async ({ browser }) => {
    const pages: { who: string | null; path: string }[] = [
      { who: null, path: "/results" },
      { who: ACCOUNTS.adminGeeta, path: "/wins" },
      { who: ACCOUNTS.student, path: "/wins" },
      { who: ACCOUNTS.teacher, path: "/homework" },
      { who: ACCOUNTS.student, path: "/homework" },
      { who: ACCOUNTS.teacher, path: "/remarks" },
      { who: ACCOUNTS.student, path: "/calendar" },
      { who: ACCOUNTS.student, path: "/inbox" },
    ];
    const found: string[] = [];
    for (const p of pages) {
      const ctx = p.who ? (await as(browser, p.who)).ctx : await browser.newContext({ baseURL: baseURL() });
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(p.path);
        await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
        const v = await serious(page);
        if (v.length) found.push(`${p.path} @${width} (${p.who ?? "public"}): ${v.join("; ")}`);
        if (width === 390) await expectNoHorizontalScroll(page);
      }
      await ctx.close();
    }
    expect(found).toEqual([]);
  });
});
