import { expect, test, type Page } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { ACCOUNTS, finishDemoBoard, loginAs } from "./helpers";

// In an empty demo environment set LIVE_E2E=1 and NODE_OPTIONS=--require=./tests/e2e/live-provider.cjs
// for next dev -p 3397 -H localhost. Run this spec with LIVE_E2E=1, E2E_BASE_URL=http://localhost:3397.
const state = (value: string) => writeFileSync(".private/yt-state", value);
const meet = "https://meet.google.com/abc-defg-hij";
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const batch = (page: Page) => page.getByRole("combobox", { name: "Batch" }).selectOption({ label: "Class 10 Morning" });
const planned = (minutes: number) => new Date(Date.now() + (330 + minutes) * 60000).toISOString().slice(0, 16);

async function finish(page: Page) {
  await button(page, "End class").click();
  await button(page, "Finish class").click();
  await expect(page.getByText("Class ended", { exact: true })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /^Demo Student / })).toBeVisible();
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1366, height: 768 }]) {
  test.describe("Live classes at " + viewport.width, () => {
    test.use({ viewport });
    test.beforeEach(async ({ baseURL, page }) => {
      test.skip(process.env.LIVE_E2E !== "1" || baseURL !== "http://localhost:3397", "Local provider fixture only");
      state("ready");
      await page.route("https://www.youtube-nocookie.com/**", route => route.fulfill({ body: "Teacher video", contentType: "text/html" }));
      await loginAs(page, ACCOUNTS.teacher);
      await page.goto("/classes");
      await finishDemoBoard(page);
      const connect = page.getByRole("link", { name: /Connect YouTube/ });
      if (await connect.count()) {
        const auth = await page.request.get((await connect.getAttribute("href"))!, { maxRedirects: 0 });
        const request = new URL(auth.headers().location);
        const callback = new URL(request.searchParams.get("redirect_uri")!);
        expect(callback.origin).toBe(baseURL);
        callback.searchParams.set("code", "local");
        callback.searchParams.set("state", request.searchParams.get("state")!);
        await page.goto(callback.href);
      }
      await expect(button(page, "Disconnect Google")).toBeVisible();
    });

    if (viewport.width === 390) test("host opens the batch from home when Google is down", async ({ page }) => {
      await button(page, "YouTube Live").click();
      await batch(page);
      const title = "Fallback " + Date.now();
      await page.getByLabel("Class title").fill(title);
      await button(page, "Set up YouTube Live").click();
      await expect(button(page, "I am live, open the class")).toBeVisible();
      const room = page.url();
      state("offline");
      try {
        await page.goto("/portal");
        const open = page.locator("section").filter({ hasText: title }).getByRole("button", { name: "I am live now" });
        page.once("dialog", dialog => dialog.accept());
        await open.click();
        await expect(page).toHaveURL(room);
        await finish(page);
        await expect(page.getByText("Class ended here. Stop the stream in YouTube Studio too.")).toBeVisible();
      } finally { state("ready"); }
    });

    test("YouTube from the batch notice through replay, including offline actions", async ({ page, browser, baseURL }, info) => {
      const student = await browser.newPage({ baseURL, viewport });
      const other = await browser.newPage({ baseURL, viewport });
      const title = "Algebra " + Date.now();
      try {
        await student.route("https://www.youtube-nocookie.com/**", route => route.fulfill({ body: "<body style='color:white'>Student video</body>", contentType: "text/html" }));
        await button(page, "Plan a class").click();
        await button(page, "YouTube Live").click();
        await batch(page);
        await page.getByLabel("Class title").fill(title);
        await page.getByLabel("Start time (IST)").fill(planned(10));
        await button(page, "Schedule class").click();
        await expect(button(page, "I am live, open the class")).toBeVisible();
        const room = page.url();
        await page.getByRole("link", { name: "WhatsApp families" }).click();
        await expect(button(page, "I am live now")).toBeVisible();
        await page.goto("/portal");
        await expect(button(page, "I am live now").first()).toBeVisible();
        await loginAs(student, ACCOUNTS.student);
        await student.goto("/home");
        const card = student.locator('main a[href="' + new URL(room).pathname + '"]');
        await expect(card).toContainText(title);
        await student.goto("/inbox");
        await expect(student.getByText("Scheduled · " + title).first()).toBeVisible();
        await loginAs(other, "9000000022");
        for (const path of ["/home", "/inbox", room]) {
          await other.goto(path);
          await expect(other.getByText(title, { exact: false })).toHaveCount(0);
        }
        await expect(other.getByText(/class is not available/i)).toBeVisible();
        await expect(other.locator('iframe, a[href*="abc123def45"]')).toHaveCount(0);
        await other.close();
        // No class is open. Only visits to other signed-in pages can observe this change.
        state("live");
        await student.goto("/home");
        await expect(card).toContainText("Join now", { timeout: 60000 });
        await card.click();
        await expect(student.frameLocator("iframe[title='Lecture video']").getByText("Student video")).toBeVisible();
        await button(student, "Reload video").click();
        await expect(student.frameLocator("iframe[title='Lecture video']").getByText("Student video")).toBeVisible();
        await page.goto(room);
        await expect(button(student, "People 2")).toBeVisible();
        await student.screenshot({ path: info.outputPath("live.png") });
        await button(page, "Poll").click();
        await page.getByLabel("Poll question").fill("What is 25% of 80?");
        for (const [i, v] of ["A", "B", "C", "D"].entries()) await page.getByLabel("Option " + v).fill(String((i + 1) * 10));
        await page.getByLabel("Correct answer").selectOption("B");
        await page.context().setOffline(true);
        await button(page, "Ask poll").click();
        await expect(page.getByTestId("room-sync")).toContainText("1 pending");
        await page.context().setOffline(false);
        await button(student, "Poll").click();
        const vote = student.getByRole("button", { name: /Vote B/ });
        await expect(vote).toBeVisible();
        await student.context().setOffline(true);
        await vote.click();
        await button(student, "Chat").click();
        await button(student, "Raise hand").click();
        await student.getByLabel("Message type").selectOption("doubt");
        await student.getByLabel("Message", { exact: true }).fill("Can we divide by zero?");
        await button(student, "Send").click();
        await expect(student.getByTestId("room-sync")).toContainText("3 pending");
        await student.context().setOffline(false);
        await expect(page.getByRole("button", { name: /Vote B/ })).toContainText("100%");
        await button(page, "Chat").click();
        await expect(page.getByText("Raised a hand", { exact: true })).toHaveCount(1);
        await expect(page.getByText("Can we divide by zero?", { exact: true })).toHaveCount(1);
        state("offline");
        await finish(page);
        await expect(page.getByText("Class ended here. Stop the stream in YouTube Studio too.")).toBeVisible();
        await student.goto(room);
        await expect(student.frameLocator("iframe[title='Lecture video']").getByText("Student video")).toBeVisible();
        await student.getByRole("link", { name: "View recording in study material" }).click();
        await expect(student.locator("main").getByText(title).first()).toBeVisible();
      } finally {
        state("ready");
        await student.close();
        if (!other.isClosed()) await other.close();
      }
    });

    test("Meet opens a companion, records attendance and reuses the saved link tomorrow", async ({ page, browser, baseURL }, info) => {
      const student = await browser.newPage({ baseURL, viewport });
      try {
        await student.context().route("https://meet.google.com/**", route => route.fulfill({ contentType: "text/html", body: "Local meeting" }));
        await button(page, "Google Meet").click();
        await batch(page);
        await page.getByLabel("Class title").fill("Geometry " + Date.now());
        await button(page, "Create a Meet link").click();
        await expect(page.getByLabel("Paste the meeting link")).toHaveValue(meet);
        await page.getByLabel("Use the same link every day").check();
        await button(page, "Start live class").click();
        await expect(page.getByRole("link", { name: "Join on Google Meet" })).toHaveAttribute("href", meet);
        await loginAs(student, ACCOUNTS.student);
        await student.goto("/home");
        const opened = student.context().waitForEvent("page");
        await button(student, "Join on Google Meet").click();
        const meeting = await opened;
        await expect(meeting.getByText("Local meeting")).toBeVisible();
        await expect(student).toHaveURL(page.url());
        await meeting.close();
        await student.bringToFront();
        await expect(button(student, "Raise hand")).toBeVisible();
        await student.screenshot({ path: info.outputPath("companion.png") });
        await finish(page);
        await expect(page.getByRole("checkbox", { name: /^Demo Student Joined/ })).toBeChecked();
        await page.goto("/classes");
        await button(page, "Plan a class").click();
        await button(page, "Google Meet").click();
        await batch(page);
        await expect(page.getByLabel("Paste the meeting link")).toHaveValue(meet);
        await page.getByLabel("Class title").fill("Geometry tomorrow " + Date.now());
        await page.getByLabel("Start time (IST)").fill(planned(1440));
        await button(page, "Schedule class").click();
        await expect(page.getByRole("timer")).toBeVisible();
        await button(page, "Start class").click();
        await expect(page.getByRole("link", { name: "Join on Google Meet" })).toHaveAttribute("href", meet);
        await finish(page);
      } finally { await student.close(); }
    });
  });
}
