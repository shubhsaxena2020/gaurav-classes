import { expect, test, type Page } from "@playwright/test";
import { ACCOUNTS, DEMO_PASSWORD, expectNoHorizontalScroll, finishDemoBoard } from "./helpers";
import { makeDemoPdf } from "../../src/server/storage/pdf";

test.skip(!!process.env.E2E_BASE_URL && !/^http:\/\/(localhost|127\.0\.0\.1):/.test(process.env.E2E_BASE_URL), "Local demo only");
test.use({ viewport: { width: 1440, height: 900 }, ...(process.env.PW_GPU ? { channel: "chrome", launchOptions: {
  args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"],
} } : {}) });
const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const pdf = { name: "Fractions.pdf", mimeType: "application/pdf", buffer: makeDemoPdf("Fractions", ["1/2 + 1/4 = 3/4"]) };

async function signIn(page: Page, id: string, path: string) {
  await page.goto("/login?next=" + path, { waitUntil: "domcontentloaded" });
  await page.getByLabel("Mobile number or email").fill(id);
  await page.getByLabel("Password").fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click({ timeout: 45000 });
  await expect(page).toHaveURL(path, { timeout: 45000 });
  await expect(page.locator("main h1").first()).toBeVisible({ timeout: 30000 });
}

async function shot(page: Page, name: string) {
  await expectNoHorizontalScroll(page);
  if (process.env.STUDY_SHOTS) await page.screenshot({ path: process.env.STUDY_SHOTS + "/" + name + "-" + page.viewportSize()!.width + ".png",
    animations: "disabled", style: "nextjs-portal {display:none!important}" });
}

test("share a PDF and picture, recover a lost response and read on a phone", async ({ browser, page }) => {
  const student = await browser.newPage(phone);
  try {
    await signIn(page, ACCOUNTS.teacher, "/content");
    await expect(async () => {
      if (await page.getByRole("button", { name: "Add material" }).isVisible()) await page.getByRole("button", { name: "Add material" }).click();
      await expect(page.getByLabel("Choose files")).toBeAttached({ timeout: 2000 });
    }).toPass({ timeout: 20000 });
    await page.getByRole("combobox", { name: "Class", exact: true }).selectOption({ label: "Class 10 Morning" });
    await page.getByRole("combobox", { name: "Chapter", exact: true }).selectOption("");
    const chapter = "Practice " + Date.now().toString().slice(-6);
    await page.getByLabel("Subject", { exact: true }).fill("Maths");
    await page.getByLabel("New chapter name").fill(chapter);
    const png = await page.locator("main h1").first().screenshot();
    await page.getByLabel("Choose files").setInputFiles([pdf, { name: "Diagram.png", mimeType: "image/png", buffer: png }]);
    await expect(page.getByLabel("Title for Fractions.pdf")).toHaveValue("Fractions");
    await shot(page, "add-material");
    let interrupted = false;
    await page.route("**/api/content", async route => {
      if (interrupted) return route.continue();
      interrupted = true;
      const response = await route.fetch();
      expect(response.ok()).toBeTruthy();
      await route.abort("failed");
    });
    await page.getByRole("button", { name: "Share now" }).first().evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(page.getByText(/Shared with \d+ students? in Class 10 Morning/)).toBeVisible();
    await page.getByLabel("Search study material").fill(chapter);
    await expect(page.getByTestId("content-item")).toHaveCount(2);
    await shot(page, "shared");
    await signIn(student, ACCOUNTS.student, "/learn");
    await student.getByLabel("Search study material").fill(chapter);
    await expect(student.getByText("New", { exact: true })).toHaveCount(2);
    await shot(student, "library");
    await student.getByRole("link", { name: /Fractions/ }).first().click();
    await expect(student.locator("canvas")).toHaveAttribute("width", /\d{4}/, { timeout: 30000 });
    await expect(student.getByRole("link", { name: "Download" })).toBeVisible();
    await expect.poll(() => student.locator("canvas").evaluate((c: HTMLCanvasElement) =>
      c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 0 && v < 120))).toBe(true);
    await shot(student, "pdf");
    await student.goto("/learn");
    await expect(student.getByText(/Continue where you stopped/)).toBeVisible();
    await student.getByLabel("Search study material").fill(chapter);
    await student.getByRole("link", { name: /Diagram/ }).first().click();
    await expect.poll(() => student.getByRole("img", { name: "Diagram" }).evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  } finally { await student.close(); }
});

test("a Zoom join from Home opens the companion and marks the student present", async ({ browser, page }) => {
  const student = await browser.newPage(phone);
  try {
    await signIn(page, ACCOUNTS.teacher, "/classes");
    const batch = "Class 10 Morning";
    await finishDemoBoard(page);
    // The provider controls can be visible before React attaches their click handlers.
    await expect(async () => {
      await page.getByRole("button", { name: "Zoom", exact: true }).click();
      await expect(page.getByLabel("Paste the meeting link")).toBeVisible({ timeout: 1500 });
    }).toPass({ timeout: 20000 });
    await page.getByRole("combobox", { name: "Batch", exact: true }).selectOption({ label: batch });
    const title = "Speed maths " + Date.now().toString().slice(-5);
    await page.getByLabel("Class title").fill(title);
    const url = "https://us02web.zoom.us/j/83512345678?pwd=sample";
    await page.getByLabel("Paste the meeting link").fill("Join Zoom Meeting\n" + url + "\nMeeting ID: 835 1234 5678\nPasscode: 042010");
    await page.getByLabel("Use the same link every day").check();
    await shot(page, "zoom-setup");
    await page.getByRole("button", { name: "Start live class" }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible({ timeout: 30000 });
    await student.context().route("https://**.zoom.us/**", route => route.fulfill({ contentType: "text/html", body: "Test meeting" }));
    await signIn(student, ACCOUNTS.student, "/home");
    const join = student.getByRole("button", { name: "Join on Zoom" });
    await expect(join).toBeVisible();
    await shot(student, "home");
    const popup = student.context().waitForEvent("page");
    await join.click();
    const meeting = await popup;
    await expect(meeting).toHaveURL(url);
    await meeting.close();
    await student.bringToFront();
    await expect(student.getByRole("heading", { name: "Class companion" })).toBeVisible();
    await expect(student.getByText("042010", { exact: true })).toBeVisible();
    await expect(student.getByLabel("Live whiteboard")).toBeVisible();
    await expect(page.getByText(/1 joined/)).toBeVisible();
    await expect(student.getByRole("heading", { name: "Class companion" })).toBeInViewport();
    await shot(student, "companion");
    await page.getByRole("button", { name: /^People / }).click();
    await expect(page.getByText("Joined", { exact: true })).toBeVisible();
    await shot(page, "zoom-class");
    await page.getByRole("button", { name: "End class", exact: true }).click();
    await page.getByRole("button", { name: "Finish class" }).click();
    await expect(page.getByRole("checkbox", { name: /Demo Student/ })).toBeChecked();
    await page.getByRole("button", { name: "Confirm attendance" }).click();
    await expect(page.getByText("Attendance confirmed")).toBeVisible();
    await page.goto("/classes");
    await expect(page.getByRole("button", { name: "Zoom", exact: true })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("combobox", { name: "Batch", exact: true }).selectOption({ label: batch });
    await expect(page.getByLabel("Paste the meeting link")).toHaveValue(/042010/);
  } finally { await student.context().close(); }
});
