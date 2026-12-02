import { test, expect, type Browser } from "@playwright/test";
import { ACCOUNTS, expectNoHorizontalScroll, loginAs, setLang } from "./helpers";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const MATHS10 = id(301);
const T = { algebra: id(1701), geometry: id(1702), mensuration: id(1703), draft: id(1704), partnership: id(1705) };
const ITEM = { video: id(1601), notes: id(1602) };

// Demo mode keeps data in memory per serverless instance, so write-then-read flows only run on a single server.
const deployed = (process.env.E2E_BASE_URL ?? "").includes("vercel.app");

async function inNewContext(browser: Browser, who: string, lang: "en" | "hi" | "default" = "en") {
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const page = await ctx.newPage();
  await loginAs(page, who, lang === "default" ? "default" : lang);
  return { ctx, page };
}

const ist = (d: Date) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d).replace(" ", "T");

// ---------------------------------------------------------------------------------------------
// Phone width: no horizontal scroll on any student or parent screen, in Hindi (the default) and in English
// ---------------------------------------------------------------------------------------------
for (const lang of ["hi", "en"] as const) {
  test(`student screens have no horizontal scroll at 360 px (${lang}) @mobile`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 360, height: 740 });
    await loginAs(page, ACCOUNTS.student, lang);
    const screens: [string, string][] = [
      ["/home", "home-fees"],
      ["/learn", "main"],
      [`/learn/${MATHS10}`, "main"],
      [`/learn/item/${ITEM.notes}`, "main"],
      [`/learn/item/${ITEM.video}`, "player-box"],
      ["/learn/tests", "test-card"],
      [`/learn/tests/${T.algebra}`, "result-score"],
      [`/learn/tests/${T.geometry}`, "main"],
      [`/learn/tests/${T.mensuration}`, "main"],
      ["/learn/fees", "fee-summary"],
      ["/learn/attendance", "attendance-card"],
    ];
    for (const [path, ready] of screens) {
      await page.goto(path);
      await (ready === "main" ? page.locator("main") : page.getByTestId(ready).first()).waitFor();
      await expectNoHorizontalScroll(page);
    }
    // The revealed question review (long text) must not overflow either.
    await page.goto(`/learn/tests/${T.algebra}`);
    for (const d of await page.getByTestId("review-q").all()) await d.locator("summary").click();
    await expectNoHorizontalScroll(page);
  });

  test(`parent screens have no horizontal scroll at 360 px (${lang}) @mobile`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await loginAs(page, ACCOUNTS.parent, lang);
    for (const [path, ready] of [
      ["/home", "home-fees"],
      ["/parent/attendance", "attendance-card"],
      ["/parent/fees", "fee-summary"],
      ["/parent/results", "result-card"],
      [`/parent/results/${T.algebra}`, "result-score"],
    ] as const) {
      await page.goto(path);
      await page.getByTestId(ready).first().waitFor();
      await expectNoHorizontalScroll(page);
    }
  });
}

test("sign-in page has no horizontal scroll at 360 px in both languages @mobile", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  for (const lang of ["hi", "en"] as const) {
    await setLang(page, lang);
    await page.goto("/login");
    await expect(page.getByRole("button", { name: lang === "hi" ? "साइन इन करें" : "Sign in" })).toBeVisible();
    await expectNoHorizontalScroll(page);
  }
});

// ---------------------------------------------------------------------------------------------
// Language
// ---------------------------------------------------------------------------------------------
test("Hindi is the default for a student and parent, English for staff, and the toggle persists across reloads", async ({ page, context }) => {
  await loginAs(page, ACCOUNTS.parent, "default");
  await page.goto("/home");
  await expect(page.getByRole("heading", { name: /Demo Student की प्रगति/ })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "hi");
  await page.getByRole("button", { name: "EN" }).click();
  await expect(page.getByRole("heading", { name: "Demo Student's progress" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Demo Student's progress" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.goto("/parent/fees");
  await expect(page.getByRole("heading", { name: "Fees" })).toBeVisible();
  await page.getByRole("button", { name: "हिन्दी" }).click();
  await expect(page.getByRole("heading", { name: "फीस", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "फीस", exact: true })).toBeVisible();
  // It survives signing out and back in on this browser.
  await page.getByRole("button", { name: "साइन आउट" }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole("button", { name: "साइन इन करें" })).toBeVisible();
  await context.clearCookies();

  // Staff default to English; the admin menu switches to Hindi and stays there after a reload.
  await loginAs(page, ACCOUNTS.owner, "default");
  await page.goto("/dashboard");
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(nav.getByRole("link", { name: "Students" })).toBeVisible();
  await page.getByRole("button", { name: "हिन्दी" }).first().click();
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "विद्यार्थी" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "डैशबोर्ड" })).toBeVisible();
});

