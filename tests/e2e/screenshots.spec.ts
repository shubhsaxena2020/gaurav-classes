import { test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { ACCOUNTS, loginAs } from "./helpers";

/** Run with SHOTS=1. Against a deployed URL: E2E_BASE_URL=https://... SHOTS=1 npx playwright test screenshots */
test.skip(!process.env.SHOTS, "set SHOTS=1 to capture screenshots");

const dir = process.env.SHOTS_DIR ?? "docs/screenshots";

for (const [name, width, height] of [
  ["1280", 1280, 800],
  ["390", 390, 844],
] as const) {
  test(`dashboard screenshot at ${name}px`, async ({ page }) => {
    mkdirSync(dir, { recursive: true });
    await page.setViewportSize({ width, height });
    await loginAs(page, ACCOUNTS.owner);
    await page.goto("/dashboard");
    await page.getByRole("heading", { name: /Good day/ }).waitFor();
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${dir}/dashboard-${name}.png`, fullPage: false });
    if (name === "1280") {
      await page.goto("/staff");
      await page.getByText("Demo Teacher Maths").waitFor();
      await page.screenshot({ path: `${dir}/staff-1280.png` });
    }
  });
}

test("login screenshot at 1280px", async ({ page }) => {
  mkdirSync(dir, { recursive: true });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/login");
  await page.screenshot({ path: `${dir}/login-1280.png` });
});
