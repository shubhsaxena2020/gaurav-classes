import { expect, type Browser, type Page } from "@playwright/test";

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
export async function finishDemoBoard(page: Page, path = "/classes/00000000-0000-4000-8000-000000026001") {
  if (!/^http:\/\/(localhost|127\.0\.0\.1):/.test(page.url())) return;
  const live = page.locator(`main a[href="${path}"]`).filter({ hasText: "Join class" });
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

export async function signInWithoutScripts(browser: Browser, who: string) {
  const page = await browser.newPage();
  await loginAs(page, who);
  const storageState = await page.context().storageState();
  await page.close();
  return browser.newPage({ storageState, javaScriptEnabled: false });
}

export function weekClasses(page: Page, date: string, batch: string) {
  return page.getByTestId("week").locator(`tbody[data-date="${date}"] [data-status]`).filter({ hasText: batch });
}

export async function cancelForHoliday(page: Page, date: string, batch: string) {
  const lesson = weekClasses(page, date, batch);
  await expect(lesson).toBeVisible();
  await lesson.getByRole("button", { name: /^Change / }).click();
  const dialog = page.getByRole("dialog", { name: "Change class" });
  const cancel = dialog.locator("form").filter({ has: page.getByRole("button", { name: "Cancel this class" }) });
  await cancel.getByLabel("Reason").selectOption("holiday");
  await cancel.getByRole("button", { name: "Cancel this class" }).click();
  await expect(dialog).toBeHidden();
  await expect(lesson).toHaveAttribute("data-status", "cancelled");
  await expect(lesson).toContainText("Cancelled (Holiday)");
}

export async function openTimetableOption(page: Page, name: string) {
  await page.getByTestId("week-grid").getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("region", { name: "More timetable options" }).getByRole("link", { name, exact: true }).click();
}

/** No horizontal scroll: nothing is wider than the viewport. */
export async function expectNoHorizontalScroll(page: Page) {
  const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, inner: window.innerWidth }));
  expect(w.doc, `document ${w.doc} px wider than the ${w.inner} px viewport`).toBeLessThanOrEqual(w.inner);
  expect(w.body, `body ${w.body} px wider than the ${w.inner} px viewport`).toBeLessThanOrEqual(w.inner);
}
