import { test, expect, type Browser, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { ACCOUNTS, DEMO_PASSWORD, expectNoHorizontalScroll, login, loginAs } from "./helpers";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const MATHS10 = id(301);
const ITEM = { video: id(1601), notes: id(1602) };
const T = { algebra: id(1701), geometry: id(1702) };

// Demo mode keeps data in memory per serverless instance, so write-then-read flows only run on a single server.
const deployed = (process.env.E2E_BASE_URL ?? "").includes("vercel.app");

async function inNewContext(browser: Browser, who: string, password = DEMO_PASSWORD) {
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const page = await ctx.newPage();
  await login(page, who, password);
  await expect(page).not.toHaveURL(/\/login/);
  return { ctx, page };
}

const ist = (d: Date) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d).replace(" ", "T");

// ---------------------------------------------------------------------------------------------
// Full flow (BUILD-PLAN phase 10): admission approved -> student login issued -> teacher adds
// content and builds a test -> student watches and sits it -> admin sees results and fee dues.
// ---------------------------------------------------------------------------------------------
test("full flow: admission, student login, content, test, results and fee dues", async ({ browser }) => {
  test.skip(deployed, "stateful flow: needs a single server instance");
  test.setTimeout(240_000);
  const NAME = "E2E Flow Student";
  const PHONE = "9000007101";
  const PASSWORD = "Flow-pass-2026";

  // 1. A parent asks for admission on the public form (no sign-in).
  const anon = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const ap = await anon.newPage();
  await ap.goto("/register");
  await ap.getByLabel("Branch").selectOption({ label: "Geeta Nagar" });
  await ap.getByLabel("Student name").fill(NAME);
  await ap.getByLabel("Student mobile").fill(PHONE);
  await ap.getByLabel("Batch (optional)").selectOption(MATHS10);
  await ap.getByRole("button", { name: "Request admission" }).click();
  await expect(ap.getByText("Request received")).toBeVisible();
  await anon.close();

  // 2. The branch admin approves it, opens the new student and issues the student's login.
  const admin = await inNewContext(browser, ACCOUNTS.adminGeeta);
  const a = admin.page;
  await a.goto("/admissions");
  const card = a.locator("li", { hasText: NAME });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: /Approve/ }).click();
  await expect(a.locator("li", { hasText: NAME })).toHaveCount(0);
  await a.getByText(NAME).locator("..").getByRole("link", { name: "Open student and issue login" }).first().click();
  await expect(a.getByRole("heading", { name: NAME })).toBeVisible();
  const loginCard = a.getByTestId("student-login-card");
  await expect(loginCard).toContainText(PHONE);
  await loginCard.getByLabel("First password").fill("short");
  await loginCard.getByRole("button", { name: "Create student login" }).click();
  await expect(loginCard.locator("p[role=alert]")).toContainText("at least 8");
  await expect(loginCard.getByLabel("First password")).toHaveValue("short"); // typed value kept after the error
  await loginCard.getByLabel("First password").fill(PASSWORD);
  await loginCard.getByRole("button", { name: "Create student login" }).click();
  await expect(a.getByTestId("toast").filter({ hasText: "Login created" })).toBeVisible(); // R1: success is a toast
  await a.reload();
  await expect(a.getByTestId("student-login-card").getByRole("button", { name: "Reset password" })).toBeVisible();

  // 2b. The enrolment has no fee yet: the admin assigns a fee plan from the ledger.
  await a.getByRole("link", { name: "Ledger" }).click();
  await a.waitForLoadState("networkidle");
  await a.getByLabel("Fee plan").selectOption({ index: 1 });
  await a.getByRole("button", { name: "Save fee" }).click();
  await expect(a.getByText("Fee saved.")).toBeVisible();

  // 3. The Maths teacher adds a chapter and a published video, then builds a test from the bank.
  const teacher = await inNewContext(browser, ACCOUNTS.teacher);
  const t = teacher.page;
  await t.goto(`/content/${MATHS10}`);
  await t.getByPlaceholder(/New chapter/).fill("E2E flow chapter");
  await t.getByRole("button", { name: "Add chapter" }).click();
  await expect(t.getByRole("heading", { name: "E2E flow chapter" })).toBeVisible();
  const form = t.locator("form", { has: t.getByRole("button", { name: "Add item" }) });
  await form.locator("select[name=chapterId]").selectOption({ label: "E2E flow chapter" });
  await form.locator("select[name=type]").selectOption("video");
  await form.locator("input[name=title]").fill("E2E flow video");
  await form.locator("input[name=source]").fill("https://youtu.be/dQw4w9WgXcQ");
  await form.locator("select[name=publish]").selectOption("now");
  await form.getByRole("button", { name: "Add item" }).click();
  await expect(t.getByText("Published.")).toBeVisible();

  await t.goto("/tests/new");
  await t.getByLabel("Test title").fill("E2E flow test");
  const now = Date.now();
  await t.locator("input[name=startsAt]").fill(ist(new Date(now - 5 * 60_000)));
  await t.locator("input[name=endsAt]").fill(ist(new Date(now + 60 * 60_000)));
  await t.locator("input[name=durationMin]").fill("10");
  await t.getByRole("button", { name: "Select shown" }).click();
  await t.getByRole("button", { name: "Create test (as a draft)" }).click();
  await expect(t.getByText("Draft (students cannot see it)")).toBeVisible();
  const testId = t.url().split("/").pop()!;
  await t.getByTestId("publish-test").click();
  await expect(t.getByText("Open now")).toBeVisible();

  // 4. The new student signs in with the login the admin issued, watches the video and sits the test.
  const stu = await inNewContext(browser, PHONE, PASSWORD);
  const s = stu.page;
  await s.goto(`/learn/${MATHS10}`);
  await s.getByRole("link", { name: /E2E flow video/ }).click();
  await expect(s.getByTestId("player-box")).toBeVisible();
  await expect(s.getByTestId("watermark").first()).toContainText(NAME);
  await s.goto("/learn/tests");
  await s.getByTestId("test-card").filter({ hasText: "E2E flow test" }).click();
  await s.getByTestId("start-test").click();
  await expect(s.getByTestId("runner")).toBeVisible();
  await s.locator("label:has(input[type=radio]), label:has(input[type=checkbox])").first().click();
  await expect(s.getByTestId("save-state")).toHaveText("Saved");
  await s.getByTestId("submit").click();
  await s.getByTestId("submit").click();
  await expect(s.getByTestId("waiting-results")).toBeVisible();

  // 5. The admin sees the student's result and the fee due.
  await t.goto(`/tests/${testId}/results`);
  await expect(t.getByTestId("rank-row").filter({ hasText: NAME })).toBeVisible();
  await a.goto("/fees/dues");
  await expect(a.getByText(NAME)).toBeVisible();
  await expect(a.getByTestId("dues-total")).toContainText("₹");

  // 6. A reset password locks the old one out.
  await a.goto("/students?q=E2E%20Flow");
  await a.getByRole("link", { name: new RegExp(NAME) }).click();
  const lc = a.getByTestId("student-login-card");
  await lc.getByLabel("New password").fill("Second-pass-2026");
  await lc.getByRole("button", { name: "Reset password" }).click();
  await expect(a.getByTestId("toast").filter({ hasText: "Password updated" })).toBeVisible(); // R1: success is a toast
  const again = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const ag = await again.newPage();
  await login(ag, PHONE, PASSWORD);
  await expect(ag.locator("p[role=alert]")).toContainText("Incorrect");
  await again.close();

  for (const c of [admin.ctx, teacher.ctx, stu.ctx]) await c.close();
});

