import { test, expect } from "@playwright/test";
import { ACCOUNTS, loginAs } from "./helpers";

test("phase A: students list is one page with Next, search narrows it, a tampered cursor shows page 1", async ({ page }) => {
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/students");
  const rows = page.locator("a[href^='/students/']").filter({ hasText: /\d{10}/ });
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeLessThanOrEqual(30);
  // The demo has about 50 students, so a second page exists and has different people on it.
  const first = await rows.first().innerText();
  await page.getByTestId("pager-next").click();
  await expect(page).toHaveURL(/after=/);
  await expect(rows.first()).toBeVisible();
  expect(await rows.first().innerText()).not.toBe(first);
  await page.getByRole("link", { name: "First page" }).click();
  await expect(rows.first()).toContainText(first.split("\n")[0]);
  // Search by name (and the pager disappears when everything fits on one page).
  await page.getByLabel("Search students").fill("Demo Pupil 07");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(rows).toHaveCount(1);
  await expect(page.getByTestId("pager")).toHaveCount(0);
  // A made-up cursor is ignored.
  const res = await page.goto("/students?after=%25%25garbage");
  expect(res?.status()).toBe(200);
  await expect(rows.first()).toBeVisible();
});

test("phase A: dues, payments and batches pages search and report totals for the whole filter", async ({ page }) => {
  await loginAs(page, ACCOUNTS.adminGeeta);
  await page.goto("/fees/dues");
  await expect(page.getByTestId("dues-total")).toContainText("₹");
  await page.getByLabel("Search dues").fill("Aarav");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByText("Aarav Demo Sharma").or(page.getByText("Nothing due"))).toBeVisible();
  await page.goto("/fees/payments");
  await expect(page.getByText(/\d+ receipts/)).toBeVisible();
  await page.goto("/batches");
  await page.getByLabel("Search batches").fill("Class 10");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByText("Class 10 Morning")).toBeVisible();
  await expect(page.getByText("Class 12 Science Evening")).toHaveCount(0);
});

test("phase A: a stale payment form (same token) records one payment and opens the original receipt", async ({ page }) => {
  test.skip((process.env.E2E_BASE_URL ?? "").includes("vercel.app"), "writes a payment: not repeatable on a deployed demo instance");
  await loginAs(page, ACCOUNTS.adminGeeta);
  await page.goto("/fees/collect?q=Aarav");
  await page.getByRole("link", { name: /Aarav Demo Sharma/ }).first().click();
  const token = await page.locator("input[name=formToken]").inputValue();
  const url = page.url();
  expect(token).toMatch(/^[0-9a-f-]{36}$/);
  await page.getByLabel(/Amount received/).fill("100");
  await page.getByRole("button", { name: /Record/ }).click();
  await expect(page.getByText("Payment recorded")).toBeVisible();
  const receipt = page.url().split("?")[0];
  // A new render of the form has a new token ...
  await page.goto(url);
  expect(await page.locator("input[name=formToken]").inputValue()).not.toBe(token);
  // ... and a form that still carries the old one (Back button, second tab, double tap) is answered with the first receipt.
  await page.getByLabel(/Amount received/).fill("100");
  await page.locator("input[name=formToken]").evaluate((el, t) => ((el as HTMLInputElement).value = t), token); // after the fill: React re-syncs the field on re-render
  await page.getByRole("button", { name: /Record/ }).click();
  await expect(page.getByText("Already recorded")).toBeVisible();
  expect(page.url().split("?")[0]).toBe(receipt);
});
