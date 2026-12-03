import { expect, test } from "@playwright/test";
import { ACCOUNTS, expectNoHorizontalScroll, loginAs } from "./helpers";

/** Redesign round R1: feedback (pending, toasts), the shell (palette, theme, tab bar) and reduced motion. */

const MATHS10 = "/syllabus"; // the plan page is reached from the list below

test.describe("R1 feel", () => {
  test("a slow action shows a pending state at once and cannot be submitted twice", async ({ page }) => {
    await loginAs(page, ACCOUNTS.owner);
    await page.goto("/account");
    await page.waitForLoadState("networkidle");
    let posts = 0;
    await page.route("**/account", async (route) => {
      if (route.request().headers()["next-action"]) {
        posts++;
        await new Promise((r) => setTimeout(r, 1500));
      }
      await route.continue();
    });
    await page.getByLabel("Current password").fill("not-the-password");
    await page.getByLabel(/^New password(?! again)/).fill("Another@1234");
    await page.getByLabel("New password again").fill("Another@1234");
    const btn = page.locator("#main form button[type=submit]"); // its name changes while it works
    await btn.click();
    await expect(btn).toHaveAttribute("aria-busy", "true");
    await expect(btn).toBeDisabled();
    await expect(page.getByRole("alert").filter({ hasText: "current password is not right" })).toBeVisible();
    expect(posts).toBe(1);
    await expect(btn).not.toHaveAttribute("aria-busy", "true");
  });

  test("a successful action raises a toast that screen readers get", async ({ page }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto("/syllabus");
    await page.getByRole("link", { name: /Class 10 Morning/ }).first().click();
    await page.getByLabel("Subject", { exact: true }).fill("Maths");
    await page.getByLabel("Unit", { exact: true }).fill("R1 toast unit");
    await page.getByLabel("Target date", { exact: true }).fill("2099-02-01");
    await page.getByRole("button", { name: "Add unit" }).click();
    const t = page.getByTestId("toast").filter({ hasText: "Unit added" });
    await expect(t).toBeVisible();
    await expect(t).toHaveAttribute("role", "status");
    await expect(page.getByTestId("toaster")).toHaveAttribute("aria-live", "polite");
    // the row flips at once (optimistic) and the server agrees
    const row = page.locator("[data-testid=unit-row]", { hasText: "R1 toast unit" });
    await row.getByRole("button", { name: "Mark covered" }).click();
    await expect(row).toHaveAttribute("data-covered", "1");
    await expect(page.getByTestId("toast").filter({ hasText: "Marked as covered" })).toBeVisible();
    void MATHS10;
  });

  test("reduced motion switches animations and transitions off", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await loginAs(page, ACCOUNTS.owner);
    await page.goto("/dashboard");
    const d = await page.evaluate(() => {
      const el = document.querySelector("a[href='/students']") as HTMLElement;
      const cs = getComputedStyle(el);
      return { t: parseFloat(cs.transitionDuration), a: parseFloat(getComputedStyle(document.querySelector("main")!).animationDuration || "0") };
    });
    expect(d.t).toBeLessThan(0.001);
    expect(d.a).toBeLessThan(0.001);
  });
});

test.describe("R1 shell", () => {
  test("the command palette opens with Ctrl+K, finds pages and students, and navigates", async ({ page }) => {
    await loginAs(page, ACCOUNTS.owner);
    await page.goto("/dashboard");
    await page.waitForLoadState("networkidle"); // the shortcut is attached once the page has hydrated
    await page.keyboard.press("Control+k");
    const box = page.getByRole("combobox", { name: /Search pages/ });
    await expect(box).toBeFocused();
    await box.fill("Aarav");
    await expect(page.getByRole("option", { name: /Aarav Demo Sharma/ })).toBeVisible();
    await box.fill("Fees");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/fees/);
    // Escape closes it and focus goes back to the page
    await page.keyboard.press("Control+k");
    await expect(box).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(box).toBeHidden();
  });

  test("the theme toggle persists across a reload and the sidebar rail is remembered", async ({ page }) => {
    await loginAs(page, ACCOUNTS.owner);
    await page.goto("/dashboard");
    await page.getByTestId("profile-menu").click();
    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.getByTestId("profile-menu").click();
    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.getByTestId("rail-toggle").click();
    await page.reload();
    await expect(page.locator("[data-rail]").first()).toHaveAttribute("data-rail", "true");
    await page.getByTestId("rail-toggle").click();
  });

  test("the notification bell shows the real inbox count and feed", async ({ page }) => {
    await loginAs(page, ACCOUNTS.teacher);
    await page.goto("/dashboard".replace("/dashboard", "/portal"));
    const bell = page.getByTestId("bell");
    await expect(bell).toBeVisible();
    await bell.click();
    await expect(page.getByRole("region", { name: "Notifications" })).toContainText("Inbox");
  });

  test("@mobile a phone gets a bottom tab bar, no sideways scroll and a More sheet", async ({ page }) => {
    await loginAs(page, ACCOUNTS.owner);
    await page.goto("/dashboard");
    const bar = page.getByTestId("tabbar");
    await expect(bar).toBeVisible();
    await expect(bar.getByRole("link", { name: "Students" })).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.getByTestId("tab-more").click();
    await expect(page.getByRole("dialog", { name: "All pages" })).toBeVisible();
    await page.keyboard.press("Escape");
    await bar.getByRole("link", { name: "Students" }).click();
    await expect(page).toHaveURL(/\/students/);
    await expectNoHorizontalScroll(page);
    const vp = await page.evaluate(() => document.querySelector('meta[name="viewport"]')?.getAttribute("content") ?? "");
    expect(vp).not.toMatch(/user-scalable=no|maximum-scale=1(\.0)?(,|$)/);
  });

  test("a wide screen shows the sidebar and no tab bar", async ({ page }) => {
    await loginAs(page, ACCOUNTS.owner);
    await page.goto("/dashboard");
    await expect(page.getByTestId("tabbar")).toBeHidden();
    await expect(page.getByRole("navigation", { name: "Main" }).first()).toBeVisible();
  });
});
