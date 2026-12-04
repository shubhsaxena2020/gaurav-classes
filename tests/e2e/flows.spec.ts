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

test("super admin sees every branch and the switcher scopes the dashboard", async ({ page }) => {
  await loginAs(page, ACCOUNTS.owner);
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeAttached();
  await page.getByTestId("branches-compared").locator("summary").click(); // R4a de-slop: the branch table is a collapsed section
  for (const b of ["Geeta Nagar", "Kalyanpur", "Kakadeo"]) await expect(page.getByRole("main").getByText(b, { exact: true }).first()).toBeVisible();
  await page.getByLabel("Branch").selectOption({ label: "Kakadeo" });
  await expect(page.getByTestId("branch-card")).toHaveCount(1);
});

test("branch admin only sees their own branch and cannot manage branches", async ({ page }) => {
  await loginAs(page, ACCOUNTS.adminKalyanpur);
  await page.goto("/branches");
  await expect(page.getByText("Kalyanpur", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Geeta Nagar")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "New branch" })).toHaveCount(0);
  await page.goto("/branches/new");
  await expect(page).toHaveURL(/\/forbidden/);
});

test("student is kept out of every admin route", async ({ page }) => {
  await loginAs(page, ACCOUNTS.student);
  await expect(page).toHaveURL(/\/(portal|home)/);
  for (const p of ["/dashboard", "/branches", "/staff", "/audit"]) {
    await page.goto(p);
    await expect(page).toHaveURL(/\/(portal|home)/);
  }
});

test("super admin creates a branch and a teacher", async ({ page }) => {
  // Demo mode keeps data in memory per serverless instance, so write-then-read is only reliable on one instance.
  test.skip((process.env.E2E_BASE_URL ?? "").includes("vercel.app"), "stateful flow: needs a single server instance");
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/branches/new");
  await page.getByLabel("Branch name").fill("Swaroop Nagar");
  await page.getByLabel("Code").fill("sn");
  await page.getByRole("button", { name: "Create branch" }).click();
  await expect(page).toHaveURL(/\/branches$/);
  await expect(page.getByRole("main").getByText("Swaroop Nagar")).toBeVisible();

  await page.goto("/staff/new");
  await page.getByLabel("Full name").fill("Demo Teacher Chemistry");
  await page.getByLabel("Mobile number").fill("9000000099");
  await page.getByLabel("Temporary password").fill("Temp@12345");
  await page.getByLabel("Swaroop Nagar").check();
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
  await expect(page.getByRole("link", { name: "Branches", exact: true })).toBeVisible();
});
