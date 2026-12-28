import { expect, test, type Page } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { ACCOUNTS, finishDemoBoard, loginAs } from "./helpers";

// In an empty demo environment set LIVE_E2E=1 and NODE_OPTIONS=--require=./tests/e2e/live-provider.cjs
// for next dev -p 3397 -H localhost. Run this spec with LIVE_E2E=1, E2E_BASE_URL=http://localhost:3397.
// Set LIVE_CHAT_E2E=1 and LIVE_EVENING=1 in both processes for the complete 390 px assistant journey.
// Use a fresh demo database and one worker. The preload handles Google, Meta and model calls locally.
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

async function eveningSetup(owner: Page, baseURL: string) {
  writeFileSync(".private/yt-deliveries", "");
  await owner.goto("/system/live");
  const connect = owner.getByRole("link", { name: /Connect Google|Reconnect Google/ });
  const auth = await owner.request.get((await connect.getAttribute("href"))!, { maxRedirects: 0 });
  const request = new URL(auth.headers().location);
  const callback = new URL(request.searchParams.get("redirect_uri")!);
  expect(callback.origin).toBe(baseURL);
  callback.searchParams.set("code", "local");
  callback.searchParams.set("state", request.searchParams.get("state")!);
  await owner.goto(callback.href);
  await expect(owner).toHaveURL(/system\/live/);
  for (const [mode, action, expected] of [
    ["expired", "Check Google access", "Connect again"],
    ["ready", "Check Google access", "Google granted access"],
    ["quota", "Check channel access", "quota resets"],
    ["ready", "Check channel access", "Long videos are enabled"],
    ["ready", "Check live streaming", "YouTube lets this channel"],
    ["ready", "Create and remove test", "YouTube created and removed"],
    ["ready", "Create test Meet link", "Nobody was invited"],
    ["ready", "Check number", "WhatsApp confirmed"],
    ["ready", "Check approval", "Meta approved"],
    ["ready", "Send test to me", "Meta accepted the test"],
  ]) {
    state(mode);
    await button(owner, action).click();
    await expect(owner.getByText(expected, { exact: false }).first()).toBeVisible();
  }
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

    test("assistant plans, confirms, notifies, ends and reports missed attendance", async ({ page, browser, baseURL }, info) => {
      test.skip(process.env.LIVE_CHAT_E2E !== "1", "Enable the local chat provider on both processes");
      const evening = process.env.LIVE_EVENING === "1";
      const owner = await browser.newPage({ baseURL, viewport });
      const student = await browser.newPage({ baseURL, viewport });
      const title = "Percentage " + Math.random().toString(36).slice(2, 10).replace(/\d/g, "x");
      const ask = async (text: string) => {
        await page.getByTestId("assistant-input").fill(text);
        await page.getByTestId("assistant-send").click();
      };
      try {
        await loginAs(owner, ACCOUNTS.owner);
        if (!baseURL) throw new Error("Local demo URL required");
        if (evening) await eveningSetup(owner, baseURL);
        await owner.goto("/ai");
        const enable = owner.getByRole("button", { name: "Switch on AI assistant (chat)" });
        for (let i = await enable.count(); i > 0; i--) {
          await enable.first().click();
          await expect(enable).toHaveCount(i - 1);
        }
        await owner.close();
        await student.route("https://www.youtube-nocookie.com/**", route => route.fulfill({ body: "<body style='color:white'>Local lesson</body>", contentType: "text/html" }));
        await page.goto("/assistant");
        await expect(page.getByText("Opening chat…")).toHaveCount(0);
        await ask("Plan a YouTube live class for Class 10 Morning in ten minutes on " + title);
        const preview = page.getByTestId("assistant-preview").last();
        await expect(preview).toContainText(title);
        await expect(preview).toContainText(evening ? "numbers with consent" : "WhatsApp is not set up");
        await preview.screenshot({ path: info.outputPath("preview.png") });
        await preview.getByTestId("assistant-confirm").click();
        const settled = page.getByTestId("assistant-settled").last();
        await expect(settled).toContainText("Class planned");
        const href = await settled.getByRole("link", { name: "Open the class" }).getAttribute("href");
        if (!href) throw new Error("Class confirmation has no link");
        if (evening) {
          const other = await browser.newPage({ baseURL, viewport });
          await loginAs(other, "9000000022");
          await other.goto("/inbox");
          await expect(other.getByText(title, { exact: false })).toHaveCount(0);
          await other.goto(href);
          await expect(other.getByText(/class is not available/i)).toBeVisible();
          await other.close();
          const host = await page.context().newPage();
          await host.goto(href);
          await expect(button(host, "I am live, open the class")).toBeVisible();
          await host.getByRole("link", { name: "WhatsApp families" }).click();
          const family = host.getByTestId("family-row").filter({ hasText: "Demo Student" });
          await family.getByRole("button", { name: "Confirm family agreed" }).click();
          await expect(family).toContainText("Withdraw consent");
          await host.close();
        }
        await loginAs(student, ACCOUNTS.student);
        await student.goto("/inbox");
        await expect(student.getByText("Scheduled · " + title).first()).toBeVisible();
        state("live");
        await student.goto("/home");
        const join = student.locator('main a[href="' + href + '"]');
        await expect(join).toContainText("Join now", { timeout: 65000 });
        await join.click();
        await expect(student.frameLocator("iframe[title='Lecture video']").getByText("Local lesson")).toBeVisible();
        await expect(button(student, "Raise hand")).toBeVisible();
        await student.screenshot({ path: info.outputPath("student.png") });
        expect(await student.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
        if (evening) {
          const host = await page.context().newPage();
          await host.goto(href);
          state("undeliverable");
          const jobs = await host.request.get("/api/cron/jobs", { headers: { Authorization: "Bearer local-scheduler" } });
          expect(jobs.ok()).toBe(true);
          const sent = readFileSync(".private/yt-deliveries", "utf8").trim().split("\n").map(row => JSON.parse(row));
          expect(sent).toHaveLength(2);
          expect(sent[0].fields[0]).toBe("Setup test");
          expect(sent[1].fields[2]).toBe(baseURL + href);
          expect(sent[1].to).toBe("919000000031");
          state("live");
          await button(host, "Poll").click();
          await host.getByLabel("Poll question").fill("What is 25% of 80?");
          for (const [i, v] of ["A", "B", "C", "D"].entries()) await host.getByLabel("Option " + v).fill(String((i + 1) * 10));
          await host.getByLabel("Correct answer").selectOption("B");
          await button(host, "Ask poll").click();
          await button(student, "Poll").click();
          await student.getByRole("button", { name: /Vote B/ }).click();
          await expect(host.getByRole("button", { name: /Vote B/ })).toContainText("100%");
          await button(student, "Chat").click();
          await student.getByLabel("Message type").selectOption("doubt");
          await student.getByLabel("Message", { exact: true }).fill("Can we divide by zero?");
          await button(student, "Send").click();
          await button(host, "Chat").click();
          await expect(host.getByText("Can we divide by zero?", { exact: true })).toBeVisible();
          await host.close();
        }
        await ask("End the live class " + title);
        await expect(preview).toContainText("End now");
        await preview.getByTestId("assistant-confirm").click();
        await expect(settled).toContainText("Class ended");
        await ask("Who missed it? " + title);
        await expect(page.getByTestId("assistant-report").last()).toContainText("absent");
        await expect(page.locator("body")).not.toContainText(/private-(grant|stream|access)-marker/);
        await expect(student.getByText("Class ended", { exact: true })).toBeVisible();
        await student.getByRole("link", { name: "View recording in study material" }).click();
        await expect(student.locator("main").getByText(title).first()).toBeVisible();
      } finally {
        state("ready");
        if (!owner.isClosed()) await owner.close();
        await student.close();
      }
    });

    if (viewport.width === 390) test("slow phone can join and use the classroom controls", async ({ page, browser, baseURL }, info) => {
      const student = await browser.newPage({ baseURL, viewport });
      const check = async (p: Page) => {
        expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
        if (await p.getByTestId("assistant-open").count()) await expect(p.getByTestId("assistant-open")).toHaveCSS("position", "static");
        const small = await p.locator("main button:visible, main a.press:visible").evaluateAll(controls =>
          controls.filter(c => c.getBoundingClientRect().width < 44 || c.getBoundingClientRect().height < 44).map(c => c.textContent || c.ariaLabel));
        expect(small).toEqual([]);
      };
      try {
        await student.route("https://www.youtube-nocookie.com/**", route => route.fulfill({ body: "Local lesson", contentType: "text/html" }));
        await button(page, "YouTube Live").click();
        await batch(page);
        await page.getByLabel("Class title").fill("Slow connection lesson");
        await check(page);
        await page.screenshot({ path: info.outputPath("teacher.png"), fullPage: true });
        await button(page, "Set up YouTube Live").click();
        await expect(button(page, "I am live, open the class")).toBeVisible();
        state("live");
        await loginAs(student, ACCOUNTS.student);
        await student.goto("/classes");
        const join = student.locator('main a[href="' + new URL(page.url()).pathname + '"]');
        await expect(join).toHaveText("Join class", { timeout: 65000 });
        await check(student);
        await student.screenshot({ path: info.outputPath("classes.png") });
        const session = await student.context().newCDPSession(student);
        await session.send("Network.enable");
        await session.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: 200000, uploadThroughput: 93750 });
        const start = Date.now();
        await join.click();
        await button(student, "Poll").click();
        await expect(student.getByText("Quick poll", { exact: true })).toBeVisible();
        const elapsed = Date.now() - start;
        console.log("Join to interactive poll on slow phone (ms)", elapsed);
        await check(student);
        await student.screenshot({ path: info.outputPath("poll.png") });
        await button(student, "Chat").click();
        await expect(button(student, "Raise hand")).toBeVisible();
        await button(student, "Send").click({ trial: true });
        await student.screenshot({ path: info.outputPath("chat.png") });
        await check(student);
        await session.detach();
        await finish(page);
        expect(elapsed).toBeLessThan(4000);
      } finally {
        state("ready");
        await student.close();
      }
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

    if (viewport.width === 390) test("owner setup phone checks and no-account fallback", async ({ browser, baseURL }, info) => {
      const owner = await browser.newPage({ baseURL, viewport });
      try {
        await loginAs(owner, ACCOUNTS.owner);
        await owner.goto("/system/live");
        await expect(owner.getByRole("heading", { name: "Live classes setup" })).toBeVisible();
        await owner.evaluate(() => {
          Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => { document.body.dataset.copied = text; } } });
        });
        await button(owner, "Copy setup list").click();
        await expect(owner.getByText("Copied", { exact: true })).toBeVisible();
        expect(await owner.evaluate(() => document.body.dataset.copied)).toContain("/api/cron/jobs");
        const connect = owner.getByRole("link", { name: /Connect Google|Reconnect Google/ });
        const auth = await owner.request.get((await connect.getAttribute("href"))!, { maxRedirects: 0 });
        const request = new URL(auth.headers().location);
        const callback = new URL(request.searchParams.get("redirect_uri")!);
        expect(callback.origin).toBe(baseURL);
        callback.searchParams.set("code", "local");
        callback.searchParams.set("state", request.searchParams.get("state")!);
        await owner.goto(callback.href);
        await expect(owner).toHaveURL(/system\/live/);
        for (const [buttonText, response] of [["Check Google access", "Google granted access"], ["Check channel access", "Long videos are enabled"],
          ["Check live streaming", "YouTube lets this channel"], ["Create and remove test", "YouTube created and removed"], ["Check number", "Your website manager needs to connect"]]) {
          await button(owner, buttonText).click();
          await expect(owner.getByText(response, { exact: false }).first()).toBeVisible();
        }
        expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
        await owner.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
        await owner.screenshot({ path: info.outputPath("setup.png"), animations: "disabled" });
      } finally { await owner.close(); }
    });

    if (viewport.width === 390) for (const provider of ["Google Meet", "Zoom"]) {
      test(provider + " planned phone lesson through recording", async ({ page, browser, baseURL }, info) => {
        const student = await browser.newPage({ baseURL, viewport });
        const url = provider === "Zoom" ? "https://zoom.us/j/123456789" : meet;
        const title = provider + " geometry " + Date.now();
        try {
          for (const p of [page, student]) await p.context().route(url + "**", route =>
            route.fulfill({ contentType: "text/html", body: "Local meeting" }));
          await button(page, "Plan a class").click();
          await button(page, provider).click();
          await batch(page);
          await page.getByLabel("Paste the meeting link").fill(url);
          await page.getByLabel("Class title").fill(title);
          await page.getByLabel("Start time (IST)").fill(planned(10));
          await button(page, "Schedule class").click();
          await expect(button(page, "Start class")).toBeVisible();
          await loginAs(student, ACCOUNTS.student);
          await student.goto("/inbox");
          await expect(student.getByText("Scheduled · " + title).first()).toBeVisible();
          await button(page, "Start class").click();
          const join = "Join on " + provider;
          const hostTab = page.context().waitForEvent("page");
          await page.getByRole("link", { name: join }).click();
          const host = await hostTab;
          await expect(host.getByText("Local meeting")).toBeVisible();
          await host.close();
          await page.bringToFront();
          await student.goto("/home");
          const popup = student.context().waitForEvent("page");
          await button(student, join).click();
          const meeting = await popup;
          await expect(meeting.getByText("Local meeting")).toBeVisible();
          await expect(student).toHaveURL(page.url());
          await meeting.close();
          await student.bringToFront();
          await expect(student.getByText("Teacher present in the companion")).toBeVisible();
          await student.getByLabel("My notes").fill("Revise triangles");
          await student.getByLabel("Message type").selectOption("doubt");
          await student.getByPlaceholder("Write a message").fill("Why is it 180 degrees?");
          await button(student, "Send").click();
          await expect(page.getByText("Why is it 180 degrees?").first()).toBeVisible();
          await button(page, "Poll").click();
          await page.getByLabel("Poll question").fill("How many sides?");
          for (const [i, v] of ["A","B","C","D"].entries()) await page.getByLabel("Option " + v).fill(String(i + 2));
          await page.getByLabel("Correct answer").selectOption("B");
          await button(page, "Ask poll").click();
          await button(student, "Poll").click();
          const vote = student.getByRole("button", { name: /Vote B/ });
          await vote.click();
          await expect(page.getByRole("button", { name: /Vote B/ })).toContainText("100%");
          await expect(vote).not.toContainText("%");
          await button(page, "Close poll").click();
          await expect(vote).toContainText("100%");
          await expect(student.getByLabel("My notes")).toHaveValue("Revise triangles");
          expect(await student.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
          await student.screenshot({ path: info.outputPath("meeting.png"), fullPage: true });
          await button(page, "End class").click();
          await page.getByLabel("Recording link").fill("https://example.test/recording");
          await button(page, "Finish class").click();
          await expect(page.getByText(/Attendance is an estimate/)).toBeVisible();
          await expect(page.getByRole("checkbox", { name: /^Demo Student Joined/ })).toBeChecked();
          await student.getByRole("link", { name: "View recording in study material" }).click();
          await expect(student.locator("main").getByText(title).first()).toBeVisible();
        } finally { await student.close(); }
      });
    }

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
