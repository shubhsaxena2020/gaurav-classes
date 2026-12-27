import { test, expect as baseExpect, type Page } from "@playwright/test";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { DEMO_PASSWORD, ACCOUNTS, expectNoHorizontalScroll } from "./helpers";

const shots = process.env.STORE_SHOTS;
const expect = baseExpect.configure({ timeout: shots ? 45000 : 15000 });
if (shots) {
  test.setTimeout(300000);
  test.use({ reducedMotion: "reduce", actionTimeout: 45000, navigationTimeout: 75000, viewport: { width: 1366, height: 768 } });
}
const gpu = ["--use-angle=d3d11","--enable-gpu","--ignore-gpu-blocklist","--enable-gpu-rasterization"];
if (process.env.PW_GPU) test.use({ channel: "chrome", launchOptions: { args: gpu } });

async function signIn(page: Page, phone: string, path: string) {
  await page.goto("/login?next=" + encodeURIComponent(path));
  await page.getByLabel("Mobile number or email").fill(phone);
  await page.getByLabel("Password").fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => url.pathname === path, { waitUntil: "commit", timeout: shots ? 110000 : 45000 });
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
  await page.evaluate(async () => {
    const transition = (document as Document & { activeViewTransition?: { finished: Promise<void> } }).activeViewTransition;
    if (transition) await transition.finished;
  });
  await page.screenshot({ path: join(shots, name + ".png"), caret: "initial" });
}

test("board and table, forty orders, date filters and one-tap fulfilment", async ({ page, baseURL }) => {
  test.skip(!shots || !process.env.STORE_TEST_40 || !baseURL || !["localhost","127.0.0.1"].includes(new URL(baseURL).hostname), "Local order fixture");
  await signIn(page, ACCOUNTS.adminGeeta, "/orders");
  await expect(page.getByTestId("order-count")).toHaveText("40 orders");
  await expect(page.locator(".order-card")).toHaveCount(40);
  const both = async (name:string) => {
    await capture(page,name+"-laptop");
    await page.setViewportSize({ width:390,height:844 });
    await capture(page,name+"-phone");
    await page.setViewportSize({ width:1366,height:768 });
  };
  await both("orders-board-40");
  await page.getByRole("link",{ name:"Table",exact:true }).click();
  await expect(page.locator("tbody tr")).toHaveCount(8);
  await both("orders-table-40");
  await page.getByLabel("Order date").fill("2020-01-01");
  await page.getByRole("button",{name:"Filter",exact:true}).click();
  await expect(page.getByTestId("order-count")).toHaveText("0 orders");
  await expect(page.getByText("No matching orders")).toBeVisible();
  await both("orders-table-0");
  await page.getByRole("link",{ name:"Board",exact:true }).click();
  await expect(page.locator('input[name="view"]')).toHaveValue("board");
  await expect(page.getByText("No matching orders")).toBeVisible();
  await both("orders-board-0");
  await page.getByRole("link",{name:"Clear filters"}).click();
  await expect(page.locator(".order-card")).toHaveCount(40);
  const paid = page.getByRole("region",{name:"Paid"});
  const number = await paid.locator(".order-card a").first().innerText();
  await paid.getByRole("button",{name:/Mark ready/}).first().click();
  await expect(page.getByRole("region",{name:"Ready"}).getByText(number)).toBeVisible();
});

