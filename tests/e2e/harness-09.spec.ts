/**
 * WP-09 Workspace-lite, local only, on DEMO data.
 * Needs a server started with HARNESS_DEMO_EXECUTOR=1 on a Postgres that holds the harness tables (see docs/harness/09-workspace.md);
 * the spec skips itself when the demo executor is not on. Never run against a deployed site.
 */
import { expect, test, type Page } from "@playwright/test";
import { ACCOUNTS, expectNoHorizontalScroll, loginAs } from "./helpers";

const SHOTS = "docs/screenshots/harness";
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });

test.describe.configure({ mode: "serial" });
test.skip(!!process.env.E2E_BASE_URL, "local demo data only");

async function open(page: Page) {
  await page.goto("/harness");
  await expect(page.getByRole("heading", { name: "Workspace", level: 1 })).toBeVisible();
}
async function startWeekly(page: Page, questions = "12") {
  const card = page.locator('[data-skill="weekly_test"]');
  await card.getByTestId("harness-skill-open").click();
  await card.getByLabel("Number of questions").fill(questions);
  await card.getByTestId("harness-skill-start").click();
  await expect(page.getByTestId("harness-run")).toBeVisible();
}
async function untilConfirm(page: Page) {
  await expect(page.getByTestId("harness-confirm")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("harness-status")).toHaveText("Needs you");
}

test.describe("desktop", () => {
  test("owner starts the weekly test, watches the steps, confirms, and sees the result", async ({ page }) => {
    await loginAs(page, ACCOUNTS.owner);
    await open(page);
    await expect(page.getByTestId("harness-skill")).toHaveCount(3);
    await expect(page.getByTestId("harness-empty-run")).toBeVisible();
    await shot(page, "09-desktop-launcher");

    await startWeekly(page, "12");
    // The plan is on screen at once, then steps move through their states.
    await expect(page.getByTestId("harness-step")).toHaveCount(4);
    await expect(page.locator('[data-step="gather"]')).toHaveAttribute("data-state", /running|done/, { timeout: 30_000 });
    await expect(page.getByTestId("harness-live")).not.toHaveText("");
    await shot(page, "09-desktop-running");

    await untilConfirm(page);
    const card = page.getByTestId("harness-confirm");
    await expect(card).toContainText("This will change");
    await expect(card).toContainText("Create draft test");
    await expect(card).toContainText("Weekly Maths test");
    await expect(card).toContainText("Questions");
    await expect(card).toContainText("12 (mixed difficulty)");
    await expect(card).toContainText("Visible to students");
    // No tainted-confirm checkbox exists (Codex C-02).
    await expect(card.getByRole("checkbox")).toHaveCount(0);
    await shot(page, "09-desktop-confirm");

    await page.getByTestId("harness-confirm-yes").click();
    const result = page.getByTestId("harness-result");
    await expect(result).toBeVisible({ timeout: 45_000 });
    await expect(result).toHaveAttribute("data-kind", "completed");
    await expect(page.getByTestId("harness-status")).toHaveText("Done");
    await expect(page.getByTestId("harness-notes")).toContainText("Saved the draft test with 12 questions");
    await expect(page.getByTestId("harness-confirm")).toHaveCount(0);
    await expect(page.locator('[data-testid="harness-step"][data-state="done"]')).toHaveCount(4);
    await shot(page, "09-desktop-result");

    // The run is in the recent list with its status.
    await expect(page.getByTestId("harness-run-row").first()).toContainText("Weekly test paper");
    await expect(page.getByTestId("harness-run-row").first()).toContainText("Done");
  });

  test("a read-only skill (Needs attention) runs to a result with no confirm", async ({ page }) => {
    await loginAs(page, ACCOUNTS.owner);
    await open(page);
    const card = page.locator('[data-skill="needs_attention"]');
    await card.getByTestId("harness-skill-open").click();
    await card.getByTestId("harness-skill-start").click();
    await expect(page.getByTestId("harness-result")).toBeVisible({ timeout: 45_000 });
    await expect(page.getByTestId("harness-notes")).toContainText("admission requests");
    await expect(page.getByTestId("harness-confirm")).toHaveCount(0);
  });

  test("cancel works at the Confirm card and nothing is saved", async ({ page }) => {
    await loginAs(page, ACCOUNTS.owner);
    await open(page);
    await startWeekly(page, "8");
    await untilConfirm(page);
    await page.getByTestId("harness-cancel").click();
    await expect(page.getByTestId("harness-result")).toHaveAttribute("data-kind", "cancelled", { timeout: 20_000 });
    await expect(page.getByTestId("harness-status")).toHaveText("Cancelled");
    await expect(page.getByTestId("harness-confirm")).toHaveCount(0);
    await expect(page.getByTestId("harness-notes")).not.toContainText("Saved the draft test");
    await expect(page.getByTestId("harness-cancel")).toHaveCount(0);
  });

  test("a teacher sees the test skill and no fee or owner skill, and a hand-sent fee plan is denied", async ({ page }) => {
    await loginAs(page, ACCOUNTS.teacher);
    await open(page);
    await expect(page.getByTestId("harness-skill")).toHaveCount(1);
    await expect(page.getByText("Weekly test paper")).toBeVisible();
    await expect(page.getByText("Fee and attendance report")).toHaveCount(0);
    await expect(page.getByText("Needs attention")).toHaveCount(0);
    await shot(page, "09-desktop-teacher");

    // Even a plan posted by hand cannot run a fee step for a teacher: the step itself checks the permission.
    const started = await page.request.post("/api/harness/runs", { data: { actor: { purpose: "skill:fee_attendance_report" }, plan: [{ id: "fees", name: "demo.fee_attendance_report.fees", title: "Add up fees" }] } });
    expect(started.status()).toBe(201);
    const { runId } = await started.json();
    const adv = await page.request.post(`/api/harness/runs/${runId}/advance`);
    expect((await adv.json()).status).toBe("denied");
  });

  test("keyboard focus is visible on the skill button", async ({ page }) => {
    await loginAs(page, ACCOUNTS.owner);
    await open(page);
    const btn = page.locator('[data-skill="weekly_test"]').getByTestId("harness-skill-open");
    await btn.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(btn).toBeFocused();
    const outline = await btn.evaluate((el) => {
      const s = getComputedStyle(el);
      return { style: s.outlineStyle, width: parseFloat(s.outlineWidth) };
    });
    expect(outline.style).not.toBe("none");
    expect(outline.width).toBeGreaterThan(0);
  });

  test("kill switch: banner shows, starting is blocked in the page and refused by the server", async ({ page }) => {
    await loginAs(page, ACCOUNTS.owner);
    await open(page);
    const on = await page.request.post("/api/harness/runs/gate", { data: { engaged: true, reason: "e2e check" } });
    expect(on.ok()).toBe(true);
    try {
      await page.reload();
      await expect(page.getByTestId("harness-gate-banner")).toContainText("emergency stop is on");
      await expect(page.locator('[data-skill="weekly_test"]').getByTestId("harness-skill-open")).toBeDisabled();
      await shot(page, "09-desktop-killswitch");
      const refused = await page.request.post("/api/harness/runs", { data: { actor: { purpose: "skill:needs_attention" }, plan: [{ id: "scan", name: "demo.needs_attention.scan", title: "Scan" }] } });
      expect(refused.status()).toBe(409);
    } finally {
      const off = await page.request.post("/api/harness/runs/gate", { data: { engaged: false, reason: "e2e done" } });
      expect(off.ok()).toBe(true);
    }
    await page.reload();
    await expect(page.getByTestId("harness-gate-banner")).toHaveCount(0);
  });

  test("an unreachable poll shows the offline notice and recovers", async ({ page }) => {
    await loginAs(page, ACCOUNTS.owner);
    await open(page);
    let down = true;
    await page.route("**/api/harness/runs/poll", (r) => (down ? r.abort("failed") : r.continue()));
    await startWeekly(page, "6");
    await expect(page.getByTestId("harness-offline")).toBeVisible({ timeout: 30_000 });
    await shot(page, "09-desktop-offline");
    down = false;
    await expect(page.getByTestId("harness-offline")).toHaveCount(0, { timeout: 60_000 });
    await untilConfirm(page);
    await page.getByTestId("harness-cancel").click();
    await expect(page.getByTestId("harness-result")).toBeVisible({ timeout: 20_000 });
  });
});

