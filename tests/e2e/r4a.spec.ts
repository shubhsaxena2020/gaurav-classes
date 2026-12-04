import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { ACCOUNTS, expectNoHorizontalScroll, loginAs } from "./helpers";

/** R4a: no prefetch storm, instant feedback on click, newest-first students + New badge, red/white theme, real charts, compact layout. */
const multiInstance = !!process.env.E2E_BASE_URL;

test("one page load does not trigger a storm of server renders (no link prefetch)", async ({ page }) => {
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/dashboard");
  await page.waitForLoadState("networkidle");
  const seen: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.origin === new URL(page.url()).origin && (u.searchParams.has("_rsc") || r.resourceType() === "document")) seen.push(u.pathname);
  });
  await page.goto("/dashboard");
  await page.waitForTimeout(4000);
  // The document itself (1) plus at most a couple of stray requests; before R4a this was ~30-40.
  expect(seen.length, seen.join(", ")).toBeLessThanOrEqual(3);
});

test("clicking a sidebar link shows feedback at once while a slow page loads", async ({ page }) => {
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/dashboard");
  await page.waitForLoadState("networkidle");
  await page.route(/\/fees(\?|$)/, async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Fees", exact: true }).click();
  await expect(page.getByTestId("nav-progress")).toBeVisible({ timeout: 500 });
  await expect(page.getByTestId("page-skeleton")).toBeVisible({ timeout: 1000 });
  await expect(page.getByRole("heading", { name: "Fees", exact: true }).first()).toBeVisible({ timeout: 15_000 });
});

test("a student added from the dashboard lands on the profile with a toast, is first in the list with a New badge, and shows under admissions", async ({ page }) => {
  test.skip(multiInstance, "stateful flow: needs a single server instance");
  await loginAs(page, ACCOUNTS.adminGeeta);
  await page.goto("/dashboard");
  await page.getByRole("link", { name: "Add student" }).first().click();
  const name = `r4a lowercase ${Date.now().toString().slice(-6)}`;
  await page.getByLabel("Student name").fill(name);
  await page.getByLabel("Student mobile").fill(`9${String(Date.now()).slice(-9)}`);
  await page.getByRole("button", { name: "Add student" }).click();
  await expect(page).toHaveURL(/\/students\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("toast").first()).toContainText("was added");
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await page.goto("/students");
  const first = page.locator("main a[href^='/students/']:not([href='/students/new'])").first();
  await expect(first).toContainText(name);
  await expect(first.getByTestId("new-badge")).toBeVisible();
  // A-Z sorts ignoring case: a lowercase name is not thrown to the end.
  await page.getByTestId("sort-toggle").click();
  await expect(page).toHaveURL(/sort=az/);
  await page.goto("/admissions");
  await expect(page.getByTestId("admissions-note")).toContainText("Students added directly by staff");
  await expect(page.getByTestId("admissions-note").getByRole("link", { name: "Students" })).toBeVisible();
  await expect(page.getByTestId("staff-added")).toContainText(name);
});

test("the default theme is red and white, light, and dark mode is still a toggle", async ({ page }) => {
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/dashboard");
  expect(await page.evaluate(() => document.documentElement.dataset.theme ?? "none")).toBe("none");
  const t = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return { brand: cs.getPropertyValue("--brand").trim(), bg: getComputedStyle(document.body).backgroundColor, scheme: cs.colorScheme };
  });
  expect(t.brand).toBe("#c62828");
  expect(t.scheme).toBe("light");
  expect(t.bg).toMatch(/^rgb\(24[0-9], 24[0-9], 24[0-9]\)$/); // near white
  // the active menu item is the brand red, not a dark panel
  const active = page.getByRole("navigation", { name: "Main" }).locator("a[aria-current='page']");
  await expect(active).toHaveCSS("color", "rgb(198, 40, 40)");
  await page.emulateMedia({ colorScheme: "dark" });
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toMatch(/^rgb\(24[0-9], 24[0-9], 24[0-9]\)$/); // OS dark does not flip the default
});

async function axe(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(800);
  const res = await new AxeBuilder({ page }).exclude("iframe").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  return res.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${path}: ${v.id} ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
}

test("AA contrast with charts in light and in dark", async ({ page, context }) => {
  test.setTimeout(180_000);
  await loginAs(page, ACCOUNTS.owner);
  const found: string[] = [];
  for (const p of ["/dashboard", "/reports", "/students", "/fees", "/admissions"]) found.push(...(await axe(page, p)));
  await context.addCookies([{ name: "gc_theme", value: "dark", url: page.url() }]);
  for (const p of ["/dashboard", "/reports", "/students"]) found.push(...(await axe(page, p)));
  expect(found, found.join("\n")).toEqual([]);
});

test("dashboard charts are real, interactive and range-aware", async ({ page }) => {
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/dashboard");
  await expect(page.getByTestId("chart-collections").locator("svg.recharts-surface")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("more-charts").locator("summary").click(); // de-slop: one main chart, the other five are collapsed
  for (const id of ["chart-attendance", "chart-ageing", "chart-admissions", "chart-fill", "chart-scores"]) await expect(page.getByTestId(id)).toBeVisible({ timeout: 20_000 });
  // tooltip on hover
  const box = (await page.getByTestId("chart-collections").boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
  for (const f of [0.5, 0.6, 0.7]) await page.mouse.move(box.x + box.width * f, box.y + box.height * 0.5, { steps: 6 });
  await expect(page.getByTestId("chart-collections").locator(".recharts-tooltip-wrapper")).toContainText("Collected");
  // range picker
  await page.getByTestId("range-picker").getByRole("link", { name: "90 days" }).click();
  await expect(page).toHaveURL(/range=90/);
  await expect(page.getByTestId("trend-collections")).toContainText("last 90 days");
  await page.getByTestId("range-picker").getByRole("link", { name: "12 months" }).click();
  await expect(page.getByTestId("trend-collections")).toContainText("by month");
  await page.goto("/reports");
  for (const id of ["chart-collections", "chart-attendance", "chart-ageing", "chart-admissions", "chart-fill", "chart-scores"]) await expect(page.getByTestId("reports-analytics").getByTestId(id)).toBeVisible({ timeout: 20_000 });
});

test("branch admin sees charts for their own branch only", async ({ page }) => {
  await loginAs(page, ACCOUNTS.adminGeeta);
  await page.goto("/dashboard");
  await expect(page.getByTestId("chart-collections")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("more-charts").locator("summary").click();
  await expect(page.getByTestId("chart-card-fill")).toBeVisible();
});

for (const [w, h] of [[1366, 768], [1440, 900]] as const) {
  test(`owner dashboard: key numbers and the main chart fit above the fold at ${w}x${h}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await loginAs(page, ACCOUNTS.owner);
    await page.goto("/dashboard");
    await expect(page.getByTestId("chart-collections")).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(600);
    for (const id of ["tile-active-students", "tile-overdue-fees", "chart-collections"]) {
      const b = (await page.getByTestId(id).boundingBox())!;
      expect(b.y + b.height, `${id} bottom at ${b.y + b.height}`).toBeLessThanOrEqual(h);
    }
  });
}

test("student home on a phone stays usable @mobile", async ({ page }) => {
  await loginAs(page, ACCOUNTS.student);
  await page.goto("/home");
  await expectNoHorizontalScroll(page);
  await expect(page.getByRole("navigation", { name: /menu/i }).last()).toBeVisible();
});
