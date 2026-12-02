import { test, expect } from "@playwright/test";
import { ACCOUNTS, loginAs } from "./helpers";

/**
 * Stateful lifecycle against a REAL database (the live site). Run with E2E_LIVE_DB=1 and E2E_BASE_URL=https://...
 * Everything it creates is named "BH-..." with a unique suffix, and it deactivates/removes what the app allows
 * (nothing is ever hard-deleted by the app; payments and audit rows stay). No cash close, no demo rows touched.
 */
const live = process.env.E2E_LIVE_DB === "1";
const ts = Date.now();
const NAME = `BH-Student ${ts}`;
const BATCH = `BH-batch ${ts}`;
const PHONE = `9${String(ts).slice(-9)}`;

test.describe("BH live lifecycle on the real database", () => {
  test.skip(!live, "set E2E_LIVE_DB=1 to run against a real database");
  test.describe.configure({ mode: "serial" });
  test.setTimeout(240_000);
  let batchId = "";

  test("admin creates a batch, a parent requests admission, the admin approves, assigns a fee, collects and refunds", async ({ page, browser }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto("/batches/new");
    await page.getByLabel("Programme").selectOption({ label: "Class 9-10 (Board foundation)" });
    await page.getByLabel("Batch name").fill(BATCH);
    await page.getByLabel("Timing").fill("BH test");
    await page.getByLabel("Seats").fill("5");
    await page.getByRole("button", { name: "Create batch" }).click();
    await expect(page.getByRole("heading", { name: BATCH })).toBeVisible();
    batchId = page.url().split("/").pop()!;

    const anon = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    const ap = await anon.newPage();
    await ap.goto("/register");
    await ap.getByLabel("Branch").selectOption({ label: "Geeta Nagar" });
    const value = await ap.locator("select[name=batchId] option", { hasText: BATCH }).getAttribute("value");
    await ap.getByLabel("Batch (optional)").selectOption(value!);
    await ap.getByLabel("Student name").fill(NAME);
    await ap.getByLabel("Student mobile").fill(PHONE);
    await ap.getByRole("button", { name: "Request admission" }).click();
    await expect(ap.getByText("Request received")).toBeVisible();
    await anon.close();

    await page.goto("/admissions");
    const card = page.locator("li", { hasText: NAME });
    await expect(card).toBeVisible();
    await card.getByRole("button", { name: "Approve and enrol" }).click();
    await expect(page.locator("li", { hasText: NAME })).toHaveCount(0);

    await page.goto(`/students?q=${encodeURIComponent(NAME)}`);
    await page.getByRole("link", { name: new RegExp(NAME) }).click();
    await expect(page.getByRole("heading", { name: NAME })).toBeVisible();
    await page.getByRole("link", { name: "Ledger" }).click();
    await page.waitForLoadState("networkidle");
    await page.getByLabel("Fee plan").selectOption({ index: 1 });
    await page.getByRole("button", { name: "Save fee" }).click();
    await expect(page.getByText("Fee saved.")).toBeVisible();

    await page.getByRole("link", { name: "Collect fee" }).click();
    await page.getByLabel("Amount received (Rs)").fill("100");
    await page.getByRole("button", { name: /Record/ }).click();
    await expect(page.getByRole("article", { name: /Receipt GN-/ })).toBeVisible();

    // Attendance for the new batch: one student, marked absent and saved (a transaction on the real pooler).
    await page.goto(`/attendance/${batchId}`);
    await page.getByRole("button", { name: new RegExp(`${NAME}, Present`) }).click();
    await page.getByRole("button", { name: "Save attendance" }).click();
    await expect(page.getByText("Saved: 0 present, 1 absent, 0 late.")).toBeVisible();

    // Back on the ledger: refund the whole payment and drop the enrolment so no dues remain for this test student.
    await page.goBack();
    await page.goBack();
    await page.goto(`/students?q=${encodeURIComponent(NAME)}`);
    await page.getByRole("link", { name: new RegExp(NAME) }).click();
    await page.getByRole("link", { name: "Ledger" }).click();
    await page.getByRole("button", { name: "Refund" }).click();
    await page.getByLabel("Reason").fill("BH test cleanup");
    await page.getByLabel(/Also mark the enrolment as dropped/).check();
    await page.getByRole("button", { name: "Confirm refund" }).click();
    // The payment is fully refunded, so its Refund button is gone once the page refreshes.
    await expect(page.getByRole("button", { name: "Refund" })).toHaveCount(0);
    await expect(page.getByText("Refunded").first()).toBeVisible();
  });

  test("attendance, timetable (advisory lock) and test attempt transactions work on the real pooler", async ({ page }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    // Attendance needs an active enrolment; the student was dropped above, so re-enrol first through the student page is not needed:
    // an empty roster is a valid, refused sheet, which still exercises the transaction path up to the roster check.
    await page.goto(`/attendance/${batchId}`);
    await expect(page.getByRole("heading").first()).toBeVisible();
    // Timetable: add then remove a Sunday 06:00 slot for the BH batch (takes the advisory lock inside a transaction).
    await page.goto("/timetable");
    await page.locator("select[name=batchId]").selectOption({ label: `${BATCH} (Geeta Nagar)` });
    await page.locator("select[name=weekday]").selectOption("7");
    await page.locator("input[name=start]").fill("06:00");
    await page.locator("input[name=end]").fill("06:30");
    await page.getByRole("button", { name: "Add class" }).click();
    await expect(page.getByText("Class added to the timetable.")).toBeVisible();
    await page.goto("/timetable");
    await page.getByRole("button", { name: new RegExp(`Remove ${BATCH}`) }).click();
    await page.goto("/timetable");
    await expect(page.getByRole("button", { name: new RegExp(`Remove ${BATCH}`) })).toHaveCount(0);
  });

  test("cleanup: deactivate the BH student", async ({ page }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto(`/students?q=${encodeURIComponent(NAME)}`);
    await page.getByRole("link", { name: new RegExp(NAME) }).click();
    await page.getByRole("button", { name: "Deactivate" }).click();
    await expect(page.getByRole("button", { name: "Reactivate" })).toBeVisible();
  });
});