test("shows the UPI QR only after reservation and submits the reference for that order @mobile", async ({ page, baseURL }) => {
  test.skip(!baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname), "Local demo only");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/store");
  await page.getByRole("button", { name: "Add SSC Speed Maths Workbook" }).click();
  await page.getByLabel("Full name").fill("Sample Buyer");
  await page.getByLabel("Phone", { exact: true }).fill(ACCOUNTS.student);
  test.skip(!(await page.locator('select[name="mode"] option[value="upi"]').count()), "This sample centre has no UPI ID");
  await page.locator('select[name="mode"]').selectOption("upi");
  const qr = page.getByRole("img", { name: "UPI payment QR" });
  await expect(qr).toHaveCount(0);
  await page.getByRole("button", { name: "Reserve and pay" }).click();
  await expect(qr).toBeVisible();
  await capture(page, "upi-reservation-phone");
  await expect(page.getByText(/Pay ₹249 and enter/)).toBeVisible();
  const number = (await page.getByRole("heading", { name: /Order GC-/ }).innerText()).slice(6);
  await page.getByLabel("UPI reference (UTR)").fill("SAMPLEONLY123");
  await page.getByRole("button", { name: "Submit reference" }).click();
  await expect(page.getByTestId("order-number")).toHaveText(number);
});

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
    await page.getByRole("button",{ name: "Centre items" }).click();
    await capture(page, "centre-items-phone");
    const bar = await page.getByRole("link",{ name: /View cart/ }).boundingBox();
    expect(bar!.width).toBe(390);
    expect(bar!.y + bar!.height).toBe(844);
    await page.setViewportSize({ width: 1366, height: 768 });
  }
  if (shots) await capture(page,"centre-items-laptop");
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
  const share = await page.getByRole("link", { name: /shared\/bill/ }).getAttribute("href");
  expect(share).toBeTruthy();
  const whatsapp = await page.getByRole("link", { name:"Open in WhatsApp" }).getAttribute("href");
  expect(new URL(whatsapp!).searchParams.get("text")).toContain(share);
  await page.context().clearCookies();
  const response = await page.goto(share!);
  const payload = await response!.text();
  expect(payload).not.toContain(ACCOUNTS.student);
  expect(payload).not.toContain("Demo Student");
  await expect(page.getByTestId("bill-paper")).toContainText("D•••");
  await expect(page.getByTestId("bill-paper")).toContainText(bill);
  await capture(page, "shared-bill-laptop");
  if (shots) {
    await page.setViewportSize({ width: 390, height: 844 });
    await capture(page, "shared-bill-phone");
    await page.setViewportSize({ width: 1366, height: 768 });
  }
  await signIn(page, ACCOUNTS.student, "/shop/orders");
  await expect(page.getByText(number, { exact: true })).toBeVisible();
  await expect(page.getByText(bill, { exact: false })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoHorizontalScroll(page);
  await capture(page,"my-orders-phone");
  await page.getByText(number, { exact: true }).locator("../..").getByRole("link", { name: "View bill" }).click();
  await expect(page.getByTestId("bill-paper")).toContainText(bill);
});

async function saveGstin(page: Page, value: string) {
  await page.goto("/centre");
  const field = page.locator('input[name="gstin"]');
  await field.fill(value);
  const saved = page.waitForResponse(r => r.url().includes("/centre") && r.request().method() === "POST");
  await page.getByRole("button",{name:"Save changes"}).click();
  const response = await saved;
  expect([200,303]).toContain(response.status());
  await response.finished();
  await page.goto("/bills");
  await expect(page.getByTestId("bill-paper")).toBeVisible();
  await expect(page.getByLabel("Apply GST per item")).toHaveCount(value ? 1 : 0);
}

test("duplicate bill uses today's catalogue rate and preserves the original", async ({ page, baseURL }) => {
  test.skip(!baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname), "Local demo only");
  await signIn(page, ACCOUNTS.adminGeeta, "/bills");
  await page.getByRole("button", { name: /Bank Data Interpretation/ }).click();
  await page.getByRole("button", { name: /Issue bill/ }).click();
  const duplicate = page.getByRole("link", { name: "Duplicate" });
  await expect(duplicate).toBeVisible();
  const original = page.url();
  async function price(value: string) {
    await page.goto("/products");
    await page.getByRole("row").filter({ hasText: "Bank Data Interpretation" }).getByRole("link", { name: "Edit" }).click();
    await page.getByLabel(/Selling price/).first().fill(value);
    await page.getByRole("button", { name: "Save product" }).click();
    await page.waitForURL("**/products");
  }
  await price("280");
  try {
    await page.goto(original);
    await expect(page.getByTestId("bill-paper")).toContainText("₹275");
    await duplicate.click();
    await expect(page.getByTestId("bill-line").locator("output").first()).toHaveText("₹280");
    await page.getByRole("button", { name: /Issue bill/ }).click();
    await expect(duplicate).toBeVisible();
    await expect(page.getByTestId("bill-paper")).toContainText("₹280");
  } finally {
    await price("275");
  }
});

