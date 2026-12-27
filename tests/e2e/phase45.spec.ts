import { test, expect, type Browser } from "@playwright/test";
import { ACCOUNTS, loginAs, openTimetableOption } from "./helpers";
import { signFileToken } from "../../src/server/storage/token";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FOUNDATION = id(305);
const MATHS10 = id(301);
const ITEM = { video: id(1601), notes: id(1602), draft: id(1603), scheduled: id(1604), kpNotes: id(1605) };
const PHYSICS_TEACHER = "9000000012";
const STUDENT2 = "9000000022";

// Demo mode keeps data in memory per serverless instance, so write-then-read flows only run on a single server.
const deployed = (process.env.E2E_BASE_URL ?? "").includes("vercel.app");

async function loginInNewContext(browser: Browser, who: string) {
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const page = await ctx.newPage();
  await loginAs(page, who);
  return { ctx, page };
}

test("teacher marks a 40-student sheet in 30 seconds or less @mobile", async ({ page }) => {
  // It saves today's sheet for a seeded demo batch, so it can only run once against a database that keeps its data.
  test.skip(deployed, "writes today's attendance for a seeded batch: not repeatable on a real database");
  await loginAs(page, ACCOUNTS.teacher);
  const started = Date.now();
  await page.goto(`/attendance/${FOUNDATION}`);
  await expect(page.getByTestId("roster").getByRole("button")).toHaveCount(40);
  // Everyone defaults to present.
  await expect(page.getByTestId("attendance-summary")).toContainText("40 present");
  for (const n of ["04", "11", "12", "27", "33"]) await page.getByRole("button", { name: new RegExp(`Demo Pupil ${n} `) }).click(); // absent
  for (const n of ["08", "21"]) {
    const b = page.getByRole("button", { name: new RegExp(`Demo Pupil ${n} `) });
    await b.click();
    await b.click(); // absent then late
  }
  await expect(page.getByTestId("attendance-summary")).toContainText("33 present");
  await expect(page.getByTestId("attendance-summary")).toContainText("5 absent");
  await expect(page.getByTestId("attendance-summary")).toContainText("2 late");
  await page.getByRole("button", { name: "Save attendance" }).click();
  await expect(page.getByText("Saved: 33 present, 5 absent, 2 late.")).toBeVisible();
  const seconds = (Date.now() - started) / 1000;
  console.log(`MARK-40 elapsed: ${seconds.toFixed(1)} s (open sheet, 7 taps, save, confirmation)`);
  expect(seconds).toBeLessThanOrEqual(30);
  // The monthly view reflects the save: a student absent today has 0% this month and is flagged.
  await page.goto(`/attendance/${FOUNDATION}/report`);
  const row = page.locator("tr", { hasText: "Demo Pupil 04" });
  await expect(row).toContainText("0%");
  await expect(row).toContainText("low");
  await expect(page.locator("tr", { hasText: "Demo Pupil 08" })).toContainText("100%"); // late counts as attended
  // No horizontal scroll on the sheet.
  await page.goto(`/attendance/${FOUNDATION}`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("a teacher cannot mark a batch they do not teach", async ({ page }) => {
  await loginAs(page, PHYSICS_TEACHER);
  const res = await page.goto(`/attendance/${MATHS10}`);
  expect(res?.status()).toBe(404);
  const res2 = await page.goto(`/content/${MATHS10}`);
  expect(res2?.status()).toBe(404);
  await page.goto("/content");
  const classes = page.getByRole("combobox", { name: "Filter by class" });
  await expect(classes).toBeVisible();
  await classes.selectOption(id(302));
  await expect(classes.locator("option:checked")).toContainText("Class 12 Science Evening");
  await expect(page.getByText("Class 10 Morning")).toHaveCount(0);
});

test("timetable: clashing classes are refused (batch and teacher)", async ({ page }) => {
  await loginAs(page, ACCOUNTS.adminGeeta);
  await page.goto("/timetable");
  await expect(page.getByTestId("week")).toBeVisible();
  await openTimetableOption(page, "Weekly classes");
  await page.locator("select[name=batchId]").selectOption({ label: "Class 10 Morning" });
  await page.locator("select[name=weekday]").selectOption("1");
  await page.locator("input[name=start]").fill("08:00");
  await page.locator("input[name=end]").fill("09:30");
  await page.getByRole("button", { name: "Add class", exact: true }).click();
  await expect(page.locator("p[role=alert]")).toContainText("Clash:");
  await expect(page.locator("p[role=alert]")).toContainText("already has a class");
  // Teacher clash: same teacher, another batch, overlapping Monday 17:00-18:30.
  await page.locator("select[name=batchId]").selectOption({ label: "Class 9 Foundation" });
  await page.locator("select[name=teacherId]").selectOption({ label: "Demo Teacher Maths" });
  await page.locator("input[name=start]").fill("17:30");
  await page.locator("input[name=end]").fill("18:00");
  await page.getByRole("button", { name: "Add class", exact: true }).click();
  await expect(page.locator("p[role=alert]")).toContainText("already teaches");
  // Typed values survive the error.
  await expect(page.locator("input[name=start]")).toHaveValue("17:30");
});

test("student sees published items only and the watermark in the player", async ({ page }) => {
  await loginAs(page, ACCOUNTS.student);
  await page.goto("/learn");
  await expect(page.getByRole("heading", { name: "My study material" })).toBeVisible();
  await expect(page.getByText("Algebra notes (PDF)")).toBeVisible();
  await expect(page.getByText("Linear equations in one variable")).toBeVisible();
  await expect(page.getByText("Algebra DPP 1 (draft)")).toHaveCount(0);
  await expect(page.getByText("Triangles and similarity")).toHaveCount(0);
  // Hidden items are 404 even by direct URL.
  for (const hidden of [ITEM.draft, ITEM.scheduled, ITEM.kpNotes]) {
    const res = await page.goto(`/learn/item/${hidden}`);
    expect(res?.status(), `item ${hidden}`).toBe(404);
  }
  await page.goto(`/learn/item/${ITEM.video}`);
  const frame = page.locator("iframe[title='Lecture video']");
  await expect(frame).toHaveAttribute("src", /^https:\/\/www\.youtube-nocookie\.com\/embed\/M7lc1UVf-VE\?.*rel=0/);
  const mark = page.getByTestId("watermark");
  await expect(mark).toBeVisible();
  await expect(mark).toContainText("Demo Student");
  await expect(mark).toContainText("••0021");
  // The watermark sits inside the player area.
  const box = await page.getByTestId("player-box").boundingBox();
  const wm = await mark.boundingBox();
  expect(box && wm && wm.x >= box.x - 1 && wm.y >= box.y - 1 && wm.x + wm.width <= box.x + box.width + 1 && wm.y + wm.height <= box.y + box.height + 1).toBe(true);
});

test("notes: batch A student cannot reach batch B's file by API or by signed link; expired and forged links fail", async ({ page, browser }) => {
  await loginAs(page, ACCOUNTS.student); // batch A (Class 10 Morning, Geeta)
  const api = page.request;
  // Signed out requests are refused outright.
  const anon = await (await browser.newContext({ baseURL: test.info().project.use.baseURL })).request.get(`/api/content/${ITEM.notes}/file`, { maxRedirects: 0 });
  expect(anon.status()).toBe(401);
  // Own item: a redirect to a signed link, which serves the PDF.
  const own = await api.get(`/api/content/${ITEM.notes}/file`, { maxRedirects: 0 });
  expect(own.status()).toBe(302);
  const ownLink = own.headers()["location"];
  expect(ownLink).toMatch(/\/api\/files\//);
  const pdf = await api.get(ownLink);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toContain("application/pdf");
  expect((await pdf.body()).subarray(0, 5).toString("latin1")).toBe("%PDF-");
  // Batch B's item through the API: not found. Draft and scheduled items too.
  for (const other of [ITEM.kpNotes, ITEM.draft, ITEM.scheduled]) expect((await api.get(`/api/content/${other}/file`, { maxRedirects: 0 })).status(), other).toBe(404);
  // A signed link issued to batch B's student, used by batch A's student: refused.
  const b = await loginInNewContext(browser, STUDENT2);
  const bRes = await b.ctx.request.get(`/api/content/${ITEM.kpNotes}/file`, { maxRedirects: 0 });
  expect(bRes.status()).toBe(302);
  const bLink = bRes.headers()["location"];
  expect((await b.ctx.request.get(bLink)).status()).toBe(200);
  expect((await api.get(bLink)).status()).toBe(403);
  await b.ctx.close();
  // Forged link: tampered payload fails the signature.
  const [payload, sig] = ownLink.split("/api/files/")[1].split(".");
  const forged = JSON.parse(Buffer.from(payload, "base64url").toString());
  forged.k = "demo/accounts-notes.pdf";
  expect((await api.get(`/api/files/${Buffer.from(JSON.stringify(forged)).toString("base64url")}.${sig}`)).status()).toBe(400);
  expect((await api.get("/api/files/not-a-token")).status()).toBe(400);
  // Expired link (needs the server's signing secret, which only local and CI runs share).
  if (!deployed) {
    const user = JSON.parse(Buffer.from(ownLink.split("/api/files/")[1].split(".")[0], "base64url").toString()).u as string;
    const expired = signFileToken({ key: "demo/algebra-notes.pdf", userId: user, disposition: "inline", now: Date.now() - 11 * 60_000 });
    expect((await api.get(`/api/files/${expired}`)).status()).toBe(410);
    const fresh = signFileToken({ key: "demo/algebra-notes.pdf", userId: user, disposition: "inline" });
    expect((await api.get(`/api/files/${fresh}`)).status()).toBe(200);
  }
});

test("teacher uploads a PDF, schedules and publishes it; the student sees it only once live", async ({ page, browser }) => {
  test.skip(deployed, "stateful flow: needs a single server instance");
  await loginAs(page, ACCOUNTS.teacher);
  await page.goto(`/content/${MATHS10}`);
  await page.getByRole("button", { name: "Add material" }).click();
  await page.getByRole("combobox", { name: "Chapter", exact: true }).selectOption("");
  await page.getByLabel("New chapter name").fill("E2E chapter");
  const file = page.getByLabel("Choose files");
  await file.setInputFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("MZinvalid") });
  await page.getByRole("button", { name: "Save for later" }).click();
  await expect(page.getByText(/Choose a real PDF/)).toBeVisible();
  await page.getByRole("button", { name: "Remove notes.pdf" }).click();
  await file.setInputFiles({ name: "E2E uploaded notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\\n%%EOF") });
  await page.getByRole("button", { name: "Save for later" }).click();
  await expect(page.getByText(/Saved for later/)).toBeVisible();
  const row = page.getByTestId("content-item").filter({ hasText: "E2E uploaded notes" });
  await expect(row).toContainText("Not shared");

  const s = await loginInNewContext(browser, ACCOUNTS.student);
  await s.page.goto("/learn");
  await expect(s.page.getByRole("heading", { name: "My study material" })).toBeVisible();
  await expect(s.page.getByText("E2E uploaded notes")).toHaveCount(0);

  await row.getByRole("button", { name: "Edit" }).click();
  await row.getByLabel("Share at (India time)").fill("2099-01-01T12:00");
  await row.getByRole("button", { name: "Schedule", exact: true }).click();
  await expect(row).toContainText("Scheduled for");
  await row.getByRole("button", { name: "Share now" }).click();
  await expect(row).toContainText("Shared");
  await s.page.reload();
  await expect(s.page.getByText("E2E uploaded notes")).toBeVisible();
  await row.getByRole("button", { name: "Stop sharing" }).click();
  await expect(row).toContainText("Not shared");
  await s.page.reload();
  await expect(s.page.getByText("E2E uploaded notes")).toHaveCount(0);
  await s.ctx.close();
});

test("the dark sidebar runs the full page height and the mobile drawer still works", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await loginAs(page, ACCOUNTS.adminGeeta);
  await page.goto(`/attendance/${FOUNDATION}`);
  await expect(page.getByTestId("roster")).toBeVisible();
  const { doc, side } = await page.evaluate(() => {
    const col = document.querySelector("aside")!.parentElement!;
    return { doc: document.documentElement.scrollHeight, side: col.getBoundingClientRect().height };
  });
  expect(doc).toBeGreaterThan(900); // the page really is taller than the viewport
  expect(side).toBeGreaterThanOrEqual(doc - 1);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/attendance");
  await expect(page.locator("aside").first()).toBeHidden();
  await page.getByTestId("tab-more").click(); // R1: the phone menu is the More sheet of the bottom tab bar
  await expect(page.getByRole("dialog", { name: "All pages" })).toBeVisible();
  await page.getByRole("dialog").getByRole("link", { name: "Timetable" }).click();
  await expect(page).toHaveURL(/\/timetable/);
});
