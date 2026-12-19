import { test, expect } from "@playwright/test";
import { ACCOUNTS, expectNoHorizontalScroll, loginAs } from "./helpers";

// Phase F. The server for the default run has no VAPID keys (push off). The "push on" tests run only when the server was started with them
// and E2E_VAPID=1 is set (see docs/PHASE-F.md, Tests).
const deployed = (process.env.E2E_BASE_URL ?? "").includes("vercel.app");
const pushOn = process.env.E2E_VAPID === "1";

test.describe("phase F: System page", () => {
  test.skip(deployed, "phase F is not deployed");

  test("the owner sees queue state, database size and the retention rules, and can run the jobs", async ({ page }) => {
    await loginAs(page, ACCOUNTS.owner);
    await page.getByText(/^More \(\d+\)$/).click(); // R4a: System is under "More"
    await page.getByRole("link", { name: "System" }).first().click();
    await expect(page).toHaveURL(/\/system$/);
    await expect(page.getByRole("heading", { name: "System", level: 1 })).toBeVisible();
    await expect(page.getByTestId("db-size")).toContainText("of 500 MB");
    await expect(page.getByTestId("job-state")).toContainText("Job queue");
    await expect(page.getByTestId("table-sizes")).toContainText("audit_log");
    await expect(page.getByTestId("retention-rules")).toContainText("notification_recipients");
    await expect(page.getByTestId("retention-rules")).toContainText("Never removed");
    await expectNoHorizontalScroll(page);

    await page.getByTestId("run-jobs").click();
    await expect(page).toHaveURL(/\/system\?ran=/);
    await expect(page.getByTestId("run-result")).toContainText(/Ran \d+ jobs?/);
    // Pressing it again changes nothing that matters: today's retention job already ran.
    await page.getByTestId("run-jobs").click();
    // R6 added the keyless homework-reminder job, which every tick looks at again: a second press runs at most that one (retention already ran).
    await expect(page.getByTestId("run-result")).toContainText(/Ran [01] jobs?/);
    await expect(page.getByTestId("jobs-failed")).toHaveText("0");
  });

  test("only the owner reaches it; the jobs endpoint refuses everyone else", async ({ page, browser }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto("/system");
    await expect(page).toHaveURL(/\/forbidden|\/dashboard/);
    const res = await page.request.post("/api/system/run", { maxRedirects: 0 });
    expect(res.status()).toBe(403);

    const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    const s = await ctx.newPage();
    await loginAs(s, ACCOUNTS.student);
    await s.goto("/system");
    await expect(s).not.toHaveURL(/\/system$/);
    expect((await s.request.post("/api/system/run", { maxRedirects: 0 })).status()).toBe(403);
    await ctx.close();
    // Signed out: the proxy sends them to the login page.
    const anon = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    const a = await anon.newPage();
    await a.goto("/system");
    await expect(a).toHaveURL(/\/login/);
    expect((await a.request.post("/api/system/run", { maxRedirects: 0 })).status()).toBeGreaterThanOrEqual(300);
    await anon.close();
  });
});

test.describe("phase F: phone alerts opt-in", () => {
  test.skip(deployed, "phase F is not deployed");

  test("with push switched off the inbox shows no button, the page is a 404 and the endpoint refuses", async ({ page }) => {
    test.skip(pushOn, "server has VAPID keys");
    await loginAs(page, ACCOUNTS.student);
    await page.goto("/inbox");
    await expect(page.getByTestId("alerts-link")).toHaveCount(0);
    await page.goto("/home");
    await expect(page.getByTestId("home-alerts-link")).toHaveCount(0);
    const r = await page.goto("/inbox/alerts");
    expect(r?.status()).toBe(404);
    const sub = await page.request.post("/api/push/subscribe", { data: { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "x", auth: "x" } } });
    expect(sub.status()).toBe(404);
  });

  test("with push on: the button appears for a student, the page works, subscriptions are validated and removable", async ({ page }) => {
    test.skip(!pushOn, "server has no VAPID keys (set E2E_VAPID=1 and start the server with them)");
    await loginAs(page, ACCOUNTS.student);
    await page.goto("/home");
    await page.getByTestId("home-alerts-link").click(); // the JS-free home screen only links to the page that needs script
    await expect(page).toHaveURL(/\/inbox\/alerts$/);
    await page.goto("/inbox");
    await page.getByTestId("alerts-link").click();
    await expect(page).toHaveURL(/\/inbox\/alerts$/);
    await expect(page.getByTestId("push-opt-in")).toBeVisible();
    await expect(page.getByTestId("push-opt-in")).not.toHaveAttribute("data-state", "checking");
    await expectNoHorizontalScroll(page);

    const good = { endpoint: "https://fcm.googleapis.com/fcm/send/e2e-device", keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" } };
    expect((await page.request.post("/api/push/subscribe", { data: { ...good, endpoint: "https://evil.example.com/x" } })).status()).toBe(400);
    expect((await page.request.post("/api/push/subscribe", { data: { endpoint: good.endpoint, keys: { p256dh: "short", auth: "short" } } })).status()).toBe(400);
    expect((await page.request.post("/api/push/subscribe", { data: good })).status()).toBe(200);
    await page.reload();
    await expect(page.getByText("1 device signed up on this login.")).toBeVisible();
    expect((await page.request.post("/api/push/unsubscribe", { data: { endpoint: good.endpoint } })).status()).toBe(200);
    await page.reload();
    await expect(page.getByText("signed up on this login")).toHaveCount(0);
  });

  test("with push on: staff have no alerts page and anonymous callers are refused", async ({ page, browser }) => {
    test.skip(!pushOn, "server has no VAPID keys");
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto("/inbox/alerts");
    await expect(page).not.toHaveURL(/\/inbox\/alerts$/);
    expect((await page.request.post("/api/push/subscribe", { data: {} })).status()).toBe(403);
    const anon = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    const a = await anon.newPage();
    expect((await a.request.post("/api/push/subscribe", { data: {} })).status()).toBe(401);
    await anon.close();
  });
});
