import { expect, test } from "@playwright/test";
import { ACCOUNTS, expectNoHorizontalScroll, login, loginAs } from "./helpers";

/** Redesign round R2: the five role dashboards (render, scope, mark attendance, child switcher, phone, reduced motion). */
const deployed = (process.env.E2E_BASE_URL ?? "").includes("vercel.app");

test.describe("R2 dashboards", () => {
  test("owner: key numbers, branch cards, trends and alerts stream in", async ({ page }) => {
    await loginAs(page, ACCOUNTS.owner);
    await page.goto("/dashboard");
    await expect(page.getByTestId("dash-owner")).toBeVisible();
    await expect(page.getByTestId("tile-active-students")).toBeVisible();
    await expect(page.getByTestId("tile-collected-this-month")).toContainText("₹");
    await expect(page.getByTestId("trend-collections").getByRole("img").first()).toBeVisible();
    await expect(page.getByTestId("needs-attention")).toBeVisible();
    // R4a de-slop: the attendance chart and the branch table sit in collapsed sections
    await page.getByTestId("more-charts").locator("summary").click();
    await expect(page.getByTestId("trend-attendance")).toBeVisible();
    await page.getByTestId("branches-compared").locator("summary").click();
    expect(await page.getByTestId("branch-card").count()).toBeGreaterThanOrEqual(3);
    await expect(page.getByTestId("alert-low-attendance")).toBeVisible();
    await expect(page.getByTestId("alert-dues")).toBeVisible();
    await page.getByTestId("branch-card").first().getByRole("link").click();
    await expect(page).toHaveURL(/\/branches\//);
  });

  test("branch admin: own branch only, overdue list with follow-up", async ({ page }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto("/dashboard");
    const d = page.getByTestId("dash-branch");
    await expect(d).toBeVisible();
    for (const id of ["branch-today-section", "branch-dues-section"]) await page.getByTestId(id).locator("summary").click();
    await expect(page.getByTestId("branch-today")).toBeVisible();
    await expect(page.getByTestId("dues-row").first()).toBeVisible();
    await expect(page.getByTestId("dues-row").first().getByRole("link", { name: "Collect" })).toBeVisible();
    await expect(page.getByTestId("branch-card")).toHaveCount(0);
    await expect(d).not.toContainText("Kalyanpur");
    await expect(d).not.toContainText("Kakadeo");
  });

  test("teacher: today's classes, mark attendance from the dashboard, nothing outside their batches", async ({ page }) => {
    test.skip(deployed, "writes attendance");
    await loginAs(page, ACCOUNTS.teacher);
    await page.goto("/portal");
    await expect(page.getByTestId("dash-teacher")).toBeVisible();
    await page.getByTestId("teacher-batches-section").locator("summary").click();
    await expect(page.getByTestId("teacher-batches")).toBeVisible();
    const before = await page.getByTestId("mark-attendance").count();
    expect(before).toBeGreaterThan(0);
    await expect(page.getByTestId("teacher-batches")).not.toContainText("Commerce");
    await page.getByTestId("mark-attendance").first().click();
    await page.getByRole("button", { name: "Save attendance" }).click();
    await expect(page.getByText(/attendance saved|Saved/i).first()).toBeVisible();
    await page.goto("/portal");
    await expect(page.getByTestId("mark-attendance")).toHaveCount(before - 1);
    await expect(page.locator('[data-testid="dash-class"][data-marked="1"]').first()).toBeVisible();
    // The admin dashboard is not theirs.
    await page.goto("/dashboard");
    await expect(page.getByTestId("dash-owner")).toHaveCount(0);
    await expect(page.getByTestId("dash-branch")).toHaveCount(0);
  });

  test("student: desktop rail, attendance, fees and the rest; a student cannot open staff pages", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAs(page, ACCOUNTS.student);
    await page.goto("/home");
    await expect(page.getByTestId("family-rail")).toBeVisible();
    await expect(page.getByTestId("tabbar")).toHaveCount(0);
    await expect(page.getByTestId("home-attendance")).toBeVisible();
    await expect(page.getByTestId("attendance-buffer")).toBeVisible();
    await expect(page.getByTestId("home-fees")).toBeVisible();
    await expect(page.getByTestId("home-notices")).toBeVisible();
    await expect(page.getByTestId("home-results")).toBeVisible();
    // the rail is on the other student pages too
    await page.goto("/learn/fees");
    await expect(page.getByTestId("family-rail")).toBeVisible();
    await page.goto("/dashboard");
    await expect(page.getByTestId("dash-owner")).toHaveCount(0);
    await page.goto("/portal");
    await expect(page.getByTestId("dash-teacher")).toHaveCount(0);
  });

  test("parent with two children: the switcher changes the child shown", async ({ browser, page }) => {
    test.skip(deployed, "creates a login");
    await loginAs(page, ACCOUNTS.adminGeeta);
    for (const name of [/Aarav Demo Sharma/, /Demo Pupil 01/]) {
      // The list is newest first since R4a, so find the student by search rather than by position.
      await page.goto(`/students?q=${name.source.includes("Aarav") ? "Aarav" : "Demo Pupil 01"}`);
      await page.getByRole("link", { name }).click();
      const card = page.getByTestId("parent-card");
      await card.waitFor();
      await card.getByLabel("Parent's name").fill("R2 Parent");
      await card.getByLabel("Parent's mobile number").fill("9000000666");
      await card.getByLabel("First password").fill("Temp@12345");
      await page.getByRole("button", { name: "Link parent" }).click();
      await expect(page.getByText(/(Parent login created and linked|Linked to the existing parent login)./)).toBeVisible();
    }
    const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, viewport: { width: 1440, height: 900 } });
    const p = await ctx.newPage();
    await login(p, "9000000666", "Temp@12345");
    await expect(p).not.toHaveURL(/\/login/);
    await p.goto("/home");
    const sw = p.getByTestId("child-switcher");
    await expect(sw).toBeVisible();
    const buttons = sw.getByRole("button");
    await expect(buttons).toHaveCount(2);
    const first = (await buttons.nth(0).getAttribute("aria-pressed")) === "true" ? 0 : 1;
    const other = 1 - first;
    const name = (await buttons.nth(other).innerText()).trim();
    await buttons.nth(other).click();
    await expect(p.getByRole("heading", { level: 1 })).toContainText(name);
    await expect(p.getByTestId("child-switcher").getByRole("button").nth(other)).toHaveAttribute("aria-pressed", "true");
    await ctx.close();
  });

  test("reduced motion switches the entrance animation off", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await loginAs(page, ACCOUNTS.owner);
    await page.goto("/dashboard");
    await expect(page.getByTestId("tile-active-students")).toBeVisible();
    const ms = await page.getByTestId("tile-active-students").evaluate((el) => parseFloat(getComputedStyle(el.parentElement!.firstElementChild!).animationDuration) * 1000);
    expect(ms).toBeLessThan(5);
  });
});

test.describe("R2 phone @mobile", () => {
  for (const [who, path, id] of [
    [ACCOUNTS.owner, "/dashboard", "dash-owner"],
    [ACCOUNTS.adminGeeta, "/dashboard", "dash-branch"],
    [ACCOUNTS.teacher, "/portal", "dash-teacher"],
    [ACCOUNTS.student, "/home", "home-attendance"],
    [ACCOUNTS.parent, "/home", "home-fees"],
  ] as const) {
    test(`${path} for ${who} has no horizontal scroll and the tab bar`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await loginAs(page, who);
      await page.goto(path);
      await expect(page.getByTestId(id)).toBeVisible();
      await page.waitForLoadState("networkidle"); // every streamed section is in
      await page.waitForTimeout(800);
      await expectNoHorizontalScroll(page);
      await expect(page.getByTestId("family-rail")).toBeHidden();
    });
  }
  test("the branch switcher label is not cut off at 390 px", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAs(page, ACCOUNTS.owner);
    await page.goto("/dashboard");
    const sel = page.locator("#branch-switcher");
    await expect(sel).toBeVisible();
    const fits = await sel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    expect(fits).toBe(true);
  });
});
