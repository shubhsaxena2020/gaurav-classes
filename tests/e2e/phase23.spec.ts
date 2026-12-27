import { test, expect } from "@playwright/test";
import { ACCOUNTS, loginAs } from "./helpers";

// Demo mode keeps data in memory per serverless instance, so write-then-read flows are only reliable on one instance.
const multiInstance = (process.env.E2E_BASE_URL ?? "").includes("vercel.app");
const GEETA_STUDENT_ID = "00000000-0000-4000-8000-000000000401";
const GEETA_BATCH_ID = "00000000-0000-4000-8000-000000000301";

test("phase 2 acceptance: create batch, request admission, approve, student appears enrolled", async ({ page, context }) => {
  test.skip(multiInstance, "stateful flow: needs a single server instance");
  await loginAs(page, ACCOUNTS.adminGeeta);
  await page.goto("/batches/new");
  await page.getByLabel("Programme").selectOption({ label: "Class 9-10 (Board foundation)" });
  await page.getByLabel("Batch name").fill("E2E Class 9 Evening");
  await page.getByLabel("Timing").fill("Mon-Fri 5 PM");
  await page.getByLabel("Seats").fill("25");
  await page.getByRole("button", { name: "Create batch" }).click();
  await expect(page.getByRole("heading", { name: "E2E Class 9 Evening" })).toBeVisible();
  await context.clearCookies();

  // The public form, as a parent would see it (no sign-in).
  await page.goto("/register");
  await page.getByLabel("Batch (optional)").selectOption({ label: "E2E Class 9 Evening (Class 9-10 (Board foundation), Mon-Fri 5 PM)" });
  await page.getByLabel("Student name").fill("E2E Pooja Demo");
  await page.getByLabel("Student mobile").fill("9000007001");
  await page.getByText("Guardian and other details (optional)").click();
  await page.getByLabel("Guardian name").fill("E2E Guardian");
  await page.getByRole("button", { name: "Request admission" }).click();
  await expect(page.getByText("Request received")).toBeVisible();

  await loginAs(page, ACCOUNTS.adminGeeta);
  await page.goto("/admissions");
  const card = page.locator("li", { hasText: "E2E Pooja Demo" });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Approve and enrol" }).click();
  // The request leaves the inbox and shows up under "Recently handled" as approved.
  await expect(page.locator("li", { hasText: "E2E Pooja Demo" })).toHaveCount(0);
  await expect(page.getByText("Recently handled")).toBeVisible();
  await expect(page.getByText("E2E Pooja Demo").locator("..").getByText("approved")).toBeVisible();

  await page.goto("/students?q=E2E%20Pooja");
  await expect(page.getByRole("link", { name: /E2E Pooja Demo/ })).toBeVisible();
  await expect(page.getByText("1 batch")).toBeVisible();
  await page.getByRole("link", { name: /E2E Pooja Demo/ }).click();
  await expect(page.getByText("E2E Class 9 Evening")).toBeVisible();
});

test("duplicate phone number is warned about and can be confirmed", async ({ page }) => {
  test.skip(multiInstance, "stateful flow: needs a single server instance");
  await loginAs(page, ACCOUNTS.adminGeeta);
  await page.goto("/students/new");
  await page.getByLabel("Student name").fill("E2E Sibling Demo");
  await page.getByLabel("Student mobile").fill("9000001001"); // Aarav's number in the demo data
  await page.getByRole("button", { name: "Add student" }).click();
  await expect(page.getByText("This phone number is already on file")).toBeVisible();
  await expect(page.getByRole("link", { name: "Aarav Demo Sharma" })).toBeVisible();
  await page.getByRole("button", { name: "Save anyway" }).click();
  await expect(page.getByRole("heading", { name: "E2E Sibling Demo" })).toBeVisible();
});

