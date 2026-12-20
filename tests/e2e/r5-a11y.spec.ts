import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { writeFileSync } from "node:fs";
import { ACCOUNTS, loginAs } from "./helpers";

/**
 * R5: accessibility audit of every page each role can reach (the dashboards were done in R4a).
 * Pages are discovered by crawling same-origin links from the role's landing page, so dynamic ids
 * (student, batch, test, receipt ...) never need to be hard-coded. One page per route pattern
 * (ids collapsed to :id) is audited, plus every static route from SEEDS in case no link leads there.
 * axe: WCAG 2.0/2.1/2.2 A and AA, serious and critical only.
 * R5_OUT=<file> writes the per-page findings as JSON (for the audit report).
 */

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const SKIP = /^\/(api|logout|login|register|_next)(\/|$)|\.(pdf|csv|png|jpg|ics|xlsx|zip)$|\/print$|\/open$|\/export$/;

const SEEDS: Record<string, string[]> = {
  owner: ["/dashboard", "/students", "/students/new", "/batches", "/batches/new", "/attendance", "/timetable", "/timetable/bulk", "/timetable/closures", "/tests", "/tests/new", "/tests/generator", "/tests/bank", "/tests/ai", "/homework", "/fees", "/fees/collect", "/fees/dues", "/fees/payments", "/fees/plans", "/fees/plans/new", "/fees/reminders", "/fees/close", "/reports", "/admissions", "/requests", "/announcements", "/announcements/whatsapp", "/inbox", "/inbox/alerts", "/staff", "/staff/new", "/ai", "/assistant", "/content", "/notes", "/documents", "/calendar", "/calendar/week", "/centre", "/audit", "/backup", "/system", "/imports", "/approvals", "/account", "/contacts", "/feedback", "/notices", "/notifications", "/programmes", "/progress", "/remarks", "/syllabus", "/wins"],
  admin: ["/dashboard", "/students", "/batches", "/attendance", "/timetable", "/tests", "/homework", "/fees", "/fees/collect", "/fees/dues", "/reports", "/admissions", "/requests", "/announcements", "/inbox", "/staff", "/ai", "/content", "/documents", "/calendar"],
  teacher: ["/dashboard", "/students", "/batches", "/attendance", "/timetable", "/tests", "/tests/new", "/tests/generator", "/homework", "/announcements", "/inbox", "/ai", "/content", "/notes", "/calendar", "/syllabus", "/requests"],
  student: ["/home", "/learn", "/learn/tests", "/learn/fees", "/learn/attendance", "/learn/notes", "/requests", "/inbox", "/calendar", "/documents", "/ai", "/assistant", "/statement"],
  parent: ["/home", "/parent/attendance", "/parent/fees", "/parent/results", "/requests", "/inbox", "/calendar", "/documents", "/ai", "/assistant", "/statement"],
};

const key = (p: string) => p.replace(/\/[0-9a-f]{8}-[0-9a-f-]{27}(?=\/|$)/gi, "/:id").replace(/\/\d+(?=\/|$)/g, "/:id");

async function audit(page: Page, path: string) {
  const res = await page.goto(path).catch(() => null);
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(500);
  const status = res?.status() ?? 0;
  const out = await new AxeBuilder({ page }).exclude("iframe").withTags(TAGS).analyze();
  const bad = out.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  return {
    status,
    final: new URL(page.url()).pathname,
    findings: bad.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.slice(0, 4).map((n) => ({ target: n.target.join(" "), summary: (n.failureSummary ?? "").split("\n").slice(1, 3).join(" ").slice(0, 160) })) })),
  };
}

async function links(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll("a[href]")].map((a) => { try { const u = new URL((a as HTMLAnchorElement).href); return u.origin === location.origin ? u.pathname : ""; } catch { return ""; } }).filter(Boolean),
  );
}