const sampleGstin = "09DEMPC1234A1Z2";
test("keyboard bill, owner settings, live totals and paper sizes", async ({ page, baseURL }) => {
  test.skip(!shots || !baseURL || !["localhost","127.0.0.1"].includes(new URL(baseURL).hostname), "Local print evidence");
  await signIn(page, ACCOUNTS.owner, "/centre");
  await saveGstin(page,"");
  await expect(page.getByTestId("bill-paper").getByText("Bill",{exact:true})).toBeVisible();
  await capture(page,"bill-no-gst-laptop");
  await page.goto("/centre");
  await page.locator('input[name="gstin"]').fill("09DEMPC1234A1Z1");
  await page.getByRole("button",{name:"Save changes"}).click();
  await expect(page.getByText(/format and checksum/).first()).toBeVisible();
  await saveGstin(page,sampleGstin);
  await page.getByLabel("Find student").fill(ACCOUNTS.student);
  await expect(page.getByRole("button", { name: /Demo Student · 9000000021/ })).toBeVisible();
  await page.keyboard.press("Enter");
  const item = page.getByLabel("Add item · F2");
  await item.fill("Speed Maths");
  await item.press("Enter");
  await page.getByLabel("Qty").fill("2");
  await page.locator("summary").filter({hasText:/^More$/}).first().click();
  await page.getByLabel("Discount unit").selectOption("%");
  await page.getByLabel("Discount (%)",{exact:true}).fill("10");
  await page.getByLabel("Apply GST per item").check();
  await expect(page.getByLabel("HSN/SAC")).toHaveValue("4901");
  await expect(page.getByLabel("GST (%)")).toHaveValue("");
  await page.locator("summary").filter({hasText:/^More$/}).first().click();
  await item.fill("Sample service");
  await item.press("Enter");
  await page.getByLabel("Rate (₹)").fill("120");
  await page.locator("summary").filter({hasText:/^More$/}).last().click();
  await page.getByLabel("GST (%)").last().fill("5");
  await page.getByLabel("HSN/SAC").last().fill("9992");
  await page.getByLabel("Received (₹)").fill("150");
  await page.getByLabel("Round to nearest rupee").check();
  const paper = page.getByTestId("bill-paper");
  await expect(paper).toContainText("₹424");
  await expect(paper).toContainText("−₹49.80");
  await expect(paper).toContainText("CGST");
  await expect(paper).toContainText("SGST");
  await page.getByLabel("Place of supply").selectOption("07");
  await expect(paper).toContainText("IGST");
  await expect(paper).not.toContainText("CGST");
  await page.locator("summary").filter({hasText:/^More$/}).last().click();
  await page.setViewportSize({ width:1280,height:768 });
  const tops = await page.getByTestId("bill-line").first().evaluate(el => [...el.children].map(c => c.getBoundingClientRect().bottom));
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(2);
  await page.setViewportSize({ width:1366,height:768 });
  await capture(page, "bill-editor-laptop");
  await page.setViewportSize({ width:390,height:844 });
  await capture(page, "bill-editor-phone");
  await page.setViewportSize({ width:1366,height:768 });
  await item.focus();
  await page.keyboard.press("Control+Enter");
  await expect(page.getByRole("button", { name: "Print bill" })).toBeVisible();
  await expect(paper).toContainText("₹424");
  await expect(paper).toContainText("Tax invoice");
  await expect(paper).toContainText("IGST");
  await capture(page, "bill-laptop");
  await printSet(page,"");
  await page.setViewportSize({ width:390,height:844 });
  await capture(page, "bill-phone");
  await saveGstin(page,"");
});

async function printSet(page: Page, suffix: string) {
  for (const size of ["A4","A5","80 mm"]) {
    const button = page.getByRole("button", { name:size,exact:true });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed","true");
    await page.evaluate(async () => { await document.fonts.ready; });
    await page.pdf({ path:join(shots!,size.replace(" ","") + suffix + ".pdf"),preferCSSPageSize:true,printBackground:true });
  }
}

for (const count of [1,8,25]) {
  test("Chrome print with " + count + " lines", async ({ page,baseURL }) => {
    test.skip(!shots || !baseURL || !["localhost","127.0.0.1"].includes(new URL(baseURL).hostname), "Local print evidence");
    await signIn(page, ACCOUNTS.owner, "/bills");
    await saveGstin(page, sampleGstin);
    await page.getByLabel("Walk-in name").fill("Sample customer");
    await page.getByLabel("Apply GST per item").check();
    const item = page.getByLabel("Add item · F2");
    const exams = ["SSC","Bank","Police","Railway"];
    for (let i=1; i<=count; i++) {
      await item.fill("Set " + String(i).padStart(2,"0") + " · " + exams[i%4] + " practice pack");
      await item.press("Enter");
      await expect(page.getByLabel("Rate (₹)")).toHaveCount(i);
      await page.getByLabel("Rate (₹)").last().fill("120");
    }
    await page.locator("summary").filter({hasText:/^More$/}).first().click();
    await page.getByLabel("GST (%)").first().fill("5");
    await page.getByLabel("HSN/SAC").first().fill("9992");
    await page.getByLabel("Discount (₹)",{exact:true}).first().fill("10");
    await page.getByLabel("Received (₹)").fill("50");
    await item.focus();
    await page.keyboard.press("Control+Enter");
    await expect(page.getByRole("button",{name:"Print bill"})).toBeVisible();
    await expect(page.getByTestId("bill-paper").locator("tbody tr")).toHaveCount(count);
    await printSet(page,"-"+count);
    await saveGstin(page,"");
  });
}
