/**
 * WP-10 runs board. Local only: needs `next dev -p 3210` started with HARNESS_ENABLED=1 HARNESS_BOARD_FIXTURE=1 and no DATABASE_URL
 * (in-memory demo database), and H10_E2E=1 for this run. Screenshots go to docs/harness/screens-wp10/.
 */
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { ACCOUNTS, expectNoHorizontalScroll, loginAs } from "./helpers";

const SHOTS = "docs/harness/screens-wp10";
test.skip(process.env.H10_E2E !== "1" || !/^http:\/\/localhost:/.test(process.env.E2E_BASE_URL ?? "http://localhost:"), "local only: set H10_E2E=1 (E2E_BASE_URL may point at your own localhost dev server)");

async function board(page: Page, path: string) {
  await loginAs(page, ACCOUNTS.owner);
  await page.goto(path);
  await expect(page.getByRole("heading", { name: "Runs board", level: 1 })).toBeVisible();
}

for (const [name, size] of [["1280", { width: 1280, height: 900 }], ["390", { width: 390, height: 844 }]] as const) {
  test(`fixture board at ${name}px`, async ({ page }) => {
    await page.setViewportSize(size);
    await board(page, "/harness/runs/fixture");
    await expect(page.getByTestId("board-count-queued")).toContainText("1");
    await expect(page.getByTestId("board-count-running")).toContainText("1");
    await expect(page.getByTestId("board-count-needs_you")).toContainText("2");
    await expect(page.getByTestId("board-count-done")).toContainText("3");
    await expectNoHorizontalScroll(page);
    // Keyboard: the first run link is reachable by Tab and shows a visible focus ring.
    await page.keyboard.press("Tab");
    for (let i = 0; i < 40 && !(await page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "board-run")); i++) await page.keyboard.press("Tab");
    await expect(page.locator('[data-testid="board-run"]:focus-visible')).toHaveCount(1);
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/runs-board-fixture-${name}.png`, fullPage: true });
  });

  test(`real board (no runs yet) at ${name}px`, async ({ page }) => {
    await page.setViewportSize(size);
    await board(page, "/harness/runs");
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: `${SHOTS}/runs-board-real-${name}.png`, fullPage: true });
  });
}