async function crawl(page: Page, role: string, start: string, limit = 90) {
  const seen = new Set<string>();
  const queue = [...new Set([start, ...SEEDS[role]])];
  const report: Record<string, Awaited<ReturnType<typeof audit>>> = {};
  while (queue.length && Object.keys(report).length < limit) {
    const p = queue.shift()!;
    const k = key(p);
    if (seen.has(k) || SKIP.test(p)) continue;
    seen.add(k);
    const r = await audit(page, p);
    report[p] = r;
    if (r.status === 404 && !SEEDS[role].includes(p)) continue;
    for (const l of await links(page)) if (!seen.has(key(l)) && !SKIP.test(l)) queue.push(l);
  }
  return report;
}

function flat(role: string, vp: string, report: Record<string, Awaited<ReturnType<typeof audit>>>) {
  const lines: string[] = [];
  for (const [p, r] of Object.entries(report)) for (const f of r.findings) lines.push(`[${role} ${vp}] ${p}: ${f.id} (${f.impact}) ${f.nodes.map((n) => n.target).join(" | ")}`);
  return lines;
}

function dump(name: string, data: unknown) {
  if (process.env.R5_OUT) writeFileSync(process.env.R5_OUT.replace(/\.json$/, `-${name}.json`), JSON.stringify(data, null, 1));
}

const ROLES: [string, string, string][] = [
  ["owner", ACCOUNTS.owner, "/dashboard"],
  ["admin", ACCOUNTS.adminGeeta, "/dashboard"],
  ["teacher", ACCOUNTS.teacher, "/dashboard"],
  ["student", ACCOUNTS.student, "/home"],
  ["parent", ACCOUNTS.parent, "/home"],
];

for (const [role, phone, start] of ROLES) {
  test(`axe 1440x900: ${role} pages`, async ({ page }) => {
    test.setTimeout(900_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAs(page, phone);
    const report = await crawl(page, role, start);
    dump(`${role}-1440`, report);
    expect(Object.keys(report).length, "crawl should reach many pages").toBeGreaterThan(8);
    const lines = flat(role, "1440", report);
    expect(lines, lines.join("\n")).toEqual([]);
  });
}

for (const role of ["student", "parent", "owner", "teacher"]) {
  test(`axe 390x844: ${role} pages`, async ({ page }) => {
    test.setTimeout(900_000);
    const [, phone, start] = ROLES.find((r) => r[0] === role)!;
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAs(page, phone);
    // phone-first roles get the whole crawl; staff roles a representative subset
    const report = await crawl(page, role, start, role === "student" || role === "parent" ? 60 : 14);
    dump(`${role}-390`, report);
    const lines = flat(role, "390", report);
    expect(lines, lines.join("\n")).toEqual([]);
  });
}

test("axe: login, public home, 404 (signed out)", async ({ page }) => {
  const lines: string[] = [];
  for (const vp of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(vp);
    for (const p of ["/login", "/", "/register", "/forbidden", "/no-such-page-r5"]) {
      const r = await audit(page, p);
      for (const f of r.findings) lines.push(`[${vp.width}] ${p}: ${f.id} ${f.nodes.map((n) => n.target).join(" | ")}`);
    }
  }
  expect(lines, lines.join("\n")).toEqual([]);
});

test("axe dark mode: representative pages", async ({ page, context }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAs(page, ACCOUNTS.owner);
  await context.addCookies([{ name: "gc_theme", value: "dark", url: page.url() }]);
  const lines: string[] = [];
  for (const p of ["/students", "/batches", "/attendance", "/fees/collect", "/tests", "/announcements", "/inbox", "/staff", "/account", "/ai", "/calendar", "/admissions"]) {
    const r = await audit(page, p);
    for (const f of r.findings) lines.push(`[dark] ${p}: ${f.id} ${f.nodes.map((n) => n.target).join(" | ")}`);
  }
  expect(lines, lines.join("\n")).toEqual([]);
});

// ---- interaction checks: what a static scan of the page never sees -------------------------------------------------------------

/**
 * Let every finite CSS animation finish first. Dashboard tiles rise in with `gc-rise` (360 ms plus a stagger delay up to 240 ms) and the dialog pops in;
 * axe computes contrast from the colours it sees, so scanning mid-fade (a slow CI runner reaches axe while a tile is still partly transparent) reports a
 * contrast failure that is not in the settled page. Infinite animations (skeleton pulse, spinners) are not waited for.
 */
async function settled(page: Page) {
  await page.evaluate(async () => {
    const running = () => document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity);
    // bounded: an animation that never settles (a long decorative one) must not hang the test
    await Promise.race([Promise.allSettled(running().map((a) => a.finished)), new Promise((r) => setTimeout(r, 4000))]);
  });
}

