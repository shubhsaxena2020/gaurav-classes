import { test, expect, type Browser } from "@playwright/test";
import { ACCOUNTS, expectNoHorizontalScroll, loginAs } from "./helpers";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const MATHS10 = id(301);
const NOTE = { aaravShared: id(2102), aaravPrivate: id(2105), diyaPending: id(2103), demoPrivate: id(2101) };

// Demo mode keeps data in memory per serverless instance, so write-then-read flows only run on a single server.
const deployed = (process.env.E2E_BASE_URL ?? "").includes("vercel.app");

async function inNewContext(browser: Browser, who: string, lang: "en" | "hi" | "default" = "en") {
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const page = await ctx.newPage();
  await loginAs(page, who, lang === "default" ? "default" : lang);
  return { ctx, page };
}

const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");
const EXE = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(58), Buffer.from("This program cannot be run in DOS mode.")]);

// ---------------------------------------------------------------------------------------------
test.describe("announcements by scope", () => {
  test("seeded notices reach exactly the right students and parents (home is still JavaScript-free)", async ({ browser }) => {
    const gn = await inNewContext(browser, ACCOUNTS.student, "en");
    await gn.page.goto("/home");
    const box = gn.page.getByTestId("home-notices");
    await expect(box).toContainText("Centre closed on Sunday"); // all branches
    await expect(box).toContainText("Geeta Nagar: parent meeting on Saturday"); // own branch
    await expect(box).toContainText("Class 10 Morning: bring your geometry box"); // own batch
    await expect(box).not.toContainText("Class 12 Science: lab record due"); // same branch, other batch
    await expect(box).not.toContainText("Kalyanpur: new commerce test series"); // other branch
    // No client JavaScript was shipped for the page.
    expect(await gn.page.evaluate(() => document.querySelectorAll("script[src]").length)).toBe(0);
    await gn.ctx.close();

    const kp = await inNewContext(browser, "9000000022", "en");
    await kp.page.goto("/home");
    const kbox = kp.page.getByTestId("home-notices");
    await expect(kbox).toContainText("Centre closed on Sunday");
    await expect(kbox).toContainText("Kalyanpur: new commerce test series");
    await expect(kbox).not.toContainText("Geeta Nagar: parent meeting");
    await expect(kbox).not.toContainText("Class 10 Morning");
    await kp.ctx.close();

    const parent = await inNewContext(browser, ACCOUNTS.parent, "en");
    await parent.page.goto("/home");
    await expect(parent.page.getByTestId("home-notices")).toContainText("Class 10 Morning: bring your geometry box");
    await expect(parent.page.getByTestId("home-notices")).not.toContainText("Kalyanpur: new commerce test series");
    await parent.ctx.close();
  });

  test("a teacher posts to a batch and a student of that batch sees it; another batch does not", async ({ browser }) => {
    test.skip(deployed, "write-then-read needs a single server instance");
    const title = `E2E notice ${Date.now()}`;
    const t = await inNewContext(browser, ACCOUNTS.teacher, "en");
    await t.page.goto("/announcements");
    await t.page.getByLabel("Who should see it").selectOption("batch");
    await t.page.getByLabel("Batch", { exact: true }).selectOption(MATHS10);
    await t.page.getByLabel("Title").fill(title);
    await t.page.getByLabel("Message").fill("Bring your calculators tomorrow.");
    await t.page.getByRole("button", { name: "Post" }).click();
    await expect(t.page.getByText("Announcement posted.")).toBeVisible();
    await expect(t.page.getByTestId("announcement-list")).toContainText(title);
    // The WhatsApp list for this notice has one link per family.
    await t.page.getByRole("link", { name: "Share on WhatsApp" }).first().click();
    await expect(t.page.getByTestId("wa-list")).toBeVisible();
    expect(await t.page.getByTestId("wa-list").locator("a[href^='https://wa.me/91']").count()).toBe(3);
    await t.ctx.close();

    const s = await inNewContext(browser, ACCOUNTS.student, "hi");
    await s.page.goto("/home");
    await expect(s.page.getByTestId("home-notices")).toContainText(title);
    await expect(s.page.getByText("सूचनाएँ").first()).toBeVisible();
    await s.ctx.close();
    const other = await inNewContext(browser, "9000000022", "en");
    await other.page.goto("/home");
    await expect(other.page.getByTestId("home-notices")).not.toContainText(title);
    await other.ctx.close();
  });
});