// ---------------------------------------------------------------------------------------------
// Gaps closed in phase 10
// ---------------------------------------------------------------------------------------------
test("a teacher edits a bank question and a draft test; a published test cannot be edited", async ({ page }) => {
  test.skip(deployed, "stateful flow: needs a single server instance");
  await loginAs(page, ACCOUNTS.teacher);
  await page.goto("/tests/bank");
  await page.locator("textarea[name=body]").fill("E2E original question text");
  await page.getByLabel("Options (one per line, 2 to 6)").fill("one\ntwo\nthree");
  await page.getByLabel("Correct option letter(s)").fill("B");
  await page.getByRole("button", { name: "Add to bank" }).click();
  await expect(page.getByText("Question added to the bank.")).toBeVisible();
  await page.goto("/tests/bank?q=E2E%20original");
  const q = page.getByTestId("bank-question").filter({ hasText: "E2E original question text" });
  await q.getByRole("link", { name: "Edit question" }).click();
  await expect(page.getByRole("heading", { name: "Edit question" }).first()).toBeVisible();
  await page.locator("textarea[name=body]").fill("E2E edited question text");
  await page.getByLabel("Correct option letter(s)").fill("C");
  await page.getByRole("button", { name: "Save question" }).click();
  await expect(page.getByText("Question saved.")).toBeVisible();
  await page.goto("/tests/bank?q=E2E%20edited");
  await expect(page.getByTestId("bank-question").filter({ hasText: "E2E edited question text" })).toContainText("C. three (right)");
  await expect(page.getByText("E2E original question text")).toHaveCount(0);

  await page.goto("/tests/new");
  await page.getByLabel("Test title").fill("E2E draft to edit");
  await page.getByRole("button", { name: "Select shown" }).click();
  await page.getByRole("button", { name: "Create test (as a draft)" }).click();
  await expect(page.getByText("Draft (students cannot see it)")).toBeVisible();
  const url = page.url();
  await page.getByRole("link", { name: "Edit draft" }).click();
  await page.getByLabel("Test title").fill("E2E draft after edit");
  await page.locator("input[name=durationMin]").fill("20");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page).toHaveURL(url);
  await expect(page.getByRole("heading", { name: "E2E draft after edit" })).toBeVisible();
  await expect(page.getByText(/20 minutes/)).toBeVisible();
  await page.getByTestId("publish-test").click();
  await expect(page.getByText("Open now").or(page.getByText("Published, opens later"))).toBeVisible();
  await expect(page.getByRole("link", { name: "Edit draft" })).toHaveCount(0);
  await page.goto(`${url}/edit`);
  await expect(page.getByText("This test can no longer be edited")).toBeVisible();
});