async function axeNow(page: Page, label: string) {
  await settled(page);
  const out = await new AxeBuilder({ page }).exclude("iframe").withTags(TAGS).analyze();
  return out.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${label}: ${v.id} ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
}

/** Focus is inside the open dialog, Tab/Shift+Tab never leave it, Escape closes it and focus returns to the opener. */
async function expectDialogBehaviour(page: Page, opener: ReturnType<Page["locator"]>, label: string) {
  const dlg = page.locator("dialog[open]");
  await expect(dlg, `${label}: dialog opens`).toBeVisible();
  // A native modal makes the page behind inert: Tab may reach the browser's own UI (activeElement = body) but never the page.
  const inside = () => page.evaluate(() => document.activeElement === document.body || !!document.activeElement?.closest("dialog[open]"));
  expect(await page.evaluate(() => !!document.activeElement?.closest("dialog[open]")), `${label}: focus moves into the dialog on open`).toBe(true);
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press("Tab");
    expect(await inside(), `${label}: Tab ${i + 1} stays in the dialog`).toBe(true);
  }
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Shift+Tab");
    expect(await inside(), `${label}: Shift+Tab stays in the dialog`).toBe(true);
  }
  const found = await axeNow(page, `${label} (open)`);
  await page.keyboard.press("Escape");
  await expect(dlg, `${label}: Escape closes`).toHaveCount(0);
  await expect(opener, `${label}: focus returns to the opener`).toBeFocused();
  return found;
}

test("dialogs trap and return focus: assistant (AI off), phone More menu, delete confirm", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/dashboard");
  const found: string[] = [];
  // the AI assistant panel; AI is off in this environment, so this is the off state
  const ai = page.getByRole("button", { name: /Open the AI assistant/ });
  await ai.focus();
  await page.keyboard.press("Enter");
  found.push(...(await expectDialogBehaviour(page, ai, "assistant")));
  // phone menu sheet
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/dashboard");
  const more = page.getByRole("button", { name: /^More/ }).first();
  await more.focus();
  await page.keyboard.press("Enter");
  found.push(...(await expectDialogBehaviour(page, more, "phone More sheet")));
  // a delete confirmation: the first "delete/remove" button on one of these pages
  await page.setViewportSize({ width: 1440, height: 900 });
  let tried = false;
  for (const p of ["/announcements", "/documents", "/homework", "/centre", "/fees/plans", "/contacts", "/content", "/notices"]) {
    await page.goto(p);
    const del = page.getByRole("button", { name: /^(delete|remove)/i }).first();
    if (!(await del.count())) continue;
    await del.focus();
    await page.keyboard.press("Enter");
    if (!(await page.locator("dialog[open]").count())) continue;
    tried = true;
    found.push(...(await expectDialogBehaviour(page, del, `confirm on ${p}`)));
    break;
  }
  expect(tried, "found a delete confirmation to exercise").toBe(true);
  expect(found, found.join("\n")).toEqual([]);
});

test("command palette (Ctrl+K) is a labelled, closable dialog", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/dashboard");
  await page.keyboard.press("Control+k");
  const pal = page.getByRole("dialog");
  await expect(pal.first()).toBeVisible();
  const found = await axeNow(page, "palette (open)");
  await page.keyboard.press("Escape");
  await expect(pal).toHaveCount(0);
  expect(found, found.join("\n")).toEqual([]);
});