test("the student and parent home ship no JavaScript and still work: language and sign-out are plain forms", async ({ browser }) => {
  for (const [who, heading] of [
    [ACCOUNTS.student, /नमस्ते, Demo/],
    [ACCOUNTS.parent, /Demo Student की प्रगति/],
  ] as const) {
    const s = await inNewContext(browser, who, "hi");
    await s.page.goto("/home");
    await expect(s.page.getByRole("heading", { level: 1 })).toHaveText(heading);
    expect(await s.page.locator("script").count(), "scripts in the document").toBe(0);
    // Same session, JavaScript switched off: the page, the language toggle and sign-out still work.
    const plain = await browser.newContext({ baseURL: test.info().project.use.baseURL, javaScriptEnabled: false, storageState: await s.ctx.storageState() });
    const p = await plain.newPage();
    await p.goto("/home");
    await expect(p.getByRole("heading", { level: 1 })).toHaveText(heading);
    await p.getByRole("button", { name: "EN" }).click();
    await expect(p.getByRole("button", { name: "Sign out" })).toBeVisible();
    await p.reload();
    await expect(p.getByRole("button", { name: "Sign out" })).toBeVisible(); // the choice stuck
    await p.getByRole("button", { name: "Sign out" }).click();
    await expect(p).toHaveURL(/\/login/);
    await p.goto("/home");
    await expect(p).toHaveURL(/\/login/); // the session really ended
    await plain.close();
    await s.ctx.close();
  }
  // A staff account has no business here and is sent to its own home.
  const t = await inNewContext(browser, ACCOUNTS.teacher, "en");
  await t.page.goto("/home");
  await expect(t.page).toHaveURL(/\/portal/);
  await t.ctx.close();
});

// ---------------------------------------------------------------------------------------------
// Isolation as seen through the screens
// ---------------------------------------------------------------------------------------------
test("a parent sees only their own child, even with a tampered child cookie", async ({ page, context, baseURL }) => {
  await loginAs(page, ACCOUNTS.parent, "en");
  await page.goto("/parent/fees");
  await expect(page.getByTestId("fee-summary")).toBeVisible();
  await expect(page.getByText("Class 10 Morning")).toBeVisible();
  await expect(page.getByText("Class 12 Commerce A")).toHaveCount(0);
  await page.goto("/parent/attendance");
  await expect(page.getByText("Class 10 Morning").first()).toBeVisible();
  // Pretend to be looking at the other family's child.
  await context.addCookies([{ name: "gc_child", value: id(410), url: baseURL! }]);
  await page.goto("/parent/fees");
  await expect(page.getByText("Class 10 Morning")).toBeVisible();
  await expect(page.getByText("Class 12 Commerce A")).toHaveCount(0);
  // Another batch's result, and every staff or student area, are closed to them.
  expect((await page.goto(`/parent/results/${T.partnership}`))?.status()).toBe(404);
  for (const p of ["/learn", "/tests", "/fees", "/students", "/learn/tests"]) {
    await page.goto(p);
    await expect(page).toHaveURL(/\/home/);
  }
  await context.clearCookies();
  // The other parent sees the other child.
  await loginAs(page, ACCOUNTS.parent2, "en");
  await page.goto("/parent/fees");
  await expect(page.getByText("Class 12 Commerce A")).toBeVisible();
  await expect(page.getByText("Class 10 Morning")).toHaveCount(0);
});

