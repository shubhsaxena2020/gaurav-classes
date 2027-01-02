import { expect as baseExpect, test, type Locator, type Page } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ACCOUNTS, DEMO_PASSWORD } from "./helpers";

// Opt in only on an isolated exam seed. Never run this money-writing walk against a deployment.
const origin = "http://127.0.0.1:3316";
const shots = process.env.PITCH_SHOTS;
const args = ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"];
const learner = "Aditi Tiwari";
const batch = "SSC CGL Morning";
const book = "SSC Maths Workbook";
const expect = baseExpect.configure({ timeout: 30000 });
const login = (page: Page, role: string) => page.locator('button[name="role"][value="' + role + '"]').click();
const link = (page: Page, name: string) => page.getByRole("link", { name, exact: true }).first();
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const mobile = (page: Page) => page.viewportSize()!.width < 600;
let rememberedAccess = "";

function observe(page: Page) {
  const errors: string[] = [];
  const path = (url: string) => new URL(url).pathname.replace(/shared\/bill\/.*/, "shared/bill/…");
  page.on("console", msg => {
    if (msg.type() !== "error") return;
    const message = msg.text();
    console.log("CONSOLE", path(page.url()), msg.location().url.split(/[?#]/)[0].replace(/shared\/bill\/.*/, "shared/bill/…"), message.slice(-1900));
    if (!message.includes("/_next/static/development/_clientMiddlewareManifest.js")) errors.push(message.slice(0, 280));
  });
  page.on("pageerror", e => errors.push(e.message));
  page.on("requestfailed", r => console.log("FAILED", path(r.url()), r.failure()?.errorText));
  page.on("response", r => { if (r.status() >= 400) errors.push(r.status() + " " + path(r.url())); });
  page.on("requestfinished", r => {
    const ms = Math.round(r.timing().responseEnd);
    if (ms > 2000) console.log("SLOW", ms, r.method(), path(r.url()));
  });
  return errors;
}

async function capture(page: Page, label: string) {
  await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
  expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), label).toBeLessThanOrEqual(1);
  if (shots) {
    await mkdir(shots, { recursive: true });
    await page.screenshot({ path: join(shots, (mobile(page) ? "phone-" : "desk-") + label + ".jpg"),
      quality: 84, caret: "initial", animations: "disabled", style: "nextjs-portal{display:none!important}" });
  }
}

async function nav(page: Page, href: string) {
  let root: Locator;
  if (mobile(page)) {
    root = page.getByTestId("tabbar");
    if (!await root.locator('a[href="' + href + '"]').count()) {
      await page.getByTestId("tab-more").click();
      root = page.getByRole("dialog");
    }
  } else root = page.locator("aside nav");
  const item = root.locator('a[href="' + href + '"]');
  await expect(item).toHaveCount(1);
  if (!await item.isVisible()) await root.locator("summary").click();
  await item.click();
  await expect(page).toHaveURL(origin + href);
}

async function unlock(page: Page) {
  const code = process.env.DEMO_CODE!;
  // Optional local cache allows re-running individual sections without exhausting the five attempts.
  const cache = process.env.PITCH_COOKIE;
  if (cache && !rememberedAccess) rememberedAccess = await readFile(cache, "utf8").catch(() => "");
  if (rememberedAccess) await page.context().addCookies(JSON.parse(rememberedAccess));
  const remembered = (await page.context().cookies()).some(c => c.name === "gc_demo");
  await page.goto(remembered ? "/demo" : "/demo#code=" + encodeURIComponent(code));
  if (!await page.locator('button[value="super_admin"]').count()) {
    await expect.poll(async () => (await page.getByLabel("Access code").inputValue()) === code).toBe(true);
    await button(page, "Open demo").click();
    await expect(page.getByRole("heading", { name: "Choose a view" })).toBeVisible();
    const access = (await page.context().cookies()).filter(c => c.name === "gc_demo");
    expect(access[0].httpOnly).toBe(true);
    rememberedAccess = JSON.stringify(access);
    if (cache) await writeFile(cache, rememberedAccess);
  }
}

async function pilot(page: Page, role: string) {
  await unlock(page);
  await login(page, role);
  if (role === "super_admin") await expect(button(page, "Refresh sample day")).toBeVisible();
  else await page.waitForURL("**/" + (role === "teacher" ? "portal" : role === "branch_admin" ? "dashboard" : "home"));
}

async function print(page: Page, label: string) {
  await page.evaluate(() => { window.print = () => document.body.setAttribute("data-printed", "yes"); });
  await button(page, label).click();
  await expect(page.locator("body")).toHaveAttribute("data-printed", "yes");
  expect((await page.pdf({ preferCSSPageSize: true })).length).toBeGreaterThan(5000);
}

if (process.env.PITCH === "1" && process.env.DEMO_DATASET === "exam" && process.env.DEMO_CODE && process.env.E2E_BASE_URL === origin) {
  test.use({ channel: "chrome", launchOptions: { args }, trace: "off", actionTimeout: 30000 });
  for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
    test.describe(String(viewport.width), () => {
      test.use({ viewport, hasTouch: viewport.width === 390 });
      let errors: string[];
      test.beforeEach(async ({ page }) => { errors = observe(page); });
      test.afterEach(() => { expect.soft(errors).toEqual([]); });

      test("public catalogue, front desk, order and bill", async ({ page }) => {
        await page.goto("/store");
        await expect(page.getByRole("heading", { name: book, exact: true })).toBeVisible();
        await capture(page, "store");
        await button(page, "Add " + book).click();
        if (mobile(page)) await page.locator('a[href="#cart"]').click();
        await page.getByLabel("Full name").fill(learner);
        await page.getByLabel("Phone", { exact: true }).fill(ACCOUNTS.student);
        await button(page, "Place order").click();
        const number = await page.getByTestId("order-number").innerText();
        await pilot(page, "branch_admin");
        await nav(page, "/orders");
        await expect(link(page, number)).toBeVisible();
        await capture(page, "orders");
        await link(page, "Table").click();
        await link(page, number).click();
        await page.getByRole("button", { name: /Aditi Tiwari · 9000000021/ }).click();
        await button(page, "Confirm payment").click();
        await page.getByRole("link", { name: /View bill B\// }).click();
        await expect(page.getByTestId("bill-paper")).toContainText(book);
        await capture(page, "bill");
        await print(page, "Print bill");
        const popup = page.waitForEvent("popup");
        await page.locator('a[href*="/shared/bill/"]').click();
        const shared = await popup;
        try {
          await expect(shared.getByTestId("bill-paper")).toContainText(book);
          await expect(shared.locator("body")).not.toContainText(ACCOUNTS.student);
          await expect(shared.locator("body")).not.toContainText(learner);
        } finally { await shared.close(); }
        await nav(page, "/bills");
        await page.getByLabel(/Add item/).fill(book);
        await page.getByLabel(/Add item/).press("Enter");
        await expect(page.getByText("Apply GST per item")).toHaveCount(0);
        await capture(page, "editor");
        await page.getByRole("button", { name: /Issue bill/ }).click();
        await expect(page.getByText("Public bill link")).toBeVisible();
        await nav(page, "/orders");
        await link(page, "Sales reports").click();
        await expect(page.getByText("Download CSV")).toBeVisible();
        await capture(page, "sales");
      });

      test("site, admission, owner pilot, wall and centre plan", async ({ page }) => {
        await page.goto("/");
        if (new URL(page.url()).pathname === "/login") {
          console.log("PUBLIC SITE pending, root redirects to sign-in");
          await page.goto("/register");
        } else {
          await expect(page.locator("body")).toContainText(/Gaurav Classes/i);
          await capture(page, "site");
          await page.locator('a[href^="/register"]:visible').first().click();
        }
        await expect(page.locator("form").first()).toBeVisible();
        await capture(page, "admission");
        await pilot(page, "super_admin");
        await button(page, "Refresh sample day").click();
        await expect(page.getByText("Sample centre brought up to today")).toBeVisible();
        await capture(page, "pilot");
        const opened = page.waitForEvent("popup");
        await link(page, "Live dashboard").click();
        const live = await opened;
        await live.setViewportSize(viewport);
        const errors = observe(live);
        try {
          await expect(live.getByText(/Speed maths/).first()).toBeVisible();
          await expect(link(live, "Open room")).toBeVisible();
          await live.waitForResponse(r => r.url().includes("/api/live?") && r.ok());
          await capture(live, "live");
          if (!mobile(live)) {
            await button(live, "Wall mode").click();
            await expect(button(live, "Exit wall")).toBeVisible();
            await capture(live, "wall");
            await button(live, "Exit wall").click();
          }
        } finally { await live.close(); }
        expect(errors).toEqual([]);
        await link(page, "Centre plan").click();
        const address = page.getByRole("textbox", { name: /^1\. What is the full address/ });
        await expect(address).toBeEditable();
        if (mobile(page)) await page.getByTitle("Centre details", { exact: true }).click();
        else await page.getByTitle("Daily dashboard", { exact: true }).press("ArrowRight");
        await expect(page.getByRole("heading", { name: "Centre details" })).toBeVisible();
        if (mobile(page)) await page.keyboard.press("Escape");
        const sample = "Sample location " + Date.now();
        const saved = page.waitForResponse(r => r.url().endsWith("/api/plan") && r.ok());
        await address.fill(sample);
        await saved;
        await page.reload();
        await expect(address).toHaveValue(sample);
        await capture(page, "plan");
      });

      if (viewport.width === 1366) test("owner runs all six actions", async ({ page }) => {
        await page.clock.install();
        await pilot(page, "super_admin");
        await button(page, "Bring the centre to life").click();
        const steps = page.locator('ol[aria-live] li');
        for (const [i, result] of [/Receipt .* issued/, /present, .* late/, /requested admission/, /Order .* placed/, /Bill .* paid/, /submitted the SSC set/].entries()) {
          if (i) await page.clock.fastForward(24000);
          await expect(steps.nth(i)).toHaveText(result);
        }
        await capture(page, "sequence");
      });

      test("teacher and student share a live room in independent contexts", async ({ page: teacher, browser }) => {
        await pilot(teacher, "teacher");
        await nav(teacher, "/classes");
        await capture(teacher, "classes");
        await link(teacher, "Join class").click();
        const board = teacher.getByLabel("Live whiteboard");
        await expect(board).toHaveAttribute("data-strokes", /\d+/);
        const context = await browser.newContext({ viewport, baseURL: origin, hasTouch: mobile(teacher) });
        try {
          await context.addCookies((await teacher.context().cookies()).filter(c => c.name === "gc_demo"));
          const student = await context.newPage();
          const errors = observe(student);
          await pilot(student, "student");
          await expect(student.getByText(/Overdue since/).first()).toBeVisible();
          await capture(student, "student-home");
          await student.getByRole("link", { name: /Live now · Speed maths/ }).click();
          const remote = student.getByLabel("Live whiteboard");
          await expect.poll(async () => Number(await remote.getAttribute("data-strokes"))).toBeGreaterThanOrEqual(6);
          const before = Number(await remote.getAttribute("data-strokes"));
          const pen = teacher.getByLabel("Draw on board");
          await pen.scrollIntoViewIfNeeded();
          const box = (await pen.boundingBox())!;
          await teacher.mouse.move(box.x + box.width * .65, box.y + box.height * .45);
          await teacher.mouse.down();
          await teacher.mouse.move(box.x + box.width * .77, box.y + box.height * .55, { steps: 8 });
          await teacher.mouse.up();
          await expect(remote).toHaveAttribute("data-strokes", String(before + 1));
          await student.getByLabel("Message type").selectOption("doubt");
          const doubt = "Can we square 115 this way? " + Date.now().toString().slice(-4);
          await student.getByLabel("Message", { exact: true }).fill(doubt);
          await button(student, "Send").click();
          await expect(teacher.getByText(doubt)).toBeVisible();
          await button(teacher, "Mark answered").last().click();
          await expect(student.getByText("Answered", { exact: true }).last()).toBeVisible();
          if (await button(student, "Poll").isVisible()) await button(student, "Poll").click();
          await student.getByRole("button", { name: /^Vote B/ }).click();
          if (await button(teacher, "Poll").isVisible()) await button(teacher, "Poll").click();
          await expect(teacher.getByRole("button", { name: /^Vote B/ })).toContainText("100%");
          await capture(teacher, "teacher");
          await capture(student, "class");
          await student.goto("/home");
          if (mobile(student)) await student.locator("summary").filter({ hasText: "More" }).click();
          await student.locator('nav a[href="/shop/orders"]:visible').first().click();
          await expect(student.getByRole("link", { name: "View bill" }).first()).toBeVisible();
          await capture(student, "orders-mine");
          expect(errors).toEqual([]);
        } finally { await context.close(); }
      });

      test("centre settings, stock, bill history and student store", async ({ page }) => {
        await pilot(page, "super_admin");
        await page.goto("/dashboard");
        await nav(page, "/centre");
        await expect(page.locator('[name="upiVpa"]')).toHaveValue("sample.do-not-pay@invalid");
        await expect(page.locator('[name="upiName"]')).toHaveValue(/Sample/);
        await expect(page.locator('[name="gstin"]')).toHaveValue("");
        await capture(page, "settings");
        await nav(page, "/products");
        await expect(page.locator("main")).toContainText(book);
        await capture(page, "stock");
        await nav(page, "/bills");
        await link(page, "Bill history").click();
        await expect(page.locator('main a[href^="/bills/"]').filter({ hasText: /^B\// }).first()).toBeVisible();
        await capture(page, "history");
        await pilot(page, "student");
        await page.locator('a[href="/shop"]:visible').first().click();
        await expect(page.getByRole("heading", { name: book, exact: true })).toBeVisible();
        await capture(page, "shop");
      });

      test("owner records and fee receipt", async ({ page }) => {
        await unlock(page);
        await page.goto("/login");
        await page.getByLabel("Mobile number or email").fill(ACCOUNTS.owner);
        await page.getByLabel("Password").fill(DEMO_PASSWORD);
        await button(page, "Sign in").click();
        await expect(page.getByTestId("chart-collections").locator(".recharts-bar-rectangle").first()).toBeAttached();
        await capture(page, "dashboard");
        await nav(page, "/students");
        await page.getByLabel("Search students").fill(learner);
        await button(page, "Search").click();
        await page.locator('main a[href^="/students/"]').filter({ hasText: learner }).first().click();
        await expect(page.locator("main")).toContainText("Sunita Tiwari");
        await capture(page, "student");
        await nav(page, "/fees");
        await link(page, "Collect").click();
        await page.getByLabel("Student name or phone").fill(learner);
        await button(page, "Find").click();
        await page.getByRole("link", { name: new RegExp(batch) }).first().click();
        await expect(link(page, "View ledger")).toBeVisible();
        await capture(page, "collect");
        await link(page, "Payments").click();
        await page.locator('a[href^="/receipts/"]').filter({ hasText: learner }).first().click();
        await expect(page.locator("article")).toContainText("Sample");
        console.log("RECEIPT", await page.locator("article").getAttribute("aria-label"));
        await capture(page, "receipt");
        await print(page, "Print or save as PDF");
        await nav(page, "/fees");
        await link(page, "Dues").click();
        await expect(page).toHaveURL(/\/fees\/dues/);
        await expect(page.locator("main")).toContainText(/overdue/i);
        await capture(page, "dues");
      });

      test("attendance, timetable, results and parent", async ({ page }) => {
        await pilot(page, "super_admin");
        await page.goto("/dashboard");
        await nav(page, "/attendance");
        const card = page.locator("main li").filter({ hasText: batch }).first();
        await card.getByRole("link", { name: "Monthly" }).click();
        await expect(page.locator("main")).toContainText(learner);
        await capture(page, "monthly");
        await nav(page, "/attendance");
        await card.getByRole("link", { name: /Review today|Mark today/ }).click();
        await expect(page.locator("main")).toContainText(learner);
        await capture(page, "register");
        await nav(page, "/timetable");
        await expect(page.getByRole("link", { name: /Closures and holidays/ }).first()).toBeVisible();
        await capture(page, "timetable");
        await nav(page, "/tests");
        const paper = page.getByTestId("test-list").locator(":scope > div").filter({ hasText: batch }).filter({ hasText: "Accuracy drill" });
        await paper.getByRole("link").click();
        await link(page, "Results").click();
        await expect(page.locator("main")).toContainText(learner);
        await capture(page, "results");
        await page.getByTestId("profile-menu").click();
        await page.getByRole("menuitem", { name: "Sign out" }).click();
        await page.waitForURL("**/login");
        await pilot(page, "parent");
        await expect(page.locator("main")).toContainText(learner);
        await capture(page, "parent");
        for (const route of ["fees", "attendance", "results"]) {
          await page.locator('nav a[href="/parent/' + route + '"]:visible').first().click();
          await page.waitForURL("**/parent/" + route, { waitUntil: "load" });
          await expect(page.locator("main h1").first()).toBeVisible();
          await capture(page, "parent-" + route);
        }
        await page.locator('a[href^="/parent/results/"]').first().click();
        await expect(page.locator("main")).toContainText("SSC");
      });
    });
  }
}
