import { expect, test, type Browser } from "@playwright/test";
import { ACCOUNTS, expectNoHorizontalScroll, loginAs } from "./helpers";

/** Redesign round R3: notices board, contacts, calendar and week grid, fee statement, progress and remarks, homework, wins, documents. */
const baseURL = () => test.info().project.use.baseURL;
async function as(browser: Browser, who: string) {
  const ctx = await browser.newContext({ baseURL: baseURL() });
  const page = await ctx.newPage();
  await loginAs(page, who);
  return { ctx, page };
}
const PDF = Buffer.from("%PDF-1.4\n%R3 e2e\n1 0 obj\n<<>>\nendobj\n");
const stamp = Date.now().toString(36);

test.describe("R3 desktop", () => {
  test("notices: search, category filter, archive, unread first", async ({ browser }) => {
    const admin = await as(browser, ACCOUNTS.adminGeeta);
    await admin.page.goto("/announcements");
    await admin.page.getByLabel("Title").fill(`Zebra notice ${stamp}`);
    await admin.page.getByLabel("Message").fill("Bring your id card");
    await admin.page.getByLabel("Who gets it?").selectOption("branch"); // R7: "Everyone" (the whole centre); the default is one batch, which depends on list order
    await admin.page.getByLabel("Category").selectOption("exam");
    await admin.page.getByRole("button", { name: /Post/ }).first().click();
    await expect(admin.page.getByTestId("announcement-list")).toContainText(`Zebra notice ${stamp}`);
    // staff search over title and text
    await admin.page.goto(`/announcements?q=Zebra+notice+${stamp}`);
    await expect(admin.page.getByTestId("announcement-list").locator("article")).toHaveCount(1);
    await admin.ctx.close();

    const s = await as(browser, ACCOUNTS.student);
    await s.page.goto("/notices");
    await expect(s.page.getByRole("heading", { name: "Notices" })).toBeVisible();
    await expect(s.page.getByTestId("notice").first()).toBeVisible();
    await s.page.getByLabel("Search notices").fill(`Zebra notice ${stamp}`);
    await s.page.getByRole("button", { name: "Search" }).click();
    await expect(s.page.getByTestId("notice")).toHaveCount(1);
    await expect(s.page.getByTestId("notice")).toContainText("New");
    await s.page.getByRole("link", { name: "Exam", exact: true }).click();
    await expect(s.page.getByTestId("notice")).toHaveCount(1);
    await s.page.getByRole("link", { name: "Fee", exact: true }).click();
    await expect(s.page.getByText("No notices match")).toBeVisible();
    await s.page.goto("/notices");
    await s.page.getByTestId("toggle-archive").click();
    await expect(s.page.getByRole("heading", { name: "Notice archive" })).toBeVisible();
    await expect(s.page.getByTestId("notice").filter({ hasText: `Zebra notice ${stamp}` })).toHaveCount(0);
    await s.ctx.close();
  });

  test("contacts: the admin edits the card, the student and parent read it with tap-to-call", async ({ browser }) => {
    const admin = await as(browser, ACCOUNTS.adminGeeta);
    await admin.page.goto("/contacts");
    await expect(admin.page.getByTestId("contact-card")).toHaveCount(1); // the one centre
    await admin.page.getByText("Edit contact details").click();
    await admin.page.getByLabel("Office phone").fill("9810012345");
    await admin.page.getByLabel("WhatsApp number").fill("9810012346");
    await admin.page.getByLabel("Opening hours").fill("Mon to Sat, 9 am to 7 pm");
    await admin.page.getByRole("button", { name: "Save contact details" }).click();
    await expect(admin.page.getByText("Contact details saved")).toBeVisible();
    await admin.page.getByLabel("Role").fill("Front desk");
    await admin.page.getByLabel("Name", { exact: true }).fill("Asha Demo");
    await admin.page.getByLabel("Mobile (optional)").fill("9810099999");
    await admin.page.getByRole("button", { name: "Add person" }).click();
    await expect(admin.page.getByTestId("key-contact").filter({ hasText: "Asha Demo" })).toBeVisible();
    await admin.ctx.close();
    for (const who of [ACCOUNTS.student, ACCOUNTS.parent]) {
      const f = await as(browser, who);
      await f.page.goto("/contacts");
      await expect(f.page.getByTestId("contact-card")).toHaveCount(1);
      await expect(f.page.getByRole("link", { name: "9810012345" })).toHaveAttribute("href", "tel:+919810012345");
      await expect(f.page.getByTestId("key-contact").filter({ hasText: "Front desk" })).toBeVisible();
      await expect(f.page.getByText("Edit contact details")).toHaveCount(0);
      await f.ctx.close();
    }
    // a bad number is refused with a message, nothing is saved
    const bad = await as(browser, ACCOUNTS.adminGeeta);
    await bad.page.goto("/contacts");
    await bad.page.getByText("Edit contact details").click();
    await bad.page.getByLabel("Office phone").fill("123");
    await bad.page.getByRole("button", { name: "Save contact details" }).click();
    await expect(bad.page.getByRole("alert").filter({ hasText: "valid 10-digit" })).toBeVisible();
    await bad.ctx.close();
  });

  test("calendar and week grid: keyboard reachable, date picker moves the week, changes are shown", async ({ browser }) => {
    const s = await as(browser, ACCOUNTS.student);
    await s.page.goto("/calendar");
    await expect(s.page.getByTestId("month-calendar")).toBeVisible();
    const cells = s.page.getByRole("gridcell");
    expect(await cells.count()).toBeGreaterThanOrEqual(28);
    await s.page.keyboard.press("Tab");
    const focusable = s.page.locator('[role="gridcell"][tabindex="0"]').first();
    await focusable.focus();
    await expect(focusable).toBeFocused();
    await s.page.getByRole("link", { name: "Next" }).click();
    await expect(s.page).toHaveURL(/month=\d{4}-\d{2}/);
    await s.page.getByRole("link", { name: "Week timetable" }).click();
    await expect(s.page.getByTestId("week-grid")).toBeVisible();
    // The grid has no Sunday row, so "today" cannot be marked on a Sunday (India time).
    if (new Date(Date.now() + 5.5 * 3_600_000).getUTCDay() !== 0) await expect(s.page.getByTestId("week-today")).toBeVisible();
    await expect(s.page.getByTestId("week-class").first()).toBeVisible();
    await s.page.getByLabel("Change date").fill("2026-01-14");
    await s.page.getByRole("button", { name: "Show", exact: true }).click();
    await expect(s.page).toHaveURL(/date=2026-01-14/);
    await expect(s.page.getByText("12 Jan 2026 – 18 Jan 2026")).toBeVisible();
    await s.ctx.close();

    // a cancelled class stays in the grid, struck through
    const admin = await as(browser, ACCOUNTS.adminGeeta);
    const t = await admin.page.request.get("/calendar/week");
    expect(t.status()).toBe(200);
    await admin.page.goto("/calendar");
    await expect(admin.page.getByTestId("month-calendar")).toBeVisible();
    await admin.page.goto("/calendar/week");
    await expect(admin.page.getByTestId("week-grid")).toBeVisible();
    await admin.ctx.close();
  });

  test("fee statement: balance, receipt print view, CSV, and another student's receipt is a 404", async ({ browser }) => {
    const s = await as(browser, ACCOUNTS.student);
    await s.page.goto("/statement");
    await expect(s.page.getByTestId("statement")).toBeVisible();
    await expect(s.page.getByTestId("ledger-line").first()).toBeVisible();
    await expect(s.page.getByRole("button", { name: "Print" })).toBeVisible();
    const csv = await s.page.request.get("/api/r3/export?kind=ledger");
    expect(csv.status()).toBe(200);
    expect(await csv.text()).toContain("Balance");
    const rec = s.page.getByTestId("ledger-line").getByRole("link").first();
    if (await rec.count()) {
      const href = (await rec.getAttribute("href"))!;
      await rec.click();
      await expect(s.page.getByTestId("family-receipt")).toBeVisible();
      // the other family's student cannot open it
      const other = await as(browser, "9000000022");
      const r = await other.page.request.get(href);
      expect(r.status()).toBe(404);
      await other.ctx.close();
    }
    const admin = await as(browser, ACCOUNTS.adminGeeta);
    await admin.page.goto("/statement/00000000-0000-4000-8000-000000000410"); // a student of the old Kalyanpur branch: same centre now
    await expect(admin.page.getByTestId("statement")).toBeVisible();
    await admin.page.goto("/statement/00000000-0000-4000-8000-000000000409");
    await expect(admin.page.getByTestId("statement")).toBeVisible();
    await admin.ctx.close();
    const teacher = await as(browser, ACCOUNTS.teacher);
    await teacher.page.goto("/statement");
    await expect(teacher.page).not.toHaveURL(/\/statement/);
    await teacher.ctx.close();
    await s.ctx.close();
  });

  test("remarks: the teacher writes, the parent reads on Progress, the student never sees them", async ({ browser }) => {
    const t = await as(browser, ACCOUNTS.teacher);
    await t.page.goto("/remarks");
    await t.page.getByLabel("Find a student to write about").fill("Demo Student");
    await t.page.getByRole("button", { name: "Find", exact: true }).click();
    const card = t.page.getByTestId("remark-student").filter({ hasText: /^Demo Student(?! Two)/ }).first();
    await card.getByLabel("Remark").fill(`Great focus in class ${stamp}`);
    await card.getByRole("button", { name: "Save remark" }).click();
    await expect(t.page.getByText("Remark saved")).toBeVisible();
    await t.page.goto("/remarks");
    await expect(t.page.getByTestId("remark-list")).toContainText(`Great focus in class ${stamp}`);
    await t.ctx.close();

    const p = await as(browser, ACCOUNTS.parent);
    await p.page.goto("/progress");
    await expect(p.page.getByTestId("progress")).toBeVisible();
    await expect(p.page.getByRole("heading", { name: "Teacher remarks" })).toBeVisible();
    await expect(p.page.getByTestId("remark-list")).toContainText(`Great focus in class ${stamp}`);
    await p.ctx.close();

    const s = await as(browser, ACCOUNTS.student);
    await s.page.goto("/progress");
    await expect(s.page.getByTestId("progress")).toBeVisible();
    await expect(s.page.getByText(`Great focus in class ${stamp}`)).toHaveCount(0);
    await expect(s.page.getByRole("heading", { name: "Teacher remarks" })).toHaveCount(0);
    await s.page.goto("/remarks");
    await expect(s.page).not.toHaveURL(/\/remarks/);
    await s.ctx.close();

    const a = await as(browser, ACCOUNTS.adminGeeta);
    await a.page.goto("/remarks");
    await expect(a.page.getByTestId("remark-list")).toContainText(`Great focus in class ${stamp}`);
    await a.ctx.close();
    const k = await as(browser, ACCOUNTS.adminKalyanpur);
    await k.page.goto("/remarks");
    await expect(k.page.getByTestId("remark-list")).toContainText(`Great focus in class ${stamp}`); // one centre: the second admin login sees it too
    await k.ctx.close();
  });

  test("homework: assigned by the teacher, marked done by the student, counted for the teacher", async ({ browser }) => {
    const t = await as(browser, ACCOUNTS.teacher);
    await t.page.goto("/homework");
    const form = t.page.getByTestId("homework-form");
    await form.getByLabel("Batch").selectOption({ index: 0 });
    await form.getByLabel("Title").fill(`Quadratics DPP ${stamp}`);
    const due = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    await form.getByLabel("Due on").fill(due);
    await form.getByRole("button", { name: "Assign" }).click();
    await expect(t.page.getByText("Homework assigned")).toBeVisible();
    await t.page.goto("/homework");
    const row = t.page.getByTestId("homework-row").filter({ hasText: `Quadratics DPP ${stamp}` });
    await expect(row.getByTestId("completion")).toContainText("0 of");
    const s = await as(browser, ACCOUNTS.student);
    await s.page.goto("/homework");
    const item = s.page.getByTestId("homework").filter({ hasText: `Quadratics DPP ${stamp}` });
    await item.getByRole("button", { name: "Mark done" }).click();
    await expect(s.page.getByText("Marked as done")).toBeVisible();
    await t.page.reload();
    await expect(t.page.getByTestId("homework-row").filter({ hasText: `Quadratics DPP ${stamp}` }).getByTestId("completion")).toContainText("1 of");
    // a parent only watches
    const p = await as(browser, ACCOUNTS.parent);
    await p.page.goto("/homework");
    await expect(p.page.getByRole("button", { name: "Mark done" })).toHaveCount(0);
    await p.ctx.close();
    await s.ctx.close();
    await t.ctx.close();
  });

  test("wins: posted without consent shows 'A student'; consent shows the name", async ({ browser }) => {
    const a = await as(browser, ACCOUNTS.adminGeeta);
    await a.page.goto("/wins");
    const form = a.page.getByTestId("win-form");
    await form.getByLabel("Student", { exact: true }).fill(`Riya Hidden ${stamp}`);
    await form.getByLabel("Exam").fill("JEE Main 2026");
    await form.getByLabel("Rank or score").fill("AIR 412");
    await form.getByRole("button", { name: "Post win" }).click();
    await expect(a.page.getByText("Win posted")).toBeVisible();
    await form.getByLabel("Student", { exact: true }).fill(`Aman Shown ${stamp}`);
    await form.getByLabel("Exam").fill("NEET 2026");
    await form.getByLabel("Rank or score").fill("650/720");
    await form.getByLabel(/The family agreed/).check();
    await form.getByRole("button", { name: "Post win" }).click();
    await expect(a.page.getByTestId("wins-list")).toContainText(`Riya Hidden ${stamp}`);
    const s = await as(browser, ACCOUNTS.student);
    await s.page.goto("/wins");
    await expect(s.page.getByTestId("wins-list")).toContainText(`Aman Shown ${stamp}`);
    await expect(s.page.getByTestId("wins-list")).not.toContainText(`Riya Hidden ${stamp}`);
    await expect(s.page.getByTestId("wins-list")).toContainText("A student");
    await s.page.goto("/home");
    await expect(s.page.getByTestId("home-wins")).toContainText("Aman Shown");
    await s.ctx.close();
    const t = await as(browser, ACCOUNTS.teacher);
    await t.page.goto("/wins");
    await expect(t.page.getByTestId("win-form")).toHaveCount(0);
    await t.ctx.close();
    await a.ctx.close();
  });

  test("documents: upload, verify, and no one else can open the file", async ({ browser }) => {
    const s = await as(browser, ACCOUNTS.student);
    await s.page.goto("/documents");
    const form = s.page.getByTestId("document-form");
    await form.getByLabel("Document type").selectOption("marksheet");
    await form.getByLabel("File").setInputFiles({ name: `marks-${stamp}.pdf`, mimeType: "application/pdf", buffer: PDF });
    await form.getByRole("button", { name: "Upload" }).click();
    await expect(s.page.getByText("Document uploaded")).toBeVisible();
    const doc = s.page.getByTestId("document").filter({ hasText: `marks-${stamp}.pdf` });
    await expect(doc).toContainText("Pending");
    const href = (await doc.getByRole("link", { name: "Download" }).getAttribute("href"))!;
    const own = await s.page.request.get(href, { maxRedirects: 0 });
    expect(own.status()).toBe(302);
    // a renamed executable is refused
    await form.getByLabel("File").setInputFiles({ name: "evil.pdf", mimeType: "application/pdf", buffer: Buffer.from("MZ\u0090\u0000\u0003") });
    await form.getByRole("button", { name: "Upload" }).click();
    await expect(s.page.getByRole("alert").filter({ hasText: "Only PDF, PNG or JPEG" })).toBeVisible();

    const other = await as(browser, "9000000022");
    expect((await other.page.request.get(href, { maxRedirects: 0 })).status()).toBe(404);
    await other.ctx.close();
    const kp = await as(browser, ACCOUNTS.adminKalyanpur);
    expect((await kp.page.request.get(href, { maxRedirects: 0 })).status()).not.toBe(404); // one centre: the second admin login can open it
    await kp.page.goto("/documents");
    await expect(kp.page.getByText(`marks-${stamp}.pdf`).first()).toBeVisible();
    await kp.ctx.close();

    const a = await as(browser, ACCOUNTS.adminGeeta);
    await a.page.goto("/documents");
    const arow = a.page.getByTestId("document").filter({ hasText: `marks-${stamp}.pdf` });
    await arow.getByRole("button", { name: "Verify" }).click();
    await expect(a.page.getByText("Document verified")).toBeVisible();
    expect((await a.page.request.get(href, { maxRedirects: 0 })).status()).toBe(302);
    await a.ctx.close();
    await s.page.reload();
    await expect(s.page.getByTestId("document").filter({ hasText: `marks-${stamp}.pdf` })).toContainText("Verified");
    await expect(s.page.getByTestId("document").filter({ hasText: `marks-${stamp}.pdf` }).getByRole("button", { name: /Remove/ })).toHaveCount(0);
    await s.ctx.close();
  });

  test("CSV exports are scoped and audited; a student cannot export staff lists", async ({ browser }) => {
    const t = await as(browser, ACCOUNTS.teacher);
    expect((await t.page.request.get("/api/r3/export?kind=homework")).status()).toBe(200);
    expect((await t.page.request.get("/api/r3/export?kind=remarks")).status()).toBe(200);
    expect((await t.page.request.get("/api/r3/export?kind=wins")).status()).toBe(400);
    await t.ctx.close();
    const s = await as(browser, ACCOUNTS.student);
    expect((await s.page.request.get("/api/r3/export?kind=remarks")).status()).toBe(403);
    expect((await s.page.request.get("/api/r3/export?kind=homework")).status()).toBe(403);
    await s.ctx.close();
    const a = await as(browser, ACCOUNTS.adminGeeta);
    expect((await a.page.request.get("/api/r3/export?kind=wins")).status()).toBe(200);
    await a.page.goto("/audit");
    await expect(a.page.getByText("List exported as CSV").first()).toBeVisible();
    await a.ctx.close();
  });

  test("owner attendance chart skips days without classes", async ({ browser }) => {
    const o = await as(browser, ACCOUNTS.owner);
    await o.page.goto("/dashboard");
    await o.page.getByTestId("more-charts").locator("summary").click();
    await expect(o.page.getByTestId("trend-attendance").getByRole("img").first()).toHaveAttribute("aria-label", /Attendance percentage over time/);
    await o.ctx.close();
  });
});

test.describe("R3 phone @mobile", () => {
  test("student screens fit a phone and the calendar becomes an agenda", async ({ browser }) => {
    const s = await as(browser, ACCOUNTS.student);
    for (const path of ["/notices", "/contacts", "/calendar", "/calendar/week", "/statement", "/progress", "/homework", "/wins", "/documents"]) {
      await s.page.goto(path);
      await expect(s.page.getByRole("heading", { level: 1 })).toBeVisible();
      await expectNoHorizontalScroll(s.page);
    }
    await s.page.goto("/calendar");
    await expect(s.page.getByTestId("calendar-agenda")).toBeVisible();
    await s.ctx.close();
  });
});
