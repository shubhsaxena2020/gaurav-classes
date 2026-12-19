import { test, expect } from "@playwright/test";
import { ACCOUNTS, login, loginAs } from "./helpers";

test("health endpoint is green", async ({ request }) => {
  const res = await request.get("/api/health");
  expect(res.status()).toBe(200);
  expect((await res.json()).ok).toBe(true);
});

test("signed-out visitors are sent to the login page", async ({ page }) => {
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
});

test("wrong password shows an error and stays on login", async ({ page }) => {
  await login(page, ACCOUNTS.parent, "not-the-password");
  await expect(page.locator("p[role=alert]")).toContainText("Incorrect");
  await expect(page).toHaveURL(/\/login/);
});

test("owner sees one centre: no branch switcher, no branch comparison", async ({ page }) => {
  await loginAs(page, ACCOUNTS.owner);
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeAttached();
  await expect(page.getByLabel("Branch")).toHaveCount(0);
  await expect(page.getByTestId("branches-compared")).toHaveCount(0);
  await expect(page.getByTestId("branch-card")).toHaveCount(0);
  await expect(page.getByText("Geeta Nagar")).toHaveCount(0);
  await expect(page.getByText("Kalyanpur")).toHaveCount(0);
});

test("centre page: the owner edits the one centre, an admin only reads it", async ({ page, browser }) => {
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/centre");
  await expect(page.getByLabel("Centre name")).toHaveValue("Namak Factory");
  await expect(page.getByRole("link", { name: "New branch" })).toHaveCount(0);
  await page.goto("/branches");
  await expect(page).toHaveURL(/\/centre$/);
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const kp = await ctx.newPage();
  await loginAs(kp, ACCOUNTS.adminKalyanpur);
  await kp.goto("/centre");
  await expect(kp.getByText("Namak Factory").first()).toBeVisible();
  await expect(kp.getByLabel("Centre name")).toHaveCount(0);
  await ctx.close();
});

test("student is kept out of every admin route", async ({ page }) => {
  await loginAs(page, ACCOUNTS.student);
  await expect(page).toHaveURL(/\/(portal|home)/);
  for (const p of ["/dashboard", "/centre", "/staff", "/audit"]) {
    await page.goto(p);
    await expect(page).toHaveURL(/\/(portal|home)/);
  }
});

test("super admin creates a teacher", async ({ page }) => {
  // Demo mode keeps data in memory per serverless instance, so write-then-read is only reliable on one instance.
  test.skip((process.env.E2E_BASE_URL ?? "").includes("vercel.app"), "stateful flow: needs a single server instance");
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/staff/new");
  await page.getByLabel("Full name").fill("Demo Teacher Chemistry");
  await page.getByLabel("Mobile number").fill("9000000099");
  await page.getByLabel("Temporary password").fill("Temp@12345");
  await page.getByRole("button", { name: "Add staff member" }).click();
  await expect(page).toHaveURL(/\/staff$/);
  await expect(page.getByText("Demo Teacher Chemistry")).toBeVisible();

  await page.goto("/audit");
  await expect(page.getByText("Staff member added").first()).toBeVisible();
});

test("sign out returns to login", async ({ page }) => {
  await loginAs(page, ACCOUNTS.owner);
  await page.getByTestId("profile-menu").click(); // R1: sign out lives in the profile menu
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
});

test("dashboard has no horizontal scroll on a phone @mobile", async ({ page }) => {
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeAttached();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.getByTestId("tab-more").click(); // R1: the phone menu is the More sheet
  await expect(page.getByRole("link", { name: "Centre", exact: true })).toBeVisible();
});
