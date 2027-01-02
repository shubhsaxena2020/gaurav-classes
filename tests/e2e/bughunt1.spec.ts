import { test, expect } from "@playwright/test";
import { ACCOUNTS, loginAs } from "./helpers";

/** Bug-hunt round 1 (docs/BUGHUNT-1.md). Stateful flows are skipped on demo deployments (data lives per instance). */
const demoRemote = (process.env.E2E_BASE_URL ?? "").includes("vercel.app") && process.env.E2E_LIVE_DB !== "1";

test("BH-5 a failed submit (network drop) is kept and sent when the connection returns", async ({ page }) => {
  test.skip(demoRemote, "stateful flow: needs a single server instance");
  test.skip(!!process.env.E2E_LIVE_DB, "uses a seeded demo test that can be attempted once");
  test.setTimeout(90_000);
  await loginAs(page, "9000000022"); // Demo Student Two (Kalyanpur), open test "Partnership Accounts Test"
  await page.goto("/learn/tests");
  await page.getByTestId("test-card").filter({ hasText: "Partnership Accounts" }).click();
  await page.getByTestId("start-test").click();
  await expect(page.getByTestId("runner")).toBeVisible();
  await expect(page.getByTestId("assistant-open")).toBeHidden(); // nothing floats over a test being sat
  await page.locator("label:has(input[type=radio]), label:has(input[type=checkbox])").first().click();
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  // The network drops: server-action requests fail.
  let offline = true;
  await page.route("**/*", (route) => (offline && route.request().method() === "POST" && route.request().headers()["next-action"] ? route.abort() : route.continue()));
  await page.getByTestId("submit").click();
  await page.getByTestId("submit").click();
  await expect(page.getByTestId("runner")).toBeVisible();
  await expect(page.getByTestId("save-state")).toContainText("Waiting for connection");
  // The network is back: the kept answers go through by themselves, nothing has to be pressed again.
  offline = false;
  await expect(page.getByTestId("waiting-results")).toBeVisible({ timeout: 20_000 });
});

test("BH-6 no form leaks typed values (a temporary password) into the URL, even before the page has hydrated", async ({ browser }) => {
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const page = await ctx.newPage();
  await loginAs(page, ACCOUNTS.owner);
  const state = await ctx.storageState();
  await ctx.close();
  for (const mode of ["nojs", "nohydrate"] as const) {
    const c = await browser.newContext({ baseURL: test.info().project.use.baseURL, storageState: state, javaScriptEnabled: mode !== "nojs" });
    if (mode === "nohydrate") await c.route("**/_next/static/**/*.js", (r) => r.abort());
    const p = await c.newPage();
    // On a live database only forms that the server will refuse (invalid phone) are submitted.
    for (const path of process.env.E2E_LIVE_DB ? ["/staff/new"] : ["/staff/new", "/students/new", "/fees/plans/new"]) {
      await p.goto(path);
      const secret = `BHsecret${Date.now()}`;
      const forms = p.locator("main form");
      const n = await forms.count();
      for (let i = 0; i < n; i++) {
        const f = forms.nth(i);
        const inputs = f.locator("input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea");
        const k = await inputs.count();
        if (!k) continue;
        for (let j = 0; j < k; j++) await inputs.nth(j).fill(j === 0 ? `BH-leak ${secret}` : secret.slice(0, 12)).catch(() => {});
        await Promise.all([p.waitForLoadState("load").catch(() => {}), f.locator("button[type=submit]").first().click({ timeout: 5000 }).catch(() => {})]);
        expect(p.url(), `${mode} ${path}`).not.toContain(secret);
        expect(p.url(), `${mode} ${path}`).not.toContain("password=");
        await p.goto(path);
      }
    }
    await c.close();
  }
});

const ist = (d: Date) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d).replace(" ", "T");

test("BH-8 a refused action (publishing a test whose window is already over) shows the reason in a toast and the page stays usable", async ({ page }) => {
  test.skip(demoRemote, "stateful flow: needs a single server instance");
  await loginAs(page, ACCOUNTS.teacher);
  await page.goto("/tests/new");
  await page.getByLabel("Test title").fill(`BH past test ${Date.now()}`);
  const now = Date.now();
  await page.locator("input[name=startsAt]").fill(ist(new Date(now - 3 * 3600_000)));
  await page.locator("input[name=endsAt]").fill(ist(new Date(now - 2 * 3600_000)));
  await page.locator("input[name=durationMin]").fill("10");
  await page.getByRole("button", { name: "Select shown" }).click();
  await page.getByRole("button", { name: "Create test (as a draft)" }).click();
  await expect(page.getByText("Draft (students cannot see it)")).toBeVisible();
  const url = page.url();
  await page.getByTestId("publish-test").click();
  // R1: the refusal comes back as a toast with the reason (never the framework's blank "Application error"), and the page stays usable.
  const err = page.getByTestId("toast").filter({ has: page.locator("xpath=self::*[@data-kind='error']") });
  await expect(err).toBeVisible();
  await expect(page.getByText("Application error")).toHaveCount(0);
  await expect(page.getByTestId("publish-test")).toBeVisible();
  // Clean up: the draft can be deleted from its own page.
  await page.goto(url);
  await page.getByRole("button", { name: "Delete test" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete test" }).click(); // R1: deleting asks first
});

test("BH-9 a file over the size limit is stopped in the form with a message (no crash page, no 4 MB upload first)", async ({ page }) => {
  await loginAs(page, ACCOUNTS.student);
  await page.goto("/learn/notes");
  const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(5 * 1024 * 1024, 32)]);
  const input = page.locator("input[type=file]").first();
  await input.setInputFiles({ name: "big.pdf", mimeType: "application/pdf", buffer: pdf });
  await page.getByLabel(/title/i).first().fill("BH big file");
  expect(await input.evaluate((el: HTMLInputElement) => el.validationMessage)).toMatch(/3 MB/);
  await page.getByRole("button", { name: /save|upload|add/i }).first().click();
  await expect(page.getByRole("heading", { name: "Something went wrong" })).toHaveCount(0);
  await expect(input).toBeVisible();
});