test("only the owner can reopen a closed cash day, and it is audited", async ({ browser }) => {
  test.skip(deployed, "stateful flow: needs a single server instance");
  const admin = await inNewContext(browser, ACCOUNTS.adminKalyanpur);
  await admin.page.goto("/fees/close");
  await admin.page.getByLabel("Cash counted in the drawer (Rs)").fill("0");
  await admin.page.getByRole("button", { name: "Close the day" }).click();
  await expect(admin.page.getByRole("heading", { name: "Day closed" })).toBeVisible();
  await admin.page.reload();
  await expect(admin.page.getByRole("heading", { name: "Day closed" })).toBeVisible();
  await expect(admin.page.getByRole("button", { name: "Reopen day" })).toHaveCount(0); // not offered to a branch admin

  const owner = await inNewContext(browser, ACCOUNTS.owner);
  const o = owner.page;
  await o.goto("/fees/close");
  await o.locator("main select[name=branch]").selectOption({ label: "Kalyanpur" });
  await o.getByRole("button", { name: "Show" }).click();
  await expect(o.getByRole("heading", { name: "Day closed" })).toBeVisible();
  await o.getByLabel("Reopen this day (owner only)").selectOption("closed_by_mistake");
  await o.getByRole("button", { name: "Reopen day" }).click();
  await expect(o.getByRole("heading", { name: "Close this day" })).toBeVisible(); // the day is open again
  await o.goto("/audit");
  await expect(o.getByText("Cash day reopened").first()).toBeVisible();
  await admin.ctx.close();
  await owner.ctx.close();
});

