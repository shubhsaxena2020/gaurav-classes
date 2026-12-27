import { expect, test, type Page } from "@playwright/test";
import { ACCOUNTS, DEMO_PASSWORD, expectNoHorizontalScroll } from "./helpers";

test.skip(!!process.env.E2E_BASE_URL?.includes("vercel.app"), "Requires a shared local demo database");
test.use(process.env.PW_GPU ? { channel: "chrome", launchOptions: { args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"] } } : {});
const shots = process.env.LIVE_SHOTS;
async function signInTo(page: Page, id: string, path: string) {
  await page.goto("/login?next=" + path);
  await page.getByLabel("Mobile number or email").fill(id);
  await page.getByLabel("Password").fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(path, { timeout: 45000 });
}
async function capture(page: Page, name: string) {
  await expectNoHorizontalScroll(page);
  if (shots) {
    await expect(page.getByText("Reconnecting", { exact: true })).toHaveCount(0, { timeout: 30000 });
    await page.screenshot({ path: shots + "/" + name + ".png", animations: "disabled", style: "nextjs-portal { display: none !important }" });
  }
}

test("teacher and student share a class, board, doubt, poll and attendance", async ({ browser, page: teacher }) => {
  const second = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const student = await second.newPage();
    await signInTo(teacher, ACCOUNTS.teacher, "/classes");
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
    await expect(teacher.getByText("Demo Student", { exact: true }).first()).toBeVisible();
    const box = (await teacher.getByLabel("Draw on board").boundingBox())!;
    await teacher.mouse.move(box.x + 30, box.y + 30);
    await teacher.mouse.down();
    await teacher.mouse.move(box.x + 200, box.y + 90, { steps: 14 });
    await teacher.mouse.up();
    await expect(board).toHaveAttribute("data-strokes", "1");
    expect(await board.evaluate((el: HTMLCanvasElement) => el.getContext("2d")!.getImageData(0, 0, 1200, 675).data.some(v => v < 100))).toBe(true);
    await student.getByLabel("Message type").selectOption("doubt");
    await student.getByLabel("Message", { exact: true }).fill("Can we use a fraction?");
    await student.getByRole("button", { name: "Send", exact: true }).click();
    await expect(teacher.getByText("Can we use a fraction?")).toBeVisible();
    await teacher.getByRole("button", { name: "Mark answered" }).click();
    await expect(student.getByText("Answered", { exact: true })).toBeVisible();
    await teacher.getByLabel("Poll question").fill("25% of 80? A 10  B 20  C 30  D 40");
    await teacher.getByRole("button", { name: "Ask poll" }).click();
    await student.getByRole("button", { name: "Vote B" }).click();
    await expect(teacher.getByRole("button", { name: "Vote B" })).toContainText("100%");
    await expect(student.getByRole("button", { name: "Vote B" })).toContainText("100%");
    await student.evaluate(() => window.scrollTo(0, 0));
    await capture(student, "student-phone");
    await teacher.getByRole("button", { name: "End class", exact: true }).click();
    await teacher.getByRole("button", { name: "Finish class" }).click();
    await expect(student.getByText("Class ended", { exact: true })).toBeVisible();
    const mark = teacher.getByRole("checkbox", { name: /Demo Student/ });
    await expect(mark).toBeVisible();
    await mark.check();
    await teacher.getByRole("button", { name: "Confirm attendance" }).click();
    await expect(teacher.getByText("Attendance confirmed")).toBeVisible();
    await teacher.reload();
    await expect(teacher.getByText("Attendance confirmed")).toBeVisible();
    if (shots) {
      await teacher.setViewportSize({ width: 1366, height: 960 });
      await teacher.goto("/classes/00000000-0000-4000-8000-000000026001");
      await expect(teacher.getByLabel("Live whiteboard")).toHaveAttribute("data-strokes", "6");
      await capture(teacher, "teacher-laptop");
      await student.goto("/classes/00000000-0000-4000-8000-000000026001");
      await expect(student.getByLabel("Live whiteboard")).toHaveAttribute("data-strokes", "6");
      await capture(student, "board-phone");
    }
  } finally {
    await second.close();
  }
});

test("live dashboard and wall mode", async ({ page }) => {
  await signInTo(page, ACCOUNTS.owner, "/live");
  await expect(page.getByRole("heading", { name: /Running now/ })).toBeVisible();
  await expect(page.getByText("Speed maths · Squaring numbers")).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(800);
  await capture(page, "dashboard-laptop");
  await page.getByRole("button", { name: "Wall mode" }).click();
  await expect(page.getByRole("button", { name: "Exit wall" })).toBeVisible();
  await capture(page, "wall");
  await page.getByRole("button", { name: "Exit wall" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(page, "dashboard-phone");
});

test("local demo direct video and reception activity", async ({ browser, page: owner }) => {
  test.skip(!process.env.PW_GPU || !process.env.LIVE_MEDIA, "Explicit local run with simulated camera and microphone");
  const teacher = await browser.newPage();
  const student = await browser.newPage();
  try {
    const path = "/classes/00000000-0000-4000-8000-000000026001";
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
    await signInTo(student, ACCOUNTS.student, "/classes");
    await signInTo(owner, ACCOUNTS.owner, "/live");
    await teacher.getByRole("button", { name: "Start camera and mic" }).click();
    await expect(teacher.getByRole("button", { name: "Stop camera and mic" })).toBeVisible({ timeout: 30000 });
    await owner.waitForResponse(r => r.url().includes("/api/live?after=") && r.ok());
    const newest = owner.locator("ol[aria-live] li").first();
    const previous = await newest.getAttribute("data-event-id");
    const [start] = await Promise.all([
      student.waitForResponse(r => r.url().includes("/api/live/") && r.ok(), { timeout: 60000 }).then(() => Date.now()),
      student.goto(path, { waitUntil: "domcontentloaded" }),
    ]);
    await expect(newest).not.toHaveAttribute("data-event-id", previous!);
    await expect(newest).toContainText("Student joined a class");
    console.log("Viewer activity delay in ms", Date.now() - start);
    await owner.close();
    for (const p of [teacher, student]) p.on("response", response => {
      if (!response.url().includes("/api/live/")) return;
      const type = response.request().postDataJSON()?.type;
      if (type !== "sync" || !response.ok()) console.log(p === teacher ? "Host" : "Viewer", type, response.status());
    });
    await student.getByRole("button", { name: "Watch camera" }).click();
    await expect(student.getByRole("button", { name: "Leave camera" })).toBeVisible();
    await expect.poll(() => student.locator("video").evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 45000 }).toBeGreaterThan(0);
    await teacher.getByRole("button", { name: "Stop camera and mic" }).click();
    await expect(student.getByText("Teacher camera is off")).toBeVisible();
  } finally {
    await teacher.close();
    await student.close();
  }
});
