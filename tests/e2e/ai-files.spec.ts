import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { ACCOUNTS, loginAs } from "./helpers";

test("the assistant report button downloads a readable PDF", async ({ page }) => {
  test.skip(process.env.E2E_AI !== "scripted", "Uses the local scripted assistant");
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/ai");
  const off = page.getByRole("button", { name: "Switch on AI assistant (chat)" });
  for (let n = await off.count(); n > 0; n--) {
    await off.first().click();
    await expect(off).toHaveCount(n - 1);
  }
  await page.goto("/assistant");
  await page.getByTestId("assistant-input").fill("top 3 dues");
  await page.getByTestId("assistant-send").click();
  const report = page.getByRole("button", { name: "PDF", exact: true }).last();
  await expect(report).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent("download"), report.click()]);
  const bytes = await readFile(await download.path());
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThan(0);
});