test("phase 1 forms keep what was typed after a server error", async ({ page }) => {
  // Sign-in: the identifier survives a wrong password.
  await page.goto("/login");
  await page.getByLabel("Mobile number or email").fill("9000000011");
  await page.getByLabel("Password").fill("definitely-wrong");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator("p[role=alert]")).toContainText("Incorrect");
  await expect(page.getByLabel("Mobile number or email")).toHaveValue("9000000011");

  // Staff form: a phone number that is already registered is refused and nothing typed is lost.
  await loginAs(page, ACCOUNTS.adminGeeta);
  await page.goto("/staff/new");
  await page.getByLabel("Full name").fill("E2E Kept Teacher");
  await page.getByLabel("Mobile number").fill("9000000011"); // the demo maths teacher
  await page.getByLabel("Temporary password").fill("Kept-pass-123");
  await page.getByRole("checkbox").first().check();
  await page.getByRole("button", { name: "Add staff member" }).click();
  await expect(page.locator("p[role=alert]")).toContainText("already registered");
  await expect(page.getByLabel("Full name")).toHaveValue("E2E Kept Teacher");
  await expect(page.getByLabel("Mobile number")).toHaveValue("9000000011");
  await expect(page.getByRole("checkbox").first()).toBeChecked();
});

test("branch form keeps typed values after an error", async ({ page }) => {
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/branches/new");
  await page.getByLabel("Branch name").fill("E2E Kept Branch");
  await page.getByLabel("Code").fill("x"); // too short
  await page.getByLabel("Address").fill("12 Some Road");
  await page.getByRole("button", { name: "Create branch" }).click();
  await expect(page.getByText("Please fix the highlighted fields.")).toBeVisible();
  await expect(page.getByLabel("Branch name")).toHaveValue("E2E Kept Branch");
  await expect(page.getByLabel("Address")).toHaveValue("12 Some Road");
});

// ---------------------------------------------------------------------------------------------
// Backup, keep-alive and rate limits
// ---------------------------------------------------------------------------------------------
test("the owner downloads a backup zip; nobody else can", async ({ browser }) => {
  const owner = await inNewContext(browser, ACCOUNTS.owner);
  await owner.page.goto("/backup");
  await expect(owner.page.getByRole("heading", { name: "Backup" })).toBeVisible();
  const [download] = await Promise.all([owner.page.waitForEvent("download"), owner.page.getByTestId("download-backup").click()]);
  expect(download.suggestedFilename()).toMatch(/^gaurav-classes-backup-\d{4}-\d{2}-\d{2}\.zip$/);
  const path = await download.path();
  const fs = await import("node:fs");
  const buf = fs.readFileSync(path);
  expect(buf.subarray(0, 2).toString()).toBe("PK");
  const text = buf.toString("latin1");
  expect(text).toContain("data/users.json");
  expect(text).toContain("manifest.json");
  expect(text).not.toMatch(/\$2[aby]\$/); // no password hash in the file
  await owner.ctx.close();

  for (const who of [ACCOUNTS.adminGeeta, ACCOUNTS.teacher, ACCOUNTS.student]) {
    const r = await inNewContext(browser, who);
    const res = await r.page.request.post("/api/backup", { headers: { origin: test.info().project.use.baseURL ?? "" } });
    expect(res.status(), `${who} must not get a backup`).toBe(403);
    await r.page.goto("/backup");
    await expect(r.page).not.toHaveURL(/\/backup/);
    await r.ctx.close();
  }
  const anon = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  expect((await anon.request.post("/api/backup")).status()).toBe(403);
  await anon.close();
});

test("the keep-alive route reads the database", async ({ request }) => {
  const res = await request.get("/api/cron/keepalive");
  if (deployed) {
    // A real deployment sets CRON_SECRET, so an unauthenticated caller must be refused (that is the correct answer there).
    expect([200, 401]).toContain(res.status());
    if (res.status() === 401) return;
  }
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body.ok).toBe(true);
  expect(body.branches).toBeGreaterThanOrEqual(3);
});

