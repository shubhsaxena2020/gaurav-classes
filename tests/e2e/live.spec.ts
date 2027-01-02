import { chromium, expect, test, type Browser, type Page } from "@playwright/test";
import { ACCOUNTS, DEMO_PASSWORD, expectNoHorizontalScroll, finishDemoBoard } from "./helpers";

test.skip(!!process.env.E2E_BASE_URL?.includes("vercel.app"), "Requires a shared local demo database");
const gpu = { channel: "chrome", args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"] };
test.use(process.env.PW_GPU ? { channel: gpu.channel, launchOptions: gpu } : {});
const shots = process.env.LIVE_SHOTS;
async function signInTo(page: Page, id: string, path: string) {
  await page.goto("/login?next=" + path, { waitUntil: "domcontentloaded" });
  await page.getByLabel("Mobile number or email").fill(id);
  await page.getByLabel("Password").fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click({ timeout: 45000 });
  await expect(page).toHaveURL(path, { timeout: 45000 });
}
async function capture(page: Page, name: string) {
  await expectNoHorizontalScroll(page);
  if (shots) {
    await expect(page.getByText("Reconnecting", { exact: true })).toHaveCount(0, { timeout: 30000 });
    await page.screenshot({ path: shots + "/" + name + ".png", animations: "disabled", style: "nextjs-portal { display: none !important }" });
  }
}

let boardPath = "/classes/00000000-0000-4000-8000-000000026001";
let boardTitle = "Speed maths · Squaring numbers";

// Earlier files can finish the demo lesson to free its batch. In that case create
// a real replacement board with the same six marks and poll, never reopen a finished lesson.
test.beforeAll(async ({ browser, baseURL }) => {
  if (!baseURL || !/^http:\/\/(localhost|127\.0\.0\.1):/.test(baseURL)) return;
  const teacher = await browser.newPage({ baseURL });
  try {
    await signInTo(teacher, ACCOUNTS.teacher, boardPath);
    await expect(teacher.getByRole("heading", { name: boardTitle, exact: true })).toBeVisible();
    if (!await teacher.getByText("Class ended", { exact: true }).count()) return;
    boardTitle = "Speed maths · Practice board";
    await teacher.goto("/classes");
    const existing = teacher.getByRole("heading", { name: boardTitle }).locator("../..").getByRole("link", { name: "Join class" });
    if (await existing.count()) {
      boardPath = (await existing.getAttribute("href"))!;
      return;
    }
    await teacher.getByRole("button", { name: "In-app board", exact: true }).click();
    await teacher.getByRole("combobox", { name: "Batch" }).selectOption({ label: "Class 10 Morning" });
    await teacher.getByLabel("Class title").fill(boardTitle);
    await teacher.getByRole("button", { name: "Start live class" }).click();
    await expect(teacher.getByRole("heading", { name: boardTitle })).toBeVisible();
    const { pathname, origin } = new URL(teacher.url());
    boardPath = pathname;
    const post = async (data: object) => {
      const response = await teacher.request.post("/api/live/" + boardPath.split("/").at(-1), { data, headers: { Origin: origin } });
      expect(response.ok()).toBe(true);
    };
    for (const [i, text] of ["Square a number ending in 5", "35²", "= 3 × 4 × 100 + 25", "= 1200 + 25", "= 1225", "Your turn: 65²"].entries())
      await post({ type: "stroke", stroke: { tool: "text", page: 1, points: [80, 80 + i * 95], ink: "#1a1a1d", text } });
    await post({ type: "poll", question: "What is 65²?", options: ["4025", "4225", "4325", "4425"], correct: "B" });
  } finally { await teacher.close(); }
});

async function shareClass({ browser, page: teacher }: { browser: Browser; page: Page }) {
  const second = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const student = await second.newPage();
    await signInTo(teacher, ACCOUNTS.teacher, "/classes");
    await finishDemoBoard(teacher, boardPath);
    await teacher.getByRole("button", { name: "In-app board", exact: true }).click();
    await signInTo(student, ACCOUNTS.student, "/home");
    const title = "Percentages · Practice " + Date.now().toString().slice(-4);
    await teacher.getByRole("combobox", { name: "Batch" }).selectOption({ label: "Class 10 Morning" });
    await teacher.getByLabel("Class title").fill(title);
    await teacher.getByRole("button", { name: "Start live class" }).click();
    await expect(teacher.getByRole("heading", { name: title })).toBeVisible();
    await student.goto("/home");
    await student.getByRole("link", { name: "Live now · " + title }).click();
    const board = student.getByLabel("Live whiteboard");
    await expect(board).toBeVisible();
    await teacher.getByRole("button", { name: /^People / }).click();
    await expect(teacher.getByText("Demo Student", { exact: true }).first()).toBeVisible();
    await teacher.getByRole("button", { name: "Chat", exact: true }).click();
    const box = (await teacher.getByLabel("Draw on board").boundingBox())!;
    await teacher.mouse.move(box.x + 30, box.y + 30);
    await teacher.mouse.down();
    await teacher.mouse.move(box.x + 200, box.y + 90, { steps: 14 });
    await teacher.mouse.up();
    await expect(board).toHaveAttribute("data-strokes", "1");
    expect(await board.evaluate((el: HTMLCanvasElement) => el.getContext("2d")!.getImageData(0, 0, 1200, 675).data.some((v, i) => i % 4 === 3 && v > 200))).toBe(true);
    await teacher.getByRole("button", { name: "Squared paper" }).click();
    await expect(student.locator('[data-paper="squared"]')).toBeVisible();
    await teacher.getByRole("button", { name: "Laser pointer" }).click();
    await teacher.getByLabel("Draw on board").click({ position: { x: 60, y: 60 } });
    await expect(student.getByLabel("Laser spot")).toBeVisible();
    await expect(student.getByLabel("Laser spot")).toHaveCount(0);
    teacher.once("dialog", dialog => dialog.accept());
    await teacher.getByRole("button", { name: "Clear page" }).click();
    await expect(board).toHaveAttribute("data-strokes", "0");
    await student.getByRole("button", { name: "Raise hand" }).click();
    await expect(teacher.getByText("Raised a hand")).toBeVisible();
    await teacher.getByRole("button", { name: "Mark answered" }).click();
    await expect(student.getByText("Answered", { exact: true })).toBeVisible();
    await student.getByLabel("Message type").selectOption("doubt");
    await student.getByLabel("Message", { exact: true }).fill("Can we use a fraction?");
    await student.getByRole("button", { name: "Send", exact: true }).click();
    await expect(teacher.getByText("Can we use a fraction?")).toBeVisible();
    await teacher.getByRole("button", { name: "Mark answered" }).click();
    await expect(student.getByText("Answered", { exact: true })).toHaveCount(2);
    await teacher.getByRole("button", { name: "Poll", exact: true }).click();
    await student.getByRole("button", { name: "Poll", exact: true }).click();
    await teacher.getByLabel("Poll question").fill("What is 25% of 80?");
    for (const [i, v] of ["A", "B", "C", "D"].entries()) await teacher.getByLabel("Option " + v).fill(String((i + 1) * 10));
    await teacher.getByLabel("Correct answer").selectOption("B");
    await teacher.getByRole("button", { name: "Ask poll" }).click();
    await student.getByRole("button", { name: "Vote B" }).click();
    await expect(teacher.getByRole("button", { name: "Vote B" })).toContainText("100%");
    const vote = student.getByRole("button", { name: "Vote B" });
    await expect(vote).toHaveAttribute("aria-pressed", "true");
    await expect(vote).not.toContainText("%");
    await teacher.getByRole("button", { name: "Close poll" }).click();
    await expect(vote).toContainText("20 ✓ Correct");
    await expect(vote).toContainText("100%");
    await expect(student.getByRole("button", { name: "Vote A" })).toBeDisabled();
    await student.evaluate(() => window.scrollTo(0, 0));
    await teacher.getByRole("button", { name: "End class", exact: true }).click();
    await teacher.getByRole("button", { name: "Finish class" }).click();
    await expect(student.getByText("Class ended", { exact: true })).toBeVisible();
    const mark = teacher.getByRole("checkbox", { name: /Demo Student/ });
    await expect(mark).toBeVisible({ timeout: 35000 });
    await mark.check();
    await teacher.getByRole("button", { name: "Confirm attendance" }).click();
    await expect(teacher.getByText("Attendance confirmed")).toBeVisible();
    await teacher.reload();
    await expect(teacher.getByText("Attendance confirmed")).toBeVisible();
  } finally {
    await second.close();
  }
}