// ---------------------------------------------------------------------------------------------
test.describe("student notes", () => {
  test("a renamed .exe is refused; a real PDF is saved private; another student cannot open it", async ({ browser }) => {
    test.skip(deployed, "write-then-read needs a single server instance");
    const s = await inNewContext(browser, ACCOUNTS.student, "en");
    await s.page.goto("/learn/notes");
    await s.page.getByLabel("Title").fill("Totally a PDF");
    await s.page.locator("input[name=file]").setInputFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: EXE });
    await s.page.getByRole("button", { name: "Save note" }).click();
    await expect(s.page.getByRole("alert")).toContainText("Only PDF, PNG or JPEG files are accepted.");
    await expect(s.page.getByText("Totally a PDF")).toHaveCount(0);

    const title = `E2E private ${Date.now()}`;
    await s.page.getByLabel("Title").fill(title);
    await s.page.locator("input[name=file]").setInputFiles({ name: "mine.pdf", mimeType: "application/pdf", buffer: PDF });
    await s.page.getByRole("button", { name: "Save note" }).click();
    await expect(s.page.getByText("Note saved.")).toBeVisible();
    const mine = s.page.getByTestId("my-notes").locator("li", { hasText: title });
    await expect(mine).toContainText("Only you");
    const href = await mine.getByRole("link", { name: title }).getAttribute("href");
    expect(href).toMatch(/^\/api\/notes\/[0-9a-f-]{36}\/file$/);
    // The owner can open it ...
    const own = await s.page.request.get(href!, { maxRedirects: 0 });
    expect(own.status()).toBe(302);
    // ... a student of another branch gets a plain 404, and so does a teacher (private notes are not in any staff view).
    const other = await inNewContext(browser, "9000000022", "en");
    expect((await other.page.request.get(href!, { maxRedirects: 0 })).status()).toBe(404);
    await other.ctx.close();
    const t = await inNewContext(browser, ACCOUNTS.teacher, "en");
    expect((await t.page.request.get(href!, { maxRedirects: 0 })).status()).toBe(404);
    await t.ctx.close();
    await s.ctx.close();
  });

  test("seeded notes: classmates' shared note is visible, private ones are not; a teacher approves a pending one", async ({ browser }) => {
    test.skip(deployed, "write-then-read needs a single server instance");
    const s = await inNewContext(browser, ACCOUNTS.student, "en");
    await s.page.goto("/learn/notes");
    await expect(s.page.getByTestId("shared-notes")).toContainText("Algebra summary");
    await expect(s.page.getByTestId("shared-notes")).not.toContainText("My doubts list"); // Aarav's private note
    await expect(s.page.getByTestId("shared-notes")).not.toContainText("Physics numericals"); // another batch
    await expect(s.page.getByTestId("my-notes")).toContainText("My formula sheet");
    expect((await s.page.request.get(`/api/notes/${NOTE.aaravShared}/file`, { maxRedirects: 0 })).status()).toBe(302);
    expect((await s.page.request.get(`/api/notes/${NOTE.aaravPrivate}/file`, { maxRedirects: 0 })).status()).toBe(404);
    expect((await s.page.request.get(`/api/notes/${NOTE.diyaPending}/file`, { maxRedirects: 0 })).status()).toBe(404);
    await s.ctx.close();

    const t = await inNewContext(browser, ACCOUNTS.teacher, "en");
    await t.page.goto("/notes");
    await expect(t.page.getByTestId("notes-pending")).toContainText("Geometry theorems");
    await expect(t.page.locator("main")).not.toContainText("My doubts list");
    expect((await t.page.request.get(`/api/notes/${NOTE.diyaPending}/file`, { maxRedirects: 0 })).status()).toBe(302);
    await t.page.getByTestId("notes-pending").locator("div", { hasText: "Geometry theorems" }).getByRole("button", { name: "Share with batch" }).first().click();
    await expect(t.page.getByTestId("notes-shared")).toContainText("Geometry theorems");
    await t.ctx.close();

    const s2 = await inNewContext(browser, ACCOUNTS.student, "en");
    await s2.page.goto("/learn/notes");
    await expect(s2.page.getByTestId("shared-notes")).toContainText("Geometry theorems");
    await s2.ctx.close();
  });
});