test("repeated wrong passwords hit the sign-in limit", async ({ browser }) => {
  test.skip(deployed, "uses this machine's rate-limit window");
  // Its own client address, so the failures counted here do not lock other tests out of the shared local IP.
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, extraHTTPHeaders: { "x-forwarded-for": "203.0.113.77" } });
  const page = await ctx.newPage();
  let limited = false;
  for (let i = 0; i < 12 && !limited; i++) {
    await login(page, "rate.limit.probe@example.com", `wrong-password-${i}`);
    limited = (await page.locator("p[role=alert]").innerText()).includes("Too many failed sign-in attempts");
  }
  expect(limited).toBe(true);
  await ctx.close();
});

// ---------------------------------------------------------------------------------------------
// Accessibility: axe on the main staff, student and parent screens. Serious and critical must be zero.
// ---------------------------------------------------------------------------------------------
async function axeCheck(page: Page, path: string) {
  await page.goto(path);
  await page.locator("main, body").first().waitFor();
  await page.waitForLoadState("networkidle").catch(() => {});
  const res = await new AxeBuilder({ page }).exclude("iframe").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const bad = res.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  return bad.map((v) => `${path}: [${v.impact}] ${v.id} (${v.nodes.length}x) ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
}

test.describe("accessibility (axe)", () => {
  test("public screens", async ({ page }) => {
    test.setTimeout(120_000);
    const found: string[] = [];
    for (const p of ["/login", "/register"]) found.push(...(await axeCheck(page, p)));
    expect(found, found.join("\n")).toEqual([]);
  });

  test("staff screens", async ({ page }) => {
    test.setTimeout(240_000);
    await loginAs(page, ACCOUNTS.owner);
    const found: string[] = [];
    for (const p of ["/dashboard", "/students", "/admissions", "/fees", "/fees/dues", "/fees/collect", "/fees/close", "/attendance", "/timetable", "/content", `/content/${MATHS10}`, "/tests", "/tests/bank", "/tests/new", `/tests/${T.algebra}`, `/tests/${T.algebra}/results`, "/reports", "/announcements", "/notes", "/ai", "/branches", "/staff", "/audit", "/backup", "/programmes", "/batches", `/students/${id(401)}`]) {
      found.push(...(await axeCheck(page, p)));
    }
    expect(found, found.join("\n")).toEqual([]);
  });

  test("student screens @mobile", async ({ page }) => {
    test.setTimeout(240_000);
    await loginAs(page, ACCOUNTS.student);
    const found: string[] = [];
    for (const p of ["/home", "/learn", `/learn/${MATHS10}`, `/learn/item/${ITEM.video}`, `/learn/item/${ITEM.notes}`, "/learn/tests", `/learn/tests/${T.algebra}`, `/learn/tests/${T.geometry}`, "/learn/fees", "/learn/attendance", "/learn/notes"]) {
      found.push(...(await axeCheck(page, p)));
    }
    expect(found, found.join("\n")).toEqual([]);
  });

  test("parent screens @mobile", async ({ page }) => {
    test.setTimeout(120_000);
    await loginAs(page, ACCOUNTS.parent);
    const found: string[] = [];
    for (const p of ["/home", "/parent/attendance", "/parent/fees", "/parent/results", `/parent/results/${T.algebra}`]) found.push(...(await axeCheck(page, p)));
    expect(found, found.join("\n")).toEqual([]);
  });

  test("teacher portal", async ({ page }) => {
    await loginAs(page, ACCOUNTS.teacher);
    const found = await axeCheck(page, "/portal");
    expect(found, found.join("\n")).toEqual([]);
  });
});

test("new screens have no horizontal scroll on a phone @mobile", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await loginAs(page, ACCOUNTS.adminGeeta);
  for (const p of ["/tests/bank", `/students/${id(401)}`, "/fees/close"]) {
    await page.goto(p);
    await page.locator("main").waitFor();
    await expectNoHorizontalScroll(page);
  }
});