test("front desk collects a fee, over-payment is stopped, receipt prints with a number", async ({ page }) => {
  test.skip(multiInstance, "stateful flow: needs a single server instance");
  await loginAs(page, ACCOUNTS.adminGeeta);
  await page.goto("/fees/collect?q=Diya");
  await page.getByRole("link", { name: /Diya Demo Verma/ }).click();
  await expect(page.getByRole("heading", { name: "Collect fee" })).toBeVisible();
  const balanceText = await page.locator("p.text-4xl").innerText();
  const balance = Number(balanceText.replace(/[^\d]/g, ""));
  // Over-payment is blocked in the UI and by the server.
  await page.getByLabel("Amount received (Rs)").fill(String(balance + 1));
  await expect(page.getByText("That is more than the balance due")).toBeVisible();
  await expect(page.getByRole("button", { name: "Record payment" })).toBeDisabled();
  await page.getByLabel("Amount received (Rs)").fill("1500");
  await page.getByText("UPI", { exact: true }).click();
  await expect(page.getByRole("img", { name: /UPI QR code/ })).toBeVisible();
  await page.getByLabel("UTR / transaction id").fill("E2E123456");
  await page.getByRole("button", { name: /Record/ }).click();
  await expect(page.getByText("Payment recorded")).toBeVisible();
  await expect(page.getByRole("article", { name: /Receipt NF-/ })).toBeVisible();
  await expect(page.getByRole("article").getByText("E2E123456")).toBeVisible();
  await expect(page.getByRole("button", { name: "Print or save as PDF" })).toBeVisible();
});

test("dues list shows a total and filters to overdue", async ({ page }) => {
  await loginAs(page, ACCOUNTS.adminGeeta);
  await page.goto("/fees/dues");
  await expect(page.getByTestId("dues-total")).toContainText("₹");
  await expect(page.getByText("Aarav Demo Sharma")).toBeVisible();
  await page.goto("/fees/dues?overdue=1");
  await expect(page.getByTestId("dues-total")).toBeVisible();
});

test("daily cash close shows expected cash and can be closed", async ({ page }) => {
  test.skip(multiInstance, "stateful flow: needs a single server instance");
  await loginAs(page, ACCOUNTS.adminKalyanpur);
  await page.goto("/fees/close");
  await expect(page.getByText("Cash expected in drawer")).toBeVisible();
  await page.getByLabel("Cash counted in the drawer (Rs)").fill("0");
  await page.getByRole("button", { name: "Close the day" }).click();
  await expect(page.getByRole("heading", { name: "Day closed" })).toBeVisible();
  // R7: one centre means one cash drawer, so a closed day would refuse every later cash payment of the run: the owner reopens it.
  const octx = await page.context().browser()!.newContext({ baseURL: test.info().project.use.baseURL });
  const o = await octx.newPage();
  await loginAs(o, ACCOUNTS.owner);
  await o.goto("/fees/close");
  await o.getByLabel("Reopen this day (owner only)").selectOption("closed_by_mistake");
  await o.getByRole("button", { name: "Reopen day" }).click();
  await expect(o.getByRole("heading", { name: "Close this day" })).toBeVisible();
  await octx.close();
});

test("R7: both admin logins see the whole centre's students, batches and fee screens", async ({ page }) => {
  await loginAs(page, ACCOUNTS.adminKalyanpur);
  const student = await page.goto(`/students/${GEETA_STUDENT_ID}`);
  expect(student?.status()).toBe(200);
  const batch = await page.goto(`/batches/${GEETA_BATCH_ID}`);
  expect(batch?.status()).toBe(200);
  await page.goto("/students?q=Aarav");
  await expect(page.getByText("Aarav Demo Sharma").first()).toBeVisible();
  await page.goto("/fees/dues");
  await expect(page.getByText("Aarav Demo Sharma").first()).toBeVisible();
  await expect(page.getByText("Rohan Demo Mishra").first()).toBeVisible();
});

test("students and teachers cannot reach admissions, students or fees", async ({ page }) => {
  for (const who of [ACCOUNTS.student, ACCOUNTS.teacher]) {
    await page.context().clearCookies();
    await loginAs(page, who);
    for (const p of ["/students", "/batches", "/fees", "/fees/dues", "/admissions", "/programmes"]) {
      await page.goto(p);
      await expect(page).toHaveURL(/\/(portal|home)/);
    }
  }
});

test("only the super admin sees the programme editor", async ({ page }) => {
  await loginAs(page, ACCOUNTS.adminGeeta);
  await page.goto("/programmes");
  await expect(page.getByRole("heading", { name: "Programmes and subjects" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add programme" })).toHaveCount(0);
  await page.context().clearCookies();
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/programmes");
  await expect(page.getByRole("button", { name: "Add programme" })).toBeVisible();
});

test("fees and students screens have no horizontal scroll on a phone @mobile", async ({ page }) => {
  await loginAs(page, ACCOUNTS.adminGeeta);
  for (const path of ["/students", "/batches", "/fees", "/fees/dues", "/fees/payments", "/fees/plans", "/fees/close", "/admissions", "/fees/collect?q=Aarav", "/register"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${path} overflows horizontally`).toBeLessThanOrEqual(0);
  }
});
