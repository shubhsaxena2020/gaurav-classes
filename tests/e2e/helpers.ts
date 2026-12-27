import { expect, type Page } from "@playwright/test";

export const DEMO_PASSWORD = "Demo@1234";
export const ACCOUNTS = {
  owner: "9000000001",
  adminGeeta: "9000000002",
  adminKalyanpur: "9000000003",
  teacher: "9000000011",
  student: "9000000021",
  parent: "9000000031",
  parent2: "9000000032",
} as const;

// The local demo starts with a live board in Class 10 Morning. Only one room can run per batch.
export async function finishDemoBoard(page: Page) {
  if (!/^http:\/\/(localhost|127\.0\.0\.1):/.test(page.url())) return;
  const live = page.locator('main a[href="/classes/00000000-0000-4000-8000-000000026001"]').filter({ hasText: "Join class" });
  if (!(await live.count())) return;
  await live.click();
  await page.getByRole("button", { name: "End class", exact: true }).click();
  await page.getByRole("button", { name: "Finish class" }).click();
  await expect(page.getByText("Class ended", { exact: true })).toBeVisible();
  await page.goto("/classes");
}

export async function login(page: Page, identifier: string, password = DEMO_PASSWORD) {
  await page.goto("/login");
  await page.getByLabel("Mobile number or email").fill(identifier);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

export async function loginAs(page: Page, identifier: string) {
  await login(page, identifier, DEMO_PASSWORD);
  await expect(page).not.toHaveURL(/\/login/);
}

/** No horizontal scroll: nothing is wider than the viewport. */
export async function expectNoHorizontalScroll(page: Page) {
  const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, inner: window.innerWidth }));
  expect(w.doc, `document ${w.doc} px wider than the ${w.inner} px viewport`).toBeLessThanOrEqual(w.inner);
  expect(w.body, `body ${w.body} px wider than the ${w.inner} px viewport`).toBeLessThanOrEqual(w.inner);
}
