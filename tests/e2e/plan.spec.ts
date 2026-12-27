import { test, expect } from "@playwright/test";
import { ACCOUNTS, expectNoHorizontalScroll, login } from "./helpers";

test.use({ channel: "chrome", launchOptions: { args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"] } });

test("owner compares a conflicting draft after reload and chooses either answer", async ({ page, context }) => {
  await login(page, ACCOUNTS.owner);
  await page.waitForURL("**/dashboard");
  const other = await context.newPage();
  await page.goto("/plan");
  await other.goto("/plan");
  for (const choice of ["Use saved answer", "Save my draft"]) {
    const draft = "Local " + Date.now();
    const remote = "Remote " + Date.now();
    await page.route("**/api/plan", route => route.abort());
    await page.locator("#address").fill(draft);
    await expect(page.getByText(/Waiting for a connection/)).toBeVisible();
    await other.locator("#address").fill(remote);
    await expect(other.getByText("Changes saved")).toBeVisible();
    await page.unroute("**/api/plan");
    await page.reload();
    await expect(page.locator("#address")).toHaveValue(draft);
    await expect(page.getByRole("group", { name: /full address/ }).getByRole("alert")).toContainText(remote);
    await page.getByRole("button", { name: choice }).click();
    await expect(page.getByText("Changes saved")).toBeVisible();
    await other.reload();
    await expect(other.locator("#address")).toHaveValue(choice === "Save my draft" ? draft : remote);
  }
});

test("centre plan saves through a reload and reconnects without losing a note", async ({ page, context, baseURL }) => {
  test.skip(!baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname), "Local demo only");
  expect((await page.goto("/plan"))?.status()).toBe(404);
  expect((await page.request.post("/api/plan")).status()).toBe(404);
  await login(page, ACCOUNTS.adminGeeta);
  await page.waitForURL("**/dashboard");
  expect((await page.goto("/plan"))?.status()).toBe(404);
  expect((await page.request.post("/api/plan")).status()).toBe(404);
  await context.clearCookies();
  await login(page, ACCOUNTS.owner);
  await page.waitForURL("**/dashboard");
  await page.goto("/plan");
  const address = page.getByRole("textbox", { name: /^1\. What is the full address/ });
  await page.getByTitle("Daily dashboard", { exact: true }).press("ArrowRight");
  await expect(page.getByRole("heading", { name: "Centre details" })).toBeVisible();
  const text = "Sample location " + Date.now();
  const saved = page.waitForResponse(r => r.url().endsWith("/api/plan") && r.ok());
  await address.fill(text);
  await saved;
  await expect(page.getByText("Changes saved")).toBeVisible();
  await page.reload();
  await expect(address).toHaveValue(text);
  await expect(page.getByRole("group", { name: /full address/ }).getByText(/Saved by Demo Owner/)).toBeVisible();
  await address.clear();
  await expect(address).toHaveValue("");
  await context.setOffline(true);
  const note = page.getByRole("textbox", { name: /Note for What is the full address/ });
  const noteText = "Sample map check " + Date.now();
  await note.fill(noteText);
  await expect(page.getByText(/Waiting for a connection/)).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText("Changes saved")).toBeVisible();
  await page.reload();
  await expect(address).toHaveValue("");
  await expect(note).toHaveValue(noteText);
  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoHorizontalScroll(page);
  await page.getByTitle("Daily dashboard", { exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("link", { name: "Open it" })).toHaveAttribute("href", "/dashboard");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).not.toBeVisible();
});
