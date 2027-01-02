import { expect, test, type Locator, type Page } from "@playwright/test";
import { ACCOUNTS, DEMO_PASSWORD, expectNoHorizontalScroll, openTimetableOption } from "./helpers";

test.use({ channel: "chrome", reducedMotion: "reduce", launchOptions: { args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"] } });
test.skip(!["localhost", "127.0.0.1"].includes(new URL(process.env.E2E_BASE_URL ?? "http://localhost").hostname), "Local sample database only");

async function enter(page: Page, phone: string, route = "/timetable") {
  await page.goto("/login?next=" + encodeURIComponent(route));
  await page.getByLabel("Mobile number or email").fill(phone);
  await page.getByLabel("Password").fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**" + route, { timeout: 80_000 });
  if (shots) await page.addStyleTag({ content: "nextjs-portal { display:none }" });
}

const shots = process.env.WEEK_SHOTS;
if (shots) {
  for (const [role, phone] of Object.entries({ owner: ACCOUNTS.owner, reception: ACCOUNTS.adminGeeta, teacher: ACCOUNTS.teacher, student: ACCOUNTS.student, parent: ACCOUNTS.parent })) {
    test("week screenshots " + role, async ({ page }) => {
      test.setTimeout(120_000);
      await enter(page, phone);
      await expect(page.getByTestId("week")).toBeVisible();
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
        await expectNoHorizontalScroll(page);
        if (width === 390) {
          await page.setViewportSize({ width, height: await page.evaluate(() => document.documentElement.scrollHeight) });
        }
        await page.screenshot({ path: `${shots}/${role}-${width}.png`, fullPage: true, animations: "disabled" });
        if (width === 1440) await page.pdf({ path: `${shots}/${role}.pdf`, preferCSSPageSize: true });
      }
    });
  }
}

test("owner edits from a class and opens a free slot with the date and times filled in", async ({ page }) => {
  await enter(page, ACCOUNTS.owner);
  await page.getByRole("link", { name: "Next week" }).click();
  await expect(page).toHaveURL(/date=/);
  // The Maths timetable has both occupied and free slots. English fills every displayed period.
  const teacherFilter = page.getByRole("combobox", { name: "Teacher", exact: true });
  const [teacher] = await teacherFilter.selectOption({ label: "Demo Teacher Maths" });
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`teacher=${teacher}`));
  const table = page.getByTestId("week");
  await table.getByRole("button", { name: /^Change / }).first().click();
  const change = page.getByRole("dialog", { name: "Change class" });
  await expect(change).toBeVisible();
  await change.getByLabel("New room").fill("Seminar hall");
  await change.getByRole("button", { name: "Change room" }).click();
  await expect(change).not.toBeVisible();
  await expect(table).toContainText("Room changed to Seminar hall");
  await openTimetableOption(page, "Recent changes & undo");
  const history = page.getByTestId("changes");
  await history.getByRole("button", { name: "Undo" }).first().click();
  await expect(table).not.toContainText("Room changed to Seminar hall");
  await page.getByRole("link", { name: "Back to timetable" }).click();
  await expect(page).not.toHaveURL(/more=changes/);
  await expect(teacherFilter).toHaveValue(teacher);
  const slot = table.getByRole("button", { name: /^Add class on / }).first();
  const label = await slot.getAttribute("aria-label");
  await slot.click();
  const dialog = page.getByRole("dialog", { name: "Add an extra class" });
  const date = await dialog.getByLabel("Date").inputValue();
  expect(label).toContain(new Date(date).toLocaleDateString("en-IN", { weekday: "long", timeZone: "UTC" }));
  for (const field of ["Starts", "Ends"]) expect(label).toContain(await dialog.getByLabel(field).inputValue());
});