test("a student sees only their own batch's tests, no drafts, and no answers before results are published", async ({ page }) => {
  await loginAs(page, ACCOUNTS.student, "en");
  await page.goto("/learn/tests");
  await expect(page.getByTestId("test-card").filter({ hasText: "Algebra Unit Test 1" })).toBeVisible();
  await expect(page.getByText("Partnership Accounts Test")).toHaveCount(0);
  await expect(page.getByText("Linear Equations (draft)")).toHaveCount(0);
  expect((await page.goto(`/learn/tests/${T.partnership}`))?.status()).toBe(404);
  expect((await page.goto(`/learn/tests/${T.draft}`))?.status()).toBe(404);
  // The seeded test with published results shows marks and rank; an open one shows only its rules.
  await page.goto(`/learn/tests/${T.algebra}`);
  await expect(page.getByTestId("result-score")).toContainText("15");
  await expect(page.getByTestId("result-rank")).toContainText("1 of 3");
  await page.goto(`/learn/tests/${T.geometry}`);
  await expect(page.getByText("Please read before you start")).toBeVisible();
  await expect(page.getByText("Right answer", { exact: true })).toHaveCount(0);
  // The other branch's student cannot open Geeta Nagar's tests.
  await page.context().clearCookies();
  await loginAs(page, "9000000022", "en");
  expect((await page.goto(`/learn/tests/${T.algebra}`))?.status()).toBe(404);
  expect((await page.goto(`/learn/tests/${T.geometry}`))?.status()).toBe(404);
});

// ---------------------------------------------------------------------------------------------
// PWA
// ---------------------------------------------------------------------------------------------
test("the app is installable and its offline shell never holds private pages", async ({ page, context }) => {
  test.setTimeout(120_000);
  await setLang(page, "en");
  await page.goto("/login");
  const res = await page.request.get("/manifest.webmanifest");
  expect(res.ok()).toBe(true);
  const m = await res.json();
  expect(m).toMatchObject({ name: "Gaurav Classes", display: "standalone", start_url: "/", scope: "/" });
  const sizes = m.icons.map((i: { sizes: string; purpose?: string }) => `${i.sizes}:${i.purpose ?? "any"}`);
  expect(sizes).toEqual(expect.arrayContaining(["192x192:any", "512x512:any", "512x512:maskable"]));
  for (const i of m.icons) expect((await page.request.get(i.src)).ok()).toBe(true);

  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload(); // now controlled by the worker
  expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  const cdp = await context.newCDPSession(page);
  const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
  expect(installabilityErrors, JSON.stringify(installabilityErrors)).toEqual([]);

  // Browse private pages while the worker is in control, then look inside every cache.
  await loginAs(page, ACCOUNTS.student, "en");
  for (const p of ["/home", "/learn/fees", `/learn/tests/${T.algebra}`, `/learn/item/${ITEM.notes}`]) await page.goto(p);
  const cached = await page.evaluate(async () => {
    const out: string[] = [];
    for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) out.push(new URL(r.url).pathname + new URL(r.url).search);
    return out.sort();
  });
  expect(cached).toEqual(["/icons/icon-192.png", "/icons/icon-512.png", "/offline.html"]);

  // Offline: a page request is answered with the friendly offline page.
  await context.setOffline(true);
  await page.goto("/learn/fees").catch(() => {});
  await expect(page.getByRole("heading", { name: /You are offline/ })).toBeVisible();
  await expect(page.getByText("Total fee")).toHaveCount(0);
  await context.setOffline(false);
});

// ---------------------------------------------------------------------------------------------
// Staff: question bank and CSV import
// ---------------------------------------------------------------------------------------------
test("teacher imports questions from a CSV file; a bad file imports nothing and lists the line numbers", async ({ page }) => {
  test.skip(deployed, "stateful flow: needs a single server instance");
  await loginAs(page, ACCOUNTS.teacher, "en");
  await page.goto("/tests/bank");
  await expect(page.getByTestId("bank-list")).toBeVisible();
  const before = await page.getByTestId("bank-question").count();
  const header = "type,chapter,difficulty,question,option_a,option_b,option_c,option_d,option_e,option_f,answer,tolerance,explanation";
  const bad = [header, "single,Imported,easy,First good question,1,2,3,4,,,B,,", "single,Imported,easy,Answer outside,1,2,,,,,D,,", "weird,Imported,easy,Bad type,1,2,,,,,A,,"].join("\n");
  await page.locator("input[name=file]").setInputFiles({ name: "bad.csv", mimeType: "text/csv", buffer: Buffer.from(bad) });
  await page.getByRole("button", { name: "Import" }).click();
  await expect(page.getByTestId("csv-issues")).toContainText("Line 3");
  await expect(page.getByTestId("csv-issues")).toContainText("Line 4");
  await expect(page.getByText("Nothing was imported")).toBeVisible();
  const good = [header, "single,Imported,easy,CSV question one,1,2,3,4,,,B,,Because two", 'multi,Imported,medium,"CSV question two, with a comma",a,b,c,,,,"A;C",,', "numeric,Imported,hard,CSV question three,,,,,,,7.5,0.1,"].join("\n");
  await page.locator("input[name=file]").setInputFiles({ name: "good.csv", mimeType: "text/csv", buffer: Buffer.from(good) });
  await page.getByRole("button", { name: "Import" }).click();
  await expect(page.getByText("3 questions imported.")).toBeVisible();
  await page.goto("/tests/bank");
  await expect(page.getByTestId("bank-question")).toHaveCount(before + 3);
  await expect(page.getByText("CSV question two, with a comma")).toBeVisible();
});

