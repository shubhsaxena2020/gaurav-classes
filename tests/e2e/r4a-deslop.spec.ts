import { expect, test } from "@playwright/test";
import { ACCOUNTS, loginAs } from "./helpers";

/** De-slop pass (R4a): every role's dashboard has no welcome banner or gradient, one primary call to action, a grouped sidebar and a role-aware Ctrl+K palette. */
const ROLES = [
  { name: "owner", who: ACCOUNTS.owner, path: "/dashboard", cta: "primary-cta" },
  { name: "branch admin", who: ACCOUNTS.adminGeeta, path: "/dashboard", cta: "primary-cta" },
  { name: "teacher", who: ACCOUNTS.teacher, path: "/portal", cta: "primary-cta" },
  { name: "student", who: ACCOUNTS.student, path: "/home", cta: "home-primary-cta" },
  { name: "parent", who: ACCOUNTS.parent, path: "/home", cta: "home-primary-cta" },
] as const;

for (const r of ROLES) {
  test(`${r.name} dashboard: no welcome banner, no gradients or glows, exactly one primary CTA`, async ({ page }) => {
    await loginAs(page, r.who);
    await page.goto(r.path);
    await page.waitForLoadState("networkidle");
    await expect(page.getByText(/Good day|Welcome back|Welcome,|Hello,|Here is what is happening|Here's what/i)).toHaveCount(0);
    await expect(page.getByTestId(r.cta)).toHaveCount(1);
    const bad = await page.evaluate(() => {
      const out: string[] = [];
      for (const el of document.querySelectorAll<HTMLElement>("main *, header *, aside *")) {
        const cs = getComputedStyle(el);
        if (cs.backgroundImage.includes("gradient")) out.push(`gradient on ${el.tagName}.${el.className}`);
        if (/rgba?\([^)]*\)\s+0px\s+\d+px\s+[1-9]\d*px/.test(cs.boxShadow) && !el.closest("[role=dialog],[data-radix-popper-content-wrapper]") && cs.position !== "fixed" && el.tagName !== "DIALOG") out.push(`blurred shadow on ${el.tagName}.${el.className}: ${cs.boxShadow}`);
      }
      return out;
    });
    expect(bad, bad.join("\n")).toEqual([]);
  });
}

test("owner dashboard: at most four KPI cards, the Collect fees CTA shows the overdue amount on hover", async ({ page }) => {
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/dashboard");
  await expect(page.getByTestId("tile-overdue-fees")).toBeVisible();
  expect(await page.locator('[data-testid^="tile-"]').count()).toBeLessThanOrEqual(4);
  const cta = page.getByTestId("primary-cta");
  await expect(cta).toHaveAccessibleName(/^Collect fees · ₹[\d,.]+[LCrk]*\s+overdue$/); // the stake streams in just after the page; the visible label is part of the name (WCAG 2.5.3)
  await expect(cta).not.toHaveAttribute("title", /.+/);
  const stake = cta.getByTestId("primary-cta-stake");
  expect((await stake.boundingBox())!.width).toBeLessThanOrEqual(1); // clipped at rest
  await cta.hover();
  await expect.poll(async () => (await stake.boundingBox())!.width).toBeGreaterThan(20);
  await expect(cta).toContainText(/Collect fees\s*·\s*₹[\d,.]+[LCrk]*\s+overdue/);
  await page.mouse.move(0, 0);
  await cta.focus();
  await expect.poll(async () => (await stake.boundingBox())!.width).toBeGreaterThan(20);
  // phones: no hover, so the stake is a visible caption under the button
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("primary-cta-caption")).toBeVisible();
  await expect(page.getByTestId("primary-cta-caption")).toContainText(/overdue/);
  await page.setViewportSize({ width: 1440, height: 900 });
  // the secondary actions are quiet outlined buttons, the primary is the only filled one
  await expect(page.getByTestId("action-bar").getByRole("link")).toHaveCount(3);
  await expect(page.getByTestId("needs-attention").getByRole("link").first()).toBeVisible();
  await expect(page.getByTestId("quick-links")).toBeVisible();
  // secondary sections are collapsed by default
  for (const id of ["more-charts", "branches-compared"]) await expect(page.getByTestId(id)).not.toHaveAttribute("open", "");
});

test("sidebar: grouped with section labels, rarely used pages under More (n), Settings and Help pinned", async ({ page }) => {
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/dashboard");
  const nav = page.getByRole("navigation", { name: "Main" });
  for (const g of ["Overview", "Academics", "Money", "People"]) await expect(nav.getByText(g, { exact: true })).toBeVisible();
  await expect(nav.getByText(/^More \(\d+\)$/)).toBeVisible();
  await expect(nav.getByRole("link", { name: "Audit log" })).toBeHidden();
  await nav.getByText(/^More \(\d+\)$/).click();
  await expect(nav.getByRole("link", { name: "Audit log" })).toBeVisible();
  await expect(page.getByTestId("nav-settings")).toBeVisible();
  await expect(page.getByTestId("nav-help")).toBeVisible();
});

test("command palette: Enter runs the primary quick action, N makes a new student, and it respects the role", async ({ page }) => {
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/dashboard");
  await page.waitForLoadState("networkidle");
  await page.keyboard.press("Control+k");
  await expect(page.getByText("Quick actions", { exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: /Collect fees/ })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/fees\/collect/);
  await page.keyboard.press("Control+k");
  await page.keyboard.press("n");
  await expect(page).toHaveURL(/\/students\/new/);
  // a teacher gets her own actions and no fee collection
  await page.context().clearCookies();
  await loginAs(page, ACCOUNTS.teacher);
  await page.goto("/portal");
  await page.waitForLoadState("networkidle");
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("option", { name: /Mark attendance/ }).first()).toBeVisible();
  await expect(page.getByRole("option", { name: /Collect fees/ })).toHaveCount(0);
  await expect(page.getByRole("option", { name: /New student/ })).toHaveCount(0);
});
