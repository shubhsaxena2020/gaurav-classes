import { expect, test } from "@playwright/test";
import { ACCOUNTS, DEMO_PASSWORD, finishDemoBoard, loginAs } from "./helpers";

test("a class link survives sign-in, refuses another batch and opens the player automatically", async ({ page, browser, baseURL }, info) => {
  test.skip(!baseURL || !/^http:\/\/(localhost|127\.0\.0\.1):/.test(baseURL), "Local demo only");
  const phone = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.route("https://www.youtube-nocookie.com/**", route => route.fulfill({ contentType: "text/html", body: "<body style='background:#181818;color:white'>Local video fixture</body>" }));
  await page.route("https://www.youtube-nocookie.com/**", route => route.fulfill({ contentType: "text/html", body: "Local video fixture" }));
  try {
    await page.setViewportSize({ width: 1366, height: 768 });
    await loginAs(page, ACCOUNTS.teacher);
    await page.goto("/classes");
    await finishDemoBoard(page);
    await page.getByRole("button", { name: "Plan a class" }).click();
    await page.getByRole("button", { name: "YouTube Live" }).click();
    await expect(page.getByRole("link", { name: "Live classes setup" })).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText("GOOGLE_CLIENT_ID");
    await page.getByRole("combobox", { name: "Batch" }).selectOption({ label: "Class 10 Morning" });
    await page.getByLabel("Class title").fill("Revision · Linear equations");
    const mode = page.getByRole("combobox", { name: "YouTube broadcast" });
    if (await mode.count()) await mode.selectOption("manual");
    await page.getByLabel("YouTube Live link or ID").fill("abcdefghijk");
    const time = new Date(Date.now() + 360 * 60000).toISOString().slice(0, 16);
    await page.getByLabel("Start time (IST)").fill(time);
    await page.screenshot({ path: info.outputPath("plan-desktop.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: info.outputPath("plan-mobile.png") });
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.getByRole("button", { name: "Schedule class" }).click();
    await expect(page.getByRole("timer")).toBeVisible();
    const link = page.url();
    const student = await phone.newPage();
    await student.goto(link);
    await expect(student).toHaveURL(/\/login\?next=/);
    await student.getByLabel("Mobile number or email").fill(ACCOUNTS.student);
    await student.getByLabel("Password").fill(DEMO_PASSWORD);
    await student.getByRole("button", { name: "Sign in" }).click();
    await expect(student).toHaveURL(link);
    await expect(student.getByRole("timer")).toBeVisible();
    await student.screenshot({ path: info.outputPath("waiting.png") });
    await page.getByRole("button", { name: "Start class", exact: true }).click();
    const frame = student.locator("iframe[title='Lecture video']");
    await expect(frame).toHaveAttribute("src", /embed\/abcdefghijk.*autoplay=1/);
    await expect(student.getByRole("button", { name: "Raise hand" })).toBeVisible();
    await expect(student.getByRole("button", { name: "Poll", exact: true })).toBeVisible();
    expect(await student.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await student.screenshot({ path: info.outputPath("class-mobile.png") });
    await page.screenshot({ path: info.outputPath("class-desktop.png") });
    await page.getByRole("button", { name: "End class" }).click();
    await page.getByRole("button", { name: "Finish class" }).click();
    await expect(student.getByText("Class ended", { exact: true })).toBeVisible();
    await expect(frame).toBeVisible();
    await student.goto(link);
    await expect(frame).toHaveAttribute("src", /embed\/abcdefghijk/);
    await page.goto("/classes");
    await page.getByRole("button", { name: "Google Meet", exact: true }).click();
    await page.getByRole("combobox", { name: "Batch" }).selectOption({ label: "Class 12 Science Evening" });
    await page.getByLabel("Paste the meeting link").fill("https://meet.google.com/abc-defg-hij");
    await page.getByLabel("Class title").fill("Other batch only");
    await page.getByRole("button", { name: "Start live class" }).click();
    await expect(page.getByRole("link", { name: "Join on Google Meet" })).toBeVisible();
    await student.goto(page.url());
    await expect(student.getByText(/class is not available to this account/i)).toBeVisible();
    await expect(student.getByText("Other batch only")).toHaveCount(0);
    await expect(student.locator('a[href*="meet.google.com"]')).toHaveCount(0);
    await page.getByRole("button", { name: "End class" }).click();
    await page.getByRole("button", { name: "Finish class" }).click();
    await expect(page.getByText("Class ended", { exact: true })).toBeVisible();
  } finally { await phone.close(); }
});

test("only the owner sees the live setup checks", async ({ page, baseURL }, info) => {
  test.skip(!baseURL || !/^http:\/\/(localhost|127\.0\.0\.1):/.test(baseURL), "Local demo only");
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/classes");
  await page.getByRole("link", { name: "Live classes setup" }).click();
  await expect(page).toHaveURL(/\/system\/live$/);
  for (const name of ["Connect Google", "Verify your channel", "Switch on live streaming", "Try a broadcast", "Try a Meet link",
    "Connect WhatsApp", "Get the wording approved", "Test your own number"]) {
    await expect(page.getByRole("heading", { name })).toBeVisible();
  }
  await page.screenshot({ path: info.outputPath("owner-settings.png") });
});