test("finish waits until every queued mark has arrived", async ({ page }) => {
  await signInTo(page, ACCOUNTS.teacher, boardPath);
  await expect(page.getByLabel("Live whiteboard")).toHaveAttribute("data-strokes", "6", { timeout: 60000 });
  let strokes = 0, arrived = 0, atEnd = -1;
  await page.route("**/api/live/*", async route => {
    const cmd = route.request().postDataJSON();
    if (cmd.type === "end") {
      atEnd = arrived;
      return route.fulfill({ json: {} });
    }
    if (cmd.type === "stroke" && ++strokes === 1) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      return route.fulfill({ status: 503, json: { error: "Lost stroke" } });
    }
    if (cmd.type === "stroke") arrived++;
    if (cmd.type === "stroke") return route.fulfill({ json: {} });
    return route.continue();
  });
  await page.getByRole("button", { name: "Text", exact: true }).click();
  for (const text of ["First example", "Second example"]) {
    await page.getByLabel("Board text", { exact: true }).fill(text);
    await page.getByRole("button", { name: "Place text at top left" }).click();
  }
  await page.getByRole("button", { name: "End class", exact: true }).click();
  const finish = page.getByRole("button", { name: "Finish class" });
  await finish.click();
  await expect.poll(() => atEnd, { timeout: 15000 }).toBe(2);
  expect(strokes).toBe(3); // the lost first mark was sent again
});

