import { expect, test, type Page } from "@playwright/test";
import { ACCOUNTS, DEMO_PASSWORD, expectNoHorizontalScroll } from "./helpers";
import { examId } from "../../src/db/exam-config";

test.skip(process.env.DEMO_DATASET !== "exam", "Requires the fictional exam dataset");
test.use({ channel: "chrome", reducedMotion: "reduce", launchOptions: { args: ["--use-angle=d3d11","--enable-gpu","--ignore-gpu-blocklist","--enable-gpu-rasterization"] } });

async function enter(page: Page, phone: string, route: string) {
  await page.goto("/login?next=" + encodeURIComponent(route));
  await page.getByLabel("Mobile number or email").fill(phone);
  await page.getByLabel("Password").fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**" + route, { timeout: 55000 });
}

test("student saves a reviewed practice set on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await enter(page, ACCOUNTS.student, "/study");
  await page.getByRole("button", { name: "Ratio practice" }).click();
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByText("Private draft")).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: ".private/student.png", fullPage: true });
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page.getByText("Saved to your study shelf.")).toBeVisible();
  await page.reload();
  await expect(page.locator("summary").filter({ hasText: "Practice set" }).first()).toBeVisible();
});

test("owner filters, reviews and confirms a follow-up", async ({ page }) => {
  await enter(page, ACCOUNTS.owner, "/brief");
  await expect(page.getByRole("button", { name: /^Fees ·/ })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: ".private/owner.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: /^Fees ·/ }).click();
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: ".private/owner-phone.png" });
  await page.getByRole("button", { name: "Confirm", exact: true }).first().click();
  await expect(page.getByText("Sent to the selected inboxes.").first()).toBeVisible();
});

test("visitor checks a missing fact and reviews an admission", async ({ page }) => {
  await page.goto("/register");
  const panel = page.getByRole("region", { name: "Admissions assistant" });
  await panel.getByRole("textbox").fill("Fees for Bank?");
  await panel.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(panel.getByText("I will ask Gaurav Sir")).toBeVisible();
  await panel.getByRole("textbox").fill("Which course for bank exams?");
  await panel.getByRole("button", { name: "Ask", exact: true }).click();
  await panel.getByLabel("Student name").fill("Sample Visitor");
  await panel.getByLabel("Contact mobile").fill("9654321123");
  await panel.getByText("Review request").click();
  await expect(panel.getByText("Review admission request")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoHorizontalScroll(page);
  await panel.screenshot({ path: ".private/visitor.png" });
  await panel.getByText("Confirm", { exact: true }).click();
  await expect(panel.getByText(/has your request/)).toBeVisible();
});

test("teacher gets an editable draft after class", async ({ page }) => {
  await enter(page, ACCOUNTS.teacher, "/classes/" + examId(98001));
  await page.getByText("Draft class recap").click();
  await expect(page.getByLabel(/Teacher draft/)).toHaveValue(/5\. How/);
  await page.getByLabel(/Teacher draft/).scrollIntoViewIfNeeded();
  await page.screenshot({ path: ".private/teacher.png" });
});

test("parent sees released work and no owner controls", async ({ page }) => {
  await enter(page, ACCOUNTS.parent, "/study");
  await page.getByRole("button", { name: "How is my child doing?" }).click();
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByText(/rank [\s\S]*attendance/)).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: ".private/parent.png" });
  await page.goto("/brief");
  await expect(page).not.toHaveURL(/\/brief/);
});