// ---------------------------------------------------------------------------------------------
test.describe("reports", () => {
  test("collections report shows totals and the CSV matches; branch admin is limited to their branch", async ({ browser }) => {
    const o = await inNewContext(browser, ACCOUNTS.owner, "en");
    await o.page.goto("/reports?r=collections");
    await expect(o.page.getByTestId("rep-net")).toBeVisible();
    const shownNet = await o.page.getByTestId("rep-net").innerText();
    const csv = await o.page.request.get(`/reports/export?kind=collections&from=${new Date().toISOString().slice(0, 8)}01&to=${new Date().toISOString().slice(0, 10)}`);
    expect(csv.status()).toBe(200);
    expect(csv.headers()["content-type"]).toContain("text/csv");
    expect(csv.headers()["content-disposition"]).toContain("attachment");
    const text = (await csv.text()).replace(/^﻿/, "").trim().split("\r\n");
    expect(text[0]).toBe("Date,Branch,Mode,Receipts,Received (INR),Refunded (INR),Net (INR)");
    const total = text.at(-1)!.split(",");
    expect(total[0]).toBe("Total");
    const rupees = Number(total[6]);
    expect(shownNet.replace(/[₹,\s]/g, "")).toBe(String(rupees));
    await o.page.goto("/reports?r=dues");
    await expect(o.page.getByTestId("rep-dues-total")).toBeVisible();
    await o.page.goto("/reports?r=attendance");
    await expect(o.page.getByTestId("attendance-table")).toBeVisible();
    await o.ctx.close();

    const kp = await inNewContext(browser, ACCOUNTS.adminKalyanpur, "en");
    await kp.page.goto("/reports?r=attendance");
    await expect(kp.page.getByTestId("attendance-table")).toContainText("Class 12 Commerce A");
    await expect(kp.page.getByTestId("attendance-table")).not.toContainText("Class 10 Morning");
    const dues = await kp.page.request.get("/reports/export?kind=dues");
    expect(dues.status()).toBe(200);
    expect(await dues.text()).not.toContain("Aarav Demo Sharma");
    await kp.ctx.close();

    // Teachers, students and parents cannot reach reports or the export.
    for (const who of [ACCOUNTS.teacher, ACCOUNTS.student, ACCOUNTS.parent]) {
      const x = await inNewContext(browser, who, "en");
      expect((await x.page.request.get("/reports/export?kind=dues", { maxRedirects: 0 })).status()).not.toBe(200);
      await x.ctx.close();
    }
  });
});