test("a student sees their own week and receives a new owner announcement without reloading", async ({ page, browser }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  const reader = await browser.newPage({ baseURL: test.info().project.use.baseURL, viewport: { width: 390, height: 844 } });
  try {
    await enter(page, ACCOUNTS.owner, "/announcements");
    await enter(reader, ACCOUNTS.student);
    await expect(reader.getByTestId("week-class").first()).toBeVisible();
    await expect(reader.locator("select[name=batch]")).toHaveCount(0);
    await expect(reader.getByTestId("week").getByRole("button")).toHaveCount(0);
    const title = "Revision class · " + new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
    const message = "Bring your notebook to Hall 2.";
    await page.locator("select[name=target]").selectOption("all");
    await page.getByLabel("Title", { exact: true }).fill(title);
    await page.getByLabel("Message", { exact: true }).fill(message);
    await page.getByRole("checkbox", { name: /Important/ }).check();
    await expect(page.getByRole("region", { name: "Preview" })).toContainText(message);
    if (shots) {
      await page.screenshot({ path: shots + "/composer-1440.png", fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      await expectNoHorizontalScroll(page);
      await page.screenshot({ path: shots + "/composer-390.png" });
      await page.setViewportSize({ width: 1440, height: 960 });
    }
    const before = await reader.getByTestId("bell").getAttribute("aria-label");
    await page.getByRole("button", { name: "Post now" }).click();
    const posted = page.getByTestId("announcement-list").getByRole("article").filter({ hasText: title });
    await expect(posted).toContainText(/Seen by 0 of [1-9]/, { timeout: 30_000 });
    const bar = reader.getByTestId("announcement-bar");
    await expect(bar).toContainText(title, { timeout: 40_000 });
    await expect(reader.getByTestId("toast").filter({ hasText: title })).toBeVisible();
    await expect(bar.getByLabel("Dismiss announcement")).toHaveCount(0);
    await reader.getByTestId("bell").click();
    await expect(reader.getByRole("region", { name: "Notifications" })).toContainText(title);
    if (shots) await reader.screenshot({ path: shots + "/bell-390.png" });
    await reader.keyboard.press("Escape");
    await bar.getByRole("button", { name: "Read" }).click();
    await expect(reader.getByRole("dialog", { name: "Announcement" })).toContainText(message);
    await expect(reader.getByTestId("bell")).toHaveAttribute("aria-label", before!);
    await reader.getByRole("button", { name: "Done" }).click();
    await expect(bar.filter({ hasText: title })).toHaveCount(0);
    await page.reload();
    await expect(posted).toContainText("Seen by 1 of");
    await reader.goto("/inbox");
    await expect(reader.getByTestId("inbox-item").filter({ hasText: title })).toHaveAttribute("data-unread", "false");
    await expectNoHorizontalScroll(reader);
  } finally {
    await reader.close();
  }
});

test("family home shows a working bell and links to the same timetable on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await enter(page, ACCOUNTS.parent, "/home");
  await page.getByTestId("bell").click();
  const inbox = page.getByRole("region", { name: "Notifications" });
  await expect(inbox.getByRole("link", { name: "See all" })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.keyboard.press("Escape");
  if (shots) await page.screenshot({ path: shots + "/home-390.png" });
  await page.getByRole("navigation").getByRole("link", { name: "Timetable" }).click();
  await expect(page.getByTestId("week")).toBeVisible();
  await expect(page.locator("select[name=teacher]")).toHaveCount(0);
  await expectNoHorizontalScroll(page);
});

test("family home links and read forms still work with JavaScript disabled", async ({ page, browser }) => {
  await enter(page, ACCOUNTS.parent, "/home");
  const offline = await browser.newPage({
    baseURL: test.info().project.use.baseURL, storageState: await page.context().storageState(),
    javaScriptEnabled: false, viewport: { width: 390, height: 844 },
  });
  try {
    await offline.goto("/home");
    await expect(offline.getByTestId("home-timetable")).toHaveAttribute("href", "/timetable");
    await expect(offline.getByTestId("bell")).toBeHidden();
    await offline.getByRole("banner").getByRole("link", { name: /Inbox/ }).click();
    await expect(offline).toHaveURL(/\/inbox$/);
    const item = offline.locator('[data-testid="inbox-item"][data-unread="true"]').first();
    const title = await item.getByRole("heading").innerText();
    await item.getByRole("button", { name: "Mark read", exact: true }).click();
    await expect(offline.getByTestId("inbox-item").filter({ hasText: title }).first()).toHaveAttribute("data-unread", "false");
  } finally {
    await offline.close();
  }
});

test("the owner's timetable does not widen the page on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await enter(page, ACCOUNTS.owner);
  await expect(page.getByTestId("week")).toBeVisible();
  await expectNoHorizontalScroll(page);
});

test("filter chips, small buttons and period tabs are tall enough to tap on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await enter(page, ACCOUNTS.owner, "/announcements");
  const height = async (target: Locator) => (await target.boundingBox())!.height;
  expect(await height(page.getByRole("navigation", { name: "Filter notices" }).getByRole("link", { name: "Exam" }))).toBeGreaterThanOrEqual(40);
  await page.goto("/dashboard");
  expect(await height(page.getByTestId("range-picker").first().getByRole("link").first())).toBeGreaterThanOrEqual(40);
  await page.goto("/notes");
  for (const button of await page.getByRole("main").getByRole("button", { name: /Share with batch|Not approved|Stop sharing/ }).all())
    expect(await height(button)).toBeGreaterThanOrEqual(40);
  await expectNoHorizontalScroll(page);
});

test("a planned live class made by mistake can be cancelled from its room", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await enter(page, ACCOUNTS.owner, "/classes");
  await page.getByRole("button", { name: "Plan a class" }).click();
  await page.getByRole("button", { name: "In-app board" }).click();
  await page.locator("input[name=title]").fill("Sample cancelled class");
  await page.locator("input[name=time]").fill("2099-01-01T15:00");
  await page.getByRole("button", { name: "Schedule class" }).click();
  await expect(page.getByRole("heading", { name: "Sample cancelled class" }).first()).toBeVisible();
  if (!/\/classes\/.+/.test(page.url())) await page.locator("h3", { hasText: "Sample cancelled class" }).locator("xpath=../..").getByRole("link").click();
  await page.getByRole("button", { name: "Cancel this class" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Yes, cancel it" }).click();
  await expect(page.getByRole("heading", { name: "This class was cancelled." })).toBeVisible();
});