// ---------------------------------------------------------------------------------------------
// The whole test cycle with the real clock
// ---------------------------------------------------------------------------------------------
test("student writes the open test: answers autosave, submit needs a confirm, and the attempt can never be reopened", async ({ browser }) => {
  test.skip(deployed, "stateful flow: needs a single server instance");
  test.setTimeout(120_000);
  const s = await inNewContext(browser, ACCOUNTS.student, "en");
  const page = s.page;
  await page.setViewportSize({ width: 360, height: 740 }); // the attempt screen is checked at phone width
  await page.goto("/learn/tests");
  await page.getByTestId("test-card").filter({ hasText: "Geometry Quick Test" }).click();
  await page.getByTestId("start-test").click();
  await expect(page.getByTestId("runner")).toBeVisible();
  await expect(page.getByTestId("timer")).toContainText(/1?\d:\d\d/);
  await page.getByLabel("B. 180 degrees").check(); // Q1: sum of angles
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  await page.getByTestId("next").click();
  await page.getByTestId("numeric-input").fill("5"); // Q2: hypotenuse
  await expect(page.getByTestId("save-state")).toHaveText("Saved", { timeout: 10_000 });
  // A reload (as if the app was closed) keeps both answers.
  await page.reload();
  await expect(page.getByText("2 of 4 answered")).toBeVisible();
  await expectNoHorizontalScroll(page);
  // First tap only asks for confirmation.
  await page.getByTestId("submit").click();
  await expect(page.getByText("Press again to submit")).toBeVisible();
  await expect(page.getByTestId("runner")).toBeVisible();
  await page.getByTestId("submit").click();
  await expect(page.getByTestId("waiting-results")).toBeVisible();
  // No answers, no score yet. Reopening the page or the attempt gives the same closed state.
  await expect(page.getByText("Right answer", { exact: true })).toHaveCount(0);
  await expect(page.getByTestId("result-score")).toHaveCount(0);
  await page.goto("/learn/tests");
  await page.getByTestId("test-card").filter({ hasText: "Geometry Quick Test" }).click();
  await expect(page.getByTestId("waiting-results")).toBeVisible();
  await expect(page.getByTestId("runner")).toHaveCount(0);
  await expect(page.getByTestId("start-test")).toHaveCount(0);

  // The teacher sees the submission, but cannot publish results while the window is open.
  const t = await inNewContext(browser, ACCOUNTS.teacher, "en");
  await t.page.goto(`/tests/${T.geometry}/results`);
  await expect(t.page.getByTestId("rank-row").filter({ hasText: "Demo Student" })).toContainText(/8\s*\/\s*16/); // two right answers at +4, two skipped
  await t.page.goto(`/tests/${T.geometry}`);
  await expect(t.page.getByText("Results can be published after the window closes.")).toBeVisible();
  await expect(t.page.getByTestId("publish-results")).toHaveCount(0);
  await s.ctx.close();
  await t.ctx.close();
});

