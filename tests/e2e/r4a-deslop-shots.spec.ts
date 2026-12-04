import { test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { ACCOUNTS, loginAs } from "./helpers";

/** De-slop before/after screenshots of every role's dashboard (demo data only): SHOTS=1 SHOTS_PHASE=before|after npx playwright test r4a-deslop-shots --project=desktop */
test.skip(!process.env.SHOTS, "set SHOTS=1 to capture screenshots");
test.setTimeout(240_000);
const dir = `docs/screenshots/r4a/${process.env.SHOTS_PHASE ?? "after"}`;

const ROLES = [
  { name: "owner", who: ACCOUNTS.owner, path: "/dashboard" },
  { name: "branch-admin", who: ACCOUNTS.adminGeeta, path: "/dashboard" },
  { name: "teacher", who: ACCOUNTS.teacher, path: "/portal" },
  { name: "student", who: ACCOUNTS.student, path: "/home" },
] as const;

for (const r of ROLES) {
  test(`${r.name} dashboard at 1440x900 and 390x844`, async ({ page }) => {
    mkdirSync(dir, { recursive: true });
    await loginAs(page, r.who);
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(r.path);
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(1800);
      await page.screenshot({ path: `${dir}/${r.name}-${w}.png`, fullPage: w === 390 });
    }
  });
}
