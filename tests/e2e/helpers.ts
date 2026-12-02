import { expect, type Page } from "@playwright/test";

export const DEMO_PASSWORD = "Demo@1234";
export const ACCOUNTS = {
  owner: "9000000001",
  adminGeeta: "9000000002",
  adminKalyanpur: "9000000003",
  teacher: "9000000011",
  student: "9000000021",
  parent: "9000000031",
} as const;

export async function login(page: Page, identifier: string, password = DEMO_PASSWORD) {
  await page.goto("/login");
  await page.getByLabel("Mobile number or email").fill(identifier);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

export async function loginAs(page: Page, identifier: string) {
  await login(page, identifier);
  await expect(page).not.toHaveURL(/\/login/);
}
