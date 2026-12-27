import { test, expect as baseExpect, type Page } from "@playwright/test";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { DEMO_PASSWORD, ACCOUNTS, expectNoHorizontalScroll } from "./helpers";

const shots = process.env.STORE_SHOTS;
const expect = baseExpect.configure({ timeout: shots ? 45000 : 15000 });
if (shots) {
  test.setTimeout(180000);
  test.use({ actionTimeout: 45000 });
}
const gpu = ["--use-angle=d3d11","--enable-gpu","--ignore-gpu-blocklist","--enable-gpu-rasterization"];
if (process.env.PW_GPU) test.use({ channel: "chrome", launchOptions: { args: gpu } });

async function signIn(page: Page, phone: string, path: string) {
  await page.goto("/login?next=" + encodeURIComponent(path));
  await page.getByLabel("Mobile number or email").fill(phone);
  await page.getByLabel("Password").fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => url.pathname === path, { timeout: 45000 });
}

async function capture(page: Page, name: string) {
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  await page.addStyleTag({ content: "nextjs-portal {display:none!important}" });
  await page.evaluate(async () => {
    window.scrollTo({ top: 0, behavior: "instant" });
    await document.fonts.ready;
  });
  await expectNoHorizontalScroll(page);
  const viewport = page.viewportSize()!;
  if (viewport.width < 600) {
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: viewport.width, height });
  }
  await page.screenshot({ path: join(shots, name + ".png"), fullPage: true });
  await page.setViewportSize(viewport);
}

test("public order, verified payment, printed bill and student history", async ({ page, baseURL }) => {
  test.skip(!baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname), "Local demo only");
  await page.goto("/store");
  const title = "SSC Speed Maths Workbook";
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await page.getByRole("button", { name: "Add " + title }).click();
  await page.getByLabel("Full name").fill("Demo Student");
  await page.getByLabel("Phone", { exact: true }).fill(ACCOUNTS.student);
  await page.getByLabel("Phone", { exact: true }).blur();
  await capture(page, "store-laptop");
  if (shots) {
    await page.setViewportSize({ width: 390, height: 844 });
    await capture(page, "store-phone");
    await page.setViewportSize({ width: 1440, height: 960 });
  }
  await page.getByRole("button", { name: "Place order" }).click();
  const number = await page.getByTestId("order-number").innerText();
  expect(number).toMatch(/^GC-/);
  await page.getByRole("button", { name: "Track order" }).click();
  await page.getByLabel("Order number").fill(number);
  await page.getByLabel("Phone", { exact: true }).fill(ACCOUNTS.student);
  await page.getByRole("button", { name: "Check status" }).click();
  await expect(page.getByRole("dialog")).toContainText("New");
  await signIn(page, ACCOUNTS.adminGeeta, "/orders");
  await capture(page, "orders-laptop");
  await page.getByRole("link", { name: number }).click();
  await page.getByRole("button", { name: /Demo Student · 9000000021/ }).click();
  await page.getByRole("button", { name: "Confirm payment" }).click();
  const invoice = page.getByRole("link", { name: /View bill B\// });
  const bill = (await invoice.innerText()).replace("View bill ", "");
  await invoice.click();
  await expect(page.getByTestId("bill-paper")).toContainText(title);
  await expect(page.getByTestId("bill-paper")).toContainText("Paid");
  await page.evaluate(() => { window.print = () => document.body.setAttribute("data-printed","yes"); });
  await page.getByRole("button", { name: "Print bill" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-printed","yes");
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  expect(pdf.length).toBeGreaterThan(5000);
  await page.context().clearCookies();
  await signIn(page, ACCOUNTS.student, "/shop/orders");
  await expect(page.getByText(number, { exact: true })).toBeVisible();
  await expect(page.getByText(bill, { exact: false })).toBeVisible();
  await page.setViewportSize({ width: 360, height: 800 });
  await expectNoHorizontalScroll(page);
  await capture(page,"my-orders-phone");
  await page.getByText(number, { exact: true }).locator("../..").getByRole("link", { name: "View bill" }).click();
  await expect(page.getByTestId("bill-paper")).toContainText(bill);
});

test("keyboard bill, live totals and paper sizes", async ({ page, baseURL }) => {
  test.skip(!shots || !baseURL || !["localhost","127.0.0.1"].includes(new URL(baseURL).hostname), "Local print evidence");
  await signIn(page, ACCOUNTS.adminGeeta, "/bills");
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.getByLabel("Find student").fill(ACCOUNTS.student);
  await expect(page.getByRole("button", { name: /Demo Student · 9000000021/ })).toBeVisible();
  await page.keyboard.press("Enter");
  const item = page.getByLabel("Add item · F2");
  await item.fill("Speed Maths");
  await item.press("Enter");
  await page.getByLabel("Qty").fill("2");
  await page.getByLabel("Discount unit").selectOption("%");
  await page.getByLabel("Discount", { exact: true }).fill("10");
  await item.fill("Police");
  await item.press("Enter");
  await page.getByLabel("Apply GST per item").check();
  await page.getByLabel("GST (%)").last().fill("5");
  await page.getByLabel("HSN/SAC").last().fill("4901");
  await page.getByLabel("Received (₹)").fill("150");
  await page.getByLabel("Round to nearest rupee").check();
  await expect(page.getByTestId("bill-paper")).toContainText("₹424");
  await capture(page, "bill-editor-laptop");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByRole("button", { name: "Print bill" })).toBeVisible();
  await expect(page.getByTestId("bill-paper")).toContainText("₹424");
  await capture(page, "bill-laptop");
  for (const size of ["A4","A5","80 mm"]) {
    await page.getByRole("button", { name: size, exact: true }).click();
    await expect(page.getByRole("button", { name: size, exact: true })).toHaveAttribute("aria-pressed","true");
    await page.pdf({ path: join(shots!, size.replace(" ","") + ".pdf"), preferCSSPageSize: true, printBackground: true });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(page, "bill-phone");
});