test("classroom layouts fit the laptop and phone", async ({ browser, page: teacher }) => {
  const student = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const path = boardPath;
    await teacher.setViewportSize({ width: 1366, height: 768 });
    await signInTo(teacher, ACCOUNTS.teacher, path);
    await expect(teacher.getByLabel("Live whiteboard")).toHaveAttribute("data-strokes", "6");
    await expect(teacher.getByLabel("Draw on board")).toBeInViewport({ ratio: 1 });
    await capture(teacher, "teacher-laptop");
    await signInTo(student, ACCOUNTS.student, path);
    await expect(student.getByLabel("Live whiteboard")).toHaveAttribute("data-strokes", "6");
    await expect(student.getByRole("button", { name: "Raise hand" })).toBeInViewport({ ratio: 1 });
    await capture(student, "board-phone");
    const messages = student.getByRole("log", { name: "Class messages" });
    await messages.focus();
    await expect(messages).toBeFocused();
    await student.getByRole("button", { name: "Poll", exact: true }).click();
    await expect(student.getByRole("button", { name: "Vote D" })).toBeInViewport({ ratio: 1 });
    await capture(student, "student-phone");
  } finally {
    await student.close();
  }
});

test("live dashboard and wall mode", async ({ page }) => {
  await signInTo(page, ACCOUNTS.owner, "/live");
  await expect(page.getByRole("heading", { name: /Running now/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: boardTitle, exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.waitForTimeout(800);
  await capture(page, "dashboard-laptop");
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.getByRole("button", { name: "Wall mode" }).click();
  await expect(page.getByRole("button", { name: "Exit wall" })).toBeVisible();
  const wall = page.getByRole("heading", { name: "Gaurav Classes", exact: true }).locator("../../..");
  await capture(page, "wall");
  const fit = await wall.evaluate(el => ({
    overflow: [el.scrollHeight - el.clientHeight, el.scrollWidth - el.clientWidth],
    small: [...el.querySelectorAll("*")].filter(n => [...n.childNodes].some(t => t.nodeType === 3 && t.textContent?.trim()) &&
      parseFloat(getComputedStyle(n).fontSize) < 24).map(n => [n.textContent, getComputedStyle(n).fontSize]),
  }));
  await expect(wall.locator("ol")).not.toContainText(/₹|Demo Verma|Demo Yadav/);
  await page.getByRole("button", { name: "Exit wall" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(page, "dashboard-phone");
  expect(fit).toEqual({ overflow: [0, 0], small: [] });
});

test("wall waits for two failures and displays a private five-second announcement", async ({ page }) => {
  let polls = 0;
  await page.route("**/api/live?after=*", route => {
    polls++;
    if (polls < 3) return route.fulfill({ status: 503 });
    return route.fulfill({ json: polls === 3 ? [{ id: 99999999, kind: "payment_recorded", createdAt: new Date().toISOString(),
      payload: { name: "Riya Demo Verma", batch: "SSC Morning", paise: 250000 } }] : [] });
  });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await signInTo(page, ACCOUNTS.owner, "/live");
  await page.waitForLoadState("load");
  await page.getByRole("button", { name: "Wall mode" }).click();
  await expect(page.getByRole("button", { name: "Exit wall" })).toBeVisible();
  const warning = page.getByText("Reconnecting", { exact: true });
  await expect.poll(() => polls).toBe(1);
  await expect(warning).toHaveCount(0);
  await page.evaluate(async () => { if (document.fullscreenElement) await document.exitFullscreen(); });
  await expect(page.getByRole("button", { name: "Exit wall" })).toBeVisible();
  await expect(warning).toBeVisible();
  const banner = page.getByRole("status").filter({ hasText: "Riya paid" });
  await expect(banner).toBeVisible({ timeout: 25000 });
  await expect(banner).not.toContainText(/₹|Verma/);
  await expect(warning).toHaveCount(0);
  const rows = page.locator("ol[aria-live]");
  await expect(rows).not.toContainText("Riya paid");
  await capture(page, "wall-banner");
  await expect(banner).toHaveCount(0, { timeout: 8500 });
  await expect(rows).toContainText("Riya paid");
});

test("a saved payment reaches the owner in four seconds", async ({ page, baseURL }) => {
  const second = await chromium.launch(process.env.PW_GPU ? gpu : {});
  try {
    const desk = await second.newPage({ baseURL });
    await signInTo(desk, ACCOUNTS.adminGeeta, "/fees/collect");
    await desk.goto("/fees/collect?q=Diya", { waitUntil: "domcontentloaded" });
    await desk.getByRole("link", { name: /Diya Demo Verma/ }).click();
    const amount = String(100 + Date.now() % 800);
    const field = desk.getByLabel("Amount received (Rs)");
    const record = desk.getByRole("button", { name: "Record ₹" + amount });
    // The server-rendered input can accept edits before React updates the button.
    await expect(async () => {
      await field.clear();
      await field.fill(amount);
      await expect(record).toBeEnabled({ timeout: 1000 });
    }).toPass({ timeout: 15000 });
    await signInTo(page, ACCOUNTS.owner, "/live");
    const row = "Diya Demo Verma paid ₹" + amount;
    await page.waitForResponse(r => r.url().includes("/api/live?after=") && r.ok(), { timeout: 40000 });
    await page.evaluate(text => {
      const list = document.querySelector("ol[aria-live]")!;
      const old = new Set([...list.children].map(e => e.getAttribute("data-event-id")));
      const observer = new MutationObserver(() => {
        const item = [...list.children].find(e => !old.has(e.getAttribute("data-event-id")) && e.textContent?.includes(text));
        if (!item) return;
        observer.disconnect();
        requestAnimationFrame(() => list.setAttribute("data-delay", String(Date.now() - Number(item.getAttribute("data-created-at")))));
      });
      observer.observe(list, { childList: true, subtree: true });
    }, row);
    await record.click();
    await expect(page.getByText(row, { exact: true }).first()).toBeVisible({ timeout: 35000 });
    await expect(desk.getByText("Payment recorded")).toBeVisible({ timeout: 45000 });
    const ms = Number(await page.locator("ol[data-delay]").getAttribute("data-delay"));
    console.log("Payment event to owner display:", ms, "ms");
    expect(ms).toBeGreaterThanOrEqual(0);
    expect(ms).toBeLessThanOrEqual(4000);
  } finally {
    await second.close();
  }
});

test("drains a full board replay page before the next one-second poll", async ({ page }) => {
  const path = boardPath;
  await signInTo(page, ACCOUNTS.student, path);
  await expect(page.getByLabel("Live whiteboard")).toHaveAttribute("data-strokes", "6");
  await page.clock.install();
  const cursors: number[] = [];
  await page.route("**/api/live/*", async route => {
    const { after } = route.request().postDataJSON();
    if (!after) await page.clock.pauseAt(new Date(Date.now() + 100));
    cursors.push(after);
    const updates = Array.from({ length: after ? 1 : 150 }, (_, i) => ({
      id: after + i + 1, kind: "stroke", userId: "sample", body: { page: 1, tool: "pen", ink: "#1a1a1d", points: [1, 2] },
    }));
    await route.fulfill({ json: { status: "live", updates } });
  });
  await page.reload();
  await expect.poll(async () => {
    await page.clock.runFor(10);
    return cursors.includes(150);
  }, { timeout: 5000 }).toBe(true);
});

test("places board text by keyboard and exposes the current text to students", async ({ browser, page: teacher }) => {
  const student = await browser.newPage();
  try {
    const path = boardPath;
    await signInTo(teacher, ACCOUNTS.teacher, path);
    await signInTo(student, ACCOUNTS.student, path);
    await teacher.getByRole("button", { name: "Text", exact: true }).press("Enter");
    const input = teacher.getByLabel("Board text", { exact: true });
    await input.fill("x² + y² = 25");
    await input.press("Tab");
    await expect(teacher.getByRole("button", { name: "Place text at top left" })).toBeFocused({ timeout: 3000 });
    await teacher.keyboard.press("Enter");
    const transcript = student.getByRole("log", { name: "Whiteboard text" });
    await expect(transcript).toContainText("x² + y² = 25");
    await teacher.getByRole("button", { name: "Undo", exact: true }).press("Enter");
    await expect(transcript).not.toContainText("x² + y² = 25");
  } finally {
    await student.close();
  }
});

test("local demo direct video", async ({ browser, page: teacher }) => {
  test.skip(!process.env.PW_GPU || !process.env.LIVE_MEDIA, "Explicit local run with simulated camera and microphone");
  const student = await browser.newPage();
  try {
    const path = boardPath;
    await signInTo(teacher, ACCOUNTS.teacher, path);
    // Supply a deterministic moving video and silent audio without accessing physical devices.
    await teacher.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 320;
        canvas.height = 180;
        const ctx = canvas.getContext("2d")!;
        const media = canvas.captureStream(10);
        const audio = new AudioContext();
        media.addTrack(audio.createMediaStreamDestination().stream.getAudioTracks()[0]);
        const timer = setInterval(() => {
          if (!media.active) { clearInterval(timer); void audio.close(); return; }
          ctx.fillStyle = Date.now() % 200 < 100 ? "red" : "blue";
          ctx.fillRect(0, 0, 320, 180);
        }, 100);
        return media;
      };
    });
    await signInTo(student, ACCOUNTS.student, path);
    await expect(student.getByLabel("Live whiteboard")).toHaveAttribute("data-strokes", "6", { timeout: 45000 });
    await teacher.bringToFront();
    await teacher.getByRole("button", { name: "Start camera and mic" }).click();
    await expect(teacher.getByRole("button", { name: "Stop camera and mic" })).toBeVisible({ timeout: 35000 });
    await student.bringToFront();
    const watch = student.getByRole("button", { name: "Watch camera" });
    await expect(watch).toBeVisible({ timeout: 45000 });
    const [answer] = await Promise.all([
      student.waitForResponse(r => r.url().includes("/api/live/") && r.request().postDataJSON()?.type === "signal", { timeout: 50000 }),
      watch.click(),
    ]);
    expect(answer.status()).toBe(200);
    await expect.poll(() => student.locator("video").evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames), { timeout: 30000 }).toBeGreaterThan(2);
    const oldPeer = answer.request().postDataJSON().peer;
    const renewed = student.waitForResponse(r => r.url().includes("/api/live/") &&
      r.request().postDataJSON()?.type === "signal" && r.request().postDataJSON()?.peer !== oldPeer, { timeout: 20000 });
    await student.reload();
    expect((await renewed).status()).toBe(200);
    await expect.poll(() => student.locator("video").evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames), { timeout: 15000 }).toBeGreaterThan(2);
    await teacher.getByRole("button", { name: "Stop camera and mic" }).click();
    await expect(student.getByText("Teacher camera is off")).toBeVisible();
  } finally {
    await student.close();
  }
});

// The other tests need the practice board to stay live until this point.
test("teacher and student share a class, board, doubt, poll and attendance", shareClass);
