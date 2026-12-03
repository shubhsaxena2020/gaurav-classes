import { test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { ACCOUNTS, loginAs } from "./helpers";

/** R3 screenshots: SHOTS=1 npx playwright test r3 r3z-shots --project=desktop (runs after r3.spec.ts so the screens have data). 1440 light and 390 dark. */
test.skip(!process.env.SHOTS, "set SHOTS=1 to capture screenshots");
test.setTimeout(300_000);

const dir = "docs/screenshots/r3";
const GN_STUDENT = "00000000-0000-4000-8000-000000000409";
const SHOTS: [string, string, string][] = [
  ["student-home", ACCOUNTS.student, "/home"],
  ["student-notices", ACCOUNTS.student, "/notices"],
  ["student-contacts", ACCOUNTS.student, "/contacts"],
  ["student-calendar", ACCOUNTS.student, "/calendar"],
  ["student-week", ACCOUNTS.student, "/calendar/week"],
  ["student-statement", ACCOUNTS.student, "/statement"],
  ["student-progress", ACCOUNTS.student, "/progress"],
  ["student-homework", ACCOUNTS.student, "/homework"],
  ["student-wins", ACCOUNTS.student, "/wins"],
  ["student-documents", ACCOUNTS.student, "/documents"],
  ["parent-progress", ACCOUNTS.parent, "/progress"],
  ["teacher-remarks", ACCOUNTS.teacher, "/remarks"],
  ["teacher-homework", ACCOUNTS.teacher, "/homework"],
  ["teacher-calendar", ACCOUNTS.teacher, "/calendar"],
  ["admin-contacts", ACCOUNTS.adminGeeta, "/contacts"],
  ["admin-wins", ACCOUNTS.adminGeeta, "/wins"],
  ["admin-documents", ACCOUNTS.adminGeeta, "/documents"],
  ["admin-calendar", ACCOUNTS.adminGeeta, "/calendar"],
  ["admin-statement", ACCOUNTS.adminGeeta, `/statement/${GN_STUDENT}`],
  ["admin-announcements", ACCOUNTS.adminGeeta, "/announcements"],
  ["owner-dashboard", ACCOUNTS.owner, "/dashboard"],
];

for (const [name, account, path] of SHOTS) {
  for (const [vp, size, theme] of [["1440", { width: 1440, height: 900 }, "light"], ["390", { width: 390, height: 844 }, "dark"]] as const) {
    test(`${name} ${vp} ${theme}`, async ({ page, context }) => {
      mkdirSync(dir, { recursive: true });
      await context.addCookies([{ name: "gc_theme", value: theme, url: "http://localhost:3217" }]);
      await page.setViewportSize(size);
      await loginAs(page, account);
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(900);
      await page.screenshot({ path: `${dir}/${name}-${vp}-${theme}.png`, fullPage: true });
    });
  }
}
