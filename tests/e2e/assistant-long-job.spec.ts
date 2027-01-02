import { expect, test, type Page } from "@playwright/test";
import { ACCOUNTS, loginAs } from "./helpers";

// Start local Next as for assistant-screen.spec.ts. CHAT_SHOTS keeps the pictures.
const job = (page: Page) => page.getByTestId("assistant-job").last();
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const snap = async (page: Page, name: string) => {
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: (process.env.CHAT_SHOTS ?? test.info().outputDir) + "/" + name + ".png", animations: "disabled" });
};
async function ask(page: Page, message: string) {
  await expect(page.getByText("Opening chat…")).toHaveCount(0);
  if (await button(page, "New chat").isEnabled()) await button(page, "New chat").click();
  await page.getByTestId("assistant-input").fill(message);
  await page.getByTestId("assistant-send").click();
}

for (const width of [390, 1280]) test(`a long order at ${width} px: running, stopped, resumed, failed, finished`, async ({ page, baseURL }) => {
  test.skip(process.env.ASSISTANT_UI_E2E !== "1" || !baseURL?.startsWith("http://localhost:"), "Demo provider only");
  test.setTimeout(240_000);
  await page.setViewportSize({ width, height: width < 500 ? 844 : 800 });
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/ai");
  for (const label of ["AI assistant (chat)", "AI test-paper generator"]) {
    const toggle = button(page, "Switch on " + label);
    for (let i = await toggle.count(); i > 0; i--) {
      await toggle.first().click();
      await expect(toggle).toHaveCount(i - 1);
    }
  }
  await page.goto("/assistant");
  await expect(page.getByText("Connected", { exact: true }).first()).toBeVisible();

  await ask(page, "Make a 30 question long paper");
  await expect(job(page)).toContainText("of 30 questions", { timeout: 60_000 });
  await snap(page, width + "-running");
  await button(page, "Stop").click();
  await expect(job(page)).toHaveAttribute("data-status", "stopped");
  await snap(page, width + "-stopped");

  // Closing the page and coming back shows where it stands.
  await page.reload();
  await expect(job(page)).toHaveAttribute("data-status", "stopped", { timeout: 30_000 });
  await button(page, "Continue").click();
  await expect(job(page)).toContainText("Working on your order");
  await snap(page, width + "-resumed");
  await expect(job(page)).toHaveAttribute("data-status", "done", { timeout: 150_000 });
  await expect(job(page)).toContainText("30 of 30 questions");
  await snap(page, width + "-finished");

  await ask(page, "Make a failing 10 question long paper");
  await expect(job(page)).toHaveAttribute("data-status", "waiting", { timeout: 90_000 });
  await expect(button(page, "Continue")).toBeVisible({ timeout: 90_000 });
  await snap(page, width + "-failed");
  await button(page, "Continue").click();
  await expect(job(page)).toHaveAttribute("data-status", "done", { timeout: 150_000 });
});