test.describe("mobile 390 px @mobile", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("no horizontal overflow on the launcher, the running view, the Confirm card or the result", async ({ page }) => {
    await loginAs(page, ACCOUNTS.owner);
    await open(page);
    await expectNoHorizontalScroll(page);
    await shot(page, "09-mobile-launcher");

    const card = page.locator('[data-skill="fee_attendance_report"]');
    await card.getByTestId("harness-skill-open").click();
    await expectNoHorizontalScroll(page);
    await card.getByRole("button", { name: "Close" }).click();

    await startWeekly(page, "20");
    // On a phone the run takes the screen; "All skills" returns to the lists.
    await expect(page.getByTestId("harness-back")).toBeVisible();
    await expectNoHorizontalScroll(page);
    await shot(page, "09-mobile-running");

    await untilConfirm(page);
    await expectNoHorizontalScroll(page);
    await expect(page.getByTestId("harness-confirm-yes")).toBeVisible();
    await shot(page, "09-mobile-confirm");

    await page.getByTestId("harness-confirm-yes").click();
    await expect(page.getByTestId("harness-result")).toBeVisible({ timeout: 45_000 });
    await expectNoHorizontalScroll(page);
    await shot(page, "09-mobile-result");

    await page.getByTestId("harness-back").click();
    await expect(page.getByTestId("harness-runs")).toBeVisible();
    await expectNoHorizontalScroll(page);
  });
});
