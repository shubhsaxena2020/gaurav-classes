import { expect, test, type Page } from "@playwright/test";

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

/** "en" (default, so the older English-text tests keep working), "hi", or "default" = leave the role default (Hindi for students and parents). */
export type Lang = "en" | "hi" | "default";

export async function setLang(page: Page, lang: Exclude<Lang, "default">) {
  const url = test.info().project.use.baseURL ?? "http://localhost:3217";
  await page.context().addCookies([{ name: "gc_lang", value: lang, url }]);
}

export async function login(page: Page, identifier: string, password = DEMO_PASSWORD, lang: Lang = "en") {
  if (lang !== "default") await setLang(page, lang);
  await page.goto("/login");
  const hi = lang === "hi";
  await page.getByLabel(hi ? "मोबाइल नंबर या ईमेल" : "Mobile number or email").fill(identifier);
  await page.getByLabel(hi ? "पासवर्ड" : "Password").fill(password);
  await page.getByRole("button", { name: hi ? "साइन इन करें" : "Sign in" }).click();
}

export async function loginAs(page: Page, identifier: string, lang: Lang = "en") {
  await login(page, identifier, DEMO_PASSWORD, lang);
  await expect(page).not.toHaveURL(/\/login/);
}

/** No horizontal scroll: nothing is wider than the viewport. */
export async function expectNoHorizontalScroll(page: Page) {
  const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, inner: window.innerWidth }));
  expect(w.doc, `document ${w.doc} px wider than the ${w.inner} px viewport`).toBeLessThanOrEqual(w.inner);
  expect(w.body, `body ${w.body} px wider than the ${w.inner} px viewport`).toBeLessThanOrEqual(w.inner);
}