test("a teacher builds a one-minute test; the server closes it on time and results publish after the window", async ({ browser }) => {
  test.skip(deployed, "stateful flow: needs a single server instance");
  test.setTimeout(300_000);
  const t = await inNewContext(browser, ACCOUNTS.teacher, "en");
  const tp = t.page;
  await tp.goto("/tests/new");
  await tp.getByLabel("Test title").fill("E2E one-minute test");
  const now = Date.now();
  await tp.locator("input[name=startsAt]").fill(ist(new Date(now - 3 * 60_000)));
  await tp.locator("input[name=endsAt]").fill(ist(new Date(now + 3 * 60_000)));
  await tp.locator("input[name=durationMin]").fill("1");
  await tp.locator("input[name=marks]").fill("4");
  await tp.locator("input[name=negative]").fill("1");
  await tp.getByRole("button", { name: "Select shown" }).click();
  await expect(tp.getByTestId("picked-count")).not.toContainText("0 selected");
  await tp.getByRole("button", { name: "Create test (as a draft)" }).click();
  await expect(tp.getByText("Draft (students cannot see it)")).toBeVisible();
  const testUrl = tp.url();
  const testId = testUrl.split("/").pop()!;

  // Students cannot see a draft.
  const s = await inNewContext(browser, ACCOUNTS.student, "en");
  await s.page.goto("/learn/tests");
  await expect(s.page.getByText("E2E one-minute test")).toHaveCount(0);
  expect((await s.page.goto(`/learn/tests/${testId}`))?.status()).toBe(404);

  await tp.getByTestId("publish-test").click();
  await expect(tp.getByText("Open now")).toBeVisible();

  // The student starts, answers the first question, then does nothing: the clock runs out.
  await s.page.goto(`/learn/tests/${testId}`);
  await s.page.getByTestId("start-test").click();
  await expect(s.page.getByTestId("runner")).toBeVisible();
  const firstOption = s.page.locator("label:has(input[type=radio]), label:has(input[type=checkbox])").first();
  if (await firstOption.count()) {
    await firstOption.click();
    await expect(s.page.getByTestId("save-state")).toHaveText("Saved");
  }
  await expect(s.page.getByTestId("waiting-results")).toBeVisible({ timeout: 100_000 });

  // The window is still open for a moment; once it closes the teacher can publish.
  const btn = tp.getByTestId("publish-results");
  await expect(async () => {
    await tp.reload();
    await expect(btn).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 150_000, intervals: [3000] });
  await tp.goto(`/tests/${testId}/results`);
  const row = tp.getByTestId("rank-row").filter({ hasText: "Demo Student" });
  await expect(row).toContainText("auto-submitted");
  await tp.goto(testUrl);
  await btn.click();
  await expect(tp.getByText("Results published", { exact: true })).toBeVisible();
  await s.page.goto(`/learn/tests/${testId}`);
  await expect(s.page.getByTestId("result-score")).toBeVisible();
  await expect(s.page.getByTestId("result-rank")).toContainText("1 of 1");
  await s.ctx.close();
  await t.ctx.close();
});

test("an admin links a parent login to a student and that parent signs in to see the child", async ({ browser }) => {
  test.skip(deployed, "stateful flow: needs a single server instance");
  const a = await inNewContext(browser, ACCOUNTS.adminGeeta, "en");
  await a.page.goto("/students");
  await a.page.getByRole("link", { name: /Aarav Demo Sharma/ }).click();
  await a.page.getByTestId("parent-card").waitFor();
  await a.page.getByTestId("parent-card").getByLabel("Parent's name").fill("Demo Sharma Senior");
  await a.page.getByTestId("parent-card").getByLabel("Parent's mobile number").fill("9000000555");
  await a.page.getByTestId("parent-card").getByLabel("First password").fill("Temp@12345");
  await a.page.getByRole("button", { name: "Link parent" }).click();
  await expect(a.page.getByText("Parent login created and linked.")).toBeVisible();
  const p = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const pp = await p.newPage();
  await setLang(pp, "en");
  await pp.goto("/login");
  await pp.getByLabel("Mobile number or email").fill("9000000555");
  await pp.getByLabel("Password").fill("Temp@12345");
  await pp.getByRole("button", { name: "Sign in" }).click();
  await expect(pp.getByRole("heading", { name: /Aarav Demo Sharma's progress/ })).toBeVisible();
  await pp.goto("/parent/results");
  await expect(pp.getByText("Algebra Unit Test 1")).toBeVisible();
  await a.ctx.close();
  await p.close();
});
