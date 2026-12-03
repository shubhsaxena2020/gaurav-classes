import { test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { ACCOUNTS, loginAs } from "./helpers";

/** R2 screenshots: SHOTS=1 npx playwright test r2-shots --project=desktop. The five dashboards, 1440 and 390, light and dark. */
test.skip(!process.env.SHOTS, "set SHOTS=1 to capture screenshots");
test.setTimeout(240_000);

const dir = "docs/screenshots/r2";
const WHO: [string, string, string][] = [
  ["owner", ACCOUNTS.owner, "/dashboard"],
  ["branch-admin", ACCOUNTS.adminGeeta, "/dashboard"],
  ["teacher", ACCOUNTS.teacher, "/portal"],
  ["student", ACCOUNTS.student, "/home"],
  ["parent", ACCOUNTS.parent, "/home"],
];

for (const [name, account, path] of WHO) {
  for (const [vp, size] of [["1440", { width: 1440, height: 900 }], ["390", { width: 390, height: 844 }]] as const) {
    for (const theme of ["light", "dark"] as const) {
      test(`${name} ${vp} ${theme}`, async ({ page, context }) => {
        mkdirSync(dir, { recursive: true });
        await context.addCookies([{ name: "gc_theme", value: theme, url: "http://localhost:3217" }]);
        await page.setViewportSize(size);
        await loginAs(page, account);
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        await page.waitForTimeout(1200);
        await page.screenshot({ path: `${dir}/${name}-${vp}-${theme}.png`, fullPage: true });
      });
    }
  }
}