test("login errors are announced, and form fields are labelled with errors announced", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/login");
  await page.getByLabel("Mobile number or email").fill("9000000001");
  await page.getByLabel("Password").fill("wrong-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert").filter({ hasText: /\S/ }).first()).toBeVisible();
  const found = await axeNow(page, "login with error");
  await loginAs(page, ACCOUNTS.owner);
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const p of ["/students/new", "/staff/new", "/batches/new", "/fees/plans/new", "/tests/new"]) {
    await page.goto(p);
    const form = page.locator("main form").first();
    if (!(await form.count())) continue;
    // submit empty: either the browser blocks it (required fields are flagged invalid) or the server answers with an announced error
    await form.getByRole("button", { name: /save|create|add|submit|next|continue/i }).last().click().catch(() => {});
    await page.waitForTimeout(800);
    const invalid = await page.locator("main form :invalid").count();
    const alerts = await page.getByRole("alert").filter({ hasText: /\S/ }).count();
    expect(invalid + alerts, `${p}: an empty submit is flagged (invalid=${invalid}, alert=${alerts})`).toBeGreaterThan(0);
    found.push(...(await axeNow(page, `${p} after empty submit`)));
  }
  expect(found, found.join("\n")).toEqual([]);
});

test("attendance sheet is keyboard-operable and announces the change", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAs(page, ACCOUNTS.teacher);
  await page.goto("/attendance");
  await page.waitForLoadState("networkidle").catch(() => {});
  const first = page.locator('a[href^="/attendance/"]').first();
  await first.click();
  const roster = page.getByTestId("roster");
  await expect(roster).toBeVisible();
  // the first row that is still "present" (earlier specs in a full run may have saved other marks); a fixed index, not a status filter, so it stays the same button
  const idx = await roster.locator("button[data-status]").evaluateAll((bs) => bs.findIndex((b) => (b as HTMLElement).dataset.status === "present"));
  const btn = roster.locator("button[data-status]").nth(idx);
  await expect(btn).toHaveAccessibleName(/\S+ Present\s*\.\s*Tap to change/);
  const before = await page.getByTestId("attendance-summary").innerText();
  await btn.focus();
  await page.keyboard.press("Space");
  await expect(btn).toHaveAttribute("data-status", "absent");
  await expect(page.getByTestId("attendance-summary")).not.toHaveText(before);
  await page.keyboard.press("Enter");
  await expect(btn).toHaveAttribute("data-status", "late");
  // the reason menu appears for a marked row and is reachable by Tab
  await page.keyboard.press("Tab");
  await expect(btn.locator("xpath=following-sibling::select")).toBeFocused();
  const found = await axeNow(page, "attendance sheet marked");
  expect(found, found.join("\n")).toEqual([]);
});

test("horizontally scrolling regions are keyboard focusable (1024 wide, owner)", async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1024, height: 768 });
  await loginAs(page, ACCOUNTS.owner);
  const bad: string[] = [];
  for (const p of ["/students", "/batches", "/fees/payments", "/fees/dues", "/fees/plans", "/reports", "/staff", "/tests", "/admissions", "/audit", "/attendance", "/timetable"]) {
    await page.goto(p);
    await page.waitForLoadState("networkidle").catch(() => {});
    const r = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("*")]
        .filter((e) => { const o = getComputedStyle(e).overflowX; return (o === "auto" || o === "scroll") && e.scrollWidth > e.clientWidth + 1 && !!e.offsetParent; })
        .filter((e) => e.tabIndex < 0 && !e.querySelector("a[href],button,input,select,textarea,[tabindex]:not([tabindex='-1'])"))
        .map((e) => e.className.toString().slice(0, 60)),
    );
    for (const c of r) bad.push(`${p}: ${c}`);
    bad.push(...(await axeNow(page, `${p} @1024`)));
  }
  expect(bad, bad.join("\n")).toEqual([]);
});
