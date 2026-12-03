import { test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { ACCOUNTS, loginAs } from "./helpers";

/** R1 screenshots: SHOTS=1 npx playwright test r1-shots. Owner, teacher and student, desktop 1440 and phone 390, light and dark. */
test.skip(!process.env.SHOTS, "set SHOTS=1 to capture screenshots");
test.setTimeout(240_000);

const dir = "docs/screenshots/r1";
const PAGES: Record<string, { account: string; pages: [string, string][] }> = {
  owner: { account: ACCOUNTS.owner, pages: [["dashboard", "/dashboard"], ["students", "/students"], ["batches", "/batches"], ["fees", "/fees"], ["timetable", "/timetable"], ["imports", "/imports"]] },
  teacher: { account: ACCOUNTS.teacher, pages: [["portal", "/portal"], ["attendance", "/attendance"], ["timetable", "/timetable"], ["tests", "/tests"], ["inbox", "/inbox"], ["syllabus", "/syllabus"]] },
  student: { account: ACCOUNTS.student, pages: [["home", "/home"], ["learn", "/learn"], ["tests", "/learn/tests"], ["fees", "/learn/fees"], ["attendance", "/learn/attendance"], ["inbox", "/inbox"]] },
};

for (const [role, cfg] of Object.entries(PAGES)) {
  for (const [vp, size] of [["1440", { width: 1440, height: 900 }], ["390", { width: 390, height: 844 }]] as const) {
    for (const theme of ["light", "dark"] as const) {
      test(`${role} ${vp} ${theme}`, async ({ page, context }) => {
        mkdirSync(dir, { recursive: true });
        await context.addCookies([{ name: "gc_theme", value: theme, url: "http://localhost:3217" }]);
        await page.setViewportSize(size);
        await loginAs(page, cfg.account);
        for (const [name, path] of cfg.pages) {
          await page.goto(path);
          await page.waitForLoadState("networkidle");
          await page.waitForTimeout(700);
          await page.screenshot({ path: `${dir}/${role}-${name}-${vp}-${theme}.png`, fullPage: false });
        }
      });
    }
  }
}

test("login", async ({ page, context }) => {
  mkdirSync(dir, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await context.addCookies([{ name: "gc_theme", value: theme, url: "http://localhost:3217" }]);
    for (const [vp, size] of [["1440", { width: 1440, height: 900 }], ["390", { width: 390, height: 844 }]] as const) {
      await page.setViewportSize(size);
      await page.goto("/login");
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${dir}/login-${vp}-${theme}.png` });
    }
  }
});