// ---------------------------------------------------------------------------------------------
test.describe("AI helpers", () => {
  test("with AI switched off the screen says so clearly and nothing is drafted", async ({ browser }) => {
    const kp = await inNewContext(browser, ACCOUNTS.adminKalyanpur, "en");
    await kp.page.goto("/fees/reminders");
    await expect(kp.page.getByTestId("ai-off-notice")).toContainText("switched off");
    await kp.page.getByRole("button", { name: "Write drafts" }).click();
    await expect(kp.page.getByTestId("ai-message")).toContainText("AI helpers are switched off for this branch");
    await expect(kp.page.getByTestId("reminder-drafts")).toHaveCount(0);
    await kp.ctx.close();
    const kt = await inNewContext(browser, "9000000013", "en"); // Kalyanpur teacher
    await kt.page.goto("/tests/ai");
    await expect(kt.page.getByTestId("ai-off-notice")).toBeVisible();
    await kt.page.locator("textarea[name=notes]").fill("x".repeat(300));
    await kt.page.getByRole("button", { name: "Draft questions" }).click();
    await expect(kt.page.getByTestId("ai-message")).toContainText("switched off");
    await kt.ctx.close();
  });

  test("fee-reminder drafts in Hindi with WhatsApp links (demo writer)", async ({ browser }) => {
    test.skip(deployed, "uses a server action whose result needs a single server instance");
    const a = await inNewContext(browser, ACCOUNTS.adminGeeta, "en");
    await a.page.goto("/fees/reminders");
    await a.page.getByLabel("Language").selectOption("hi");
    await a.page.getByRole("button", { name: "Write drafts" }).click();
    const box = a.page.getByTestId("reminder-drafts");
    await expect(box).toContainText("Demo writer");
    await expect(box).toContainText("गौरव क्लासेस");
    expect(await box.locator("a[href^='https://wa.me/91']").count()).toBeGreaterThan(2);
    await a.ctx.close();
  });

  test("MCQ drafts stay drafts until a teacher approves; approval puts them in the question bank", async ({ browser }) => {
    test.skip(deployed, "write-then-read needs a single server instance");
    const t = await inNewContext(browser, ACCOUNTS.teacher, "en");
    await t.page.goto("/tests/ai");
    const notes =
      "Light travels in straight lines, a fact called the rectilinear propagation of light. A shadow forms when an opaque object blocks the light. Reflection is the bouncing back of light from a polished surface. The angle of incidence equals the angle of reflection in every case. Refraction is the bending of light when it passes from one medium to another. A convex lens converges parallel rays to a single point called the focus. White light splits into seven colours when it passes through a glass prism.";
    await t.page.locator("textarea[name=notes]").fill(notes);
    await t.page.getByLabel("Chapter", { exact: true }).fill("Light");
    await t.page.getByRole("button", { name: "Draft questions" }).click();
    await expect(t.page.getByText(/draft questions saved below/)).toBeVisible();
    const list = t.page.getByTestId("draft-list");
    const first = list.locator("li").first();
    await expect(first).toContainText("Draft");
    const question = (await first.locator("p").first().innerText()).replace("Complete the statement: ", "").slice(0, 25);
    // Not in the bank yet.
    await t.page.goto("/tests/bank");
    await expect(t.page.locator("main")).not.toContainText(question);
    await t.page.goto("/tests/ai");
    await t.page.getByTestId("draft-list").locator("li").first().getByRole("button", { name: "Approve into the bank" }).click();
    await expect(t.page.getByText("In the bank").first()).toBeVisible();
    await t.page.goto("/tests/bank");
    await expect(t.page.locator("main")).toContainText(question);
    await t.ctx.close();
  });

  test("AI settings: owner flips a switch and the provider is shown as the demo writer", async ({ browser }) => {
    test.skip(deployed, "write-then-read needs a single server instance");
    const o = await inNewContext(browser, ACCOUNTS.owner, "en");
    await o.page.goto("/ai");
    await expect(o.page.getByTestId("ai-provider")).toContainText("Demo writer");
    const sw = o.page.getByRole("button", { name: "Switch on Fee-reminder drafts for Kakadeo" });
    await sw.click();
    await expect(o.page.getByRole("button", { name: "Switch off Fee-reminder drafts for Kakadeo" })).toBeVisible();
    await o.page.getByRole("button", { name: "Switch off Fee-reminder drafts for Kakadeo" }).click();
    await expect(o.page.getByRole("button", { name: "Switch on Fee-reminder drafts for Kakadeo" })).toBeVisible();
    await o.ctx.close();
    const t = await inNewContext(browser, ACCOUNTS.teacher, "en");
    await t.page.goto("/ai");
    await expect(t.page).toHaveURL(/\/forbidden|\/portal/);
    await t.ctx.close();
  });
});

// ---------------------------------------------------------------------------------------------
for (const lang of ["hi", "en"] as const) {
  test(`new student screens have no horizontal scroll at 360 px (${lang}) @mobile`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await loginAs(page, ACCOUNTS.student, lang);
    for (const [path, ready] of [
      ["/home", "home-notices"],
      ["/learn/notes", "my-notes"],
    ] as const) {
      await page.goto(path);
      await page.getByTestId(ready).waitFor();
      await expectNoHorizontalScroll(page);
    }
  });
  test(`parent home with notices has no horizontal scroll at 360 px (${lang}) @mobile`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await loginAs(page, ACCOUNTS.parent, lang);
    await page.goto("/home");
    await page.getByTestId("home-notices").waitFor();
    await expectNoHorizontalScroll(page);
  });
}

test("home notices and notes page in Hindi", async ({ browser }) => {
  const s = await inNewContext(browser, ACCOUNTS.student, "hi");
  await s.page.goto("/home");
  await expect(s.page.getByRole("heading", { name: "सूचनाएँ" })).toBeVisible();
  await s.page.goto("/learn/notes");
  await expect(s.page.getByRole("heading", { name: "मेरे नोट्स" })).toBeVisible();
  await expect(s.page.getByRole("button", { name: "नोट सहेजें" })).toBeVisible();
  await s.ctx.close();
});
