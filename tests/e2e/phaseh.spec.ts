import { test, expect, type Browser, type Page } from "@playwright/test";
import { ACCOUNTS, loginAs } from "./helpers";

// Demo data lives in memory per server instance, so write-then-read flows only run against a single local server.
const deployed = (process.env.E2E_BASE_URL ?? "").includes("vercel.app");

/** A context with JavaScript switched off, signed in as `who` (the student and parent request forms must work like that). */
async function jsFree(browser: Browser, who: string) {
  const withJs = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const p = await withJs.newPage();
  await loginAs(p, who);
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, javaScriptEnabled: false });
  await ctx.addCookies(await withJs.cookies());
  await withJs.close();
  return { ctx, page: await ctx.newPage() };
}

async function staff(browser: Browser, who: string) {
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const page = await ctx.newPage();
  await loginAs(page, who);
  return { ctx, page };
}

const day = (n: number) => new Date(Date.now() + n * 86_400_000 + 5.5 * 3_600_000).toISOString().slice(0, 10);

async function open(page: Page, panel: string) {
  await page.goto("/requests");
  const f = page.getByTestId(`panel-${panel}`);
  await f.locator("summary").click();
  return f;
}

test.describe("phase H: leave, correction, certificate and complaint requests", () => {
  test.skip(deployed, "write-then-read needs a single server instance");
  test.describe.configure({ mode: "serial" });

  test("a student sends a leave request with no JavaScript; the teacher approves it; the student reads the reply", async ({ browser }) => {
    const s = await jsFree(browser, ACCOUNTS.student);
    const f = await open(s.page, "leave");
    await f.locator('input[name="from"]').fill(day(3));
    await f.locator('input[name="to"]').fill(day(4));
    await f.locator('select[name="leaveKind"]').selectOption("medical");
    await f.locator('textarea[name="reason"]').fill("Viral fever, doctor advised rest");
    await s.page.getByRole("button", { name: "Send leave request" }).click();
    await expect(s.page.getByTestId("flash-notice")).toContainText("Leave request sent");
    const mine = s.page.getByTestId("my-request").first();
    await expect(mine).toContainText("Pending");
    await expect(mine).toContainText("Viral fever");

    // The teacher of the batch sees it and approves it with a note.
    const t = await staff(browser, ACCOUNTS.teacher);
    await t.page.goto("/approvals");
    const item = t.page.getByTestId("approval-item").filter({ hasText: "Viral fever" }).first();
    await expect(item).toBeVisible();
    await item.getByRole("link", { name: "Review" }).click();
    await t.page.locator('textarea[name="note"]').fill("Get well soon");
    await t.page.getByRole("button", { name: "Approve" }).click();
    await expect(t.page.getByTestId("flash-notice")).toContainText("approved");
    await expect(t.page.getByTestId("request-status")).toContainText("Approved");
    await t.ctx.close();

    // The student sees the decision, and the notification, with scripts off.
    await s.page.goto("/requests");
    const after = s.page.getByTestId("my-request").first();
    await expect(after).toContainText("Approved");
    await expect(after).toContainText("Get well soon");
    await expect(after.getByRole("button", { name: "Withdraw" })).toHaveCount(0);
    await s.page.goto("/inbox");
    await expect(s.page.getByTestId("inbox-item").first()).toContainText("Leave request approved");
    await s.ctx.close();
  });

  test("a request can be withdrawn while pending; a rejection needs a note and changes nothing", async ({ browser }) => {
    const s = await jsFree(browser, ACCOUNTS.student);
    let f = await open(s.page, "leave");
    await f.locator('input[name="from"]').fill(day(10));
    await f.locator('input[name="to"]').fill(day(10));
    await f.locator('textarea[name="reason"]').fill("Cousin wedding to withdraw");
    await s.page.getByRole("button", { name: "Send leave request" }).click();
    await expect(s.page.getByTestId("my-request").first()).toContainText("Cousin wedding to withdraw");
    await s.page.getByTestId("my-request").first().getByRole("button", { name: "Withdraw" }).click();
    await expect(s.page.getByTestId("flash-notice")).toContainText("withdrawn");
    await expect(s.page.getByTestId("my-request").first()).toContainText("Withdrawn");

    f = await open(s.page, "leave");
    await f.locator('input[name="from"]').fill(day(12));
    await f.locator('input[name="to"]').fill(day(12));
    await f.locator('textarea[name="reason"]').fill("Trip that will be rejected");
    await s.page.getByRole("button", { name: "Send leave request" }).click();
    const a = await staff(browser, ACCOUNTS.adminGeeta);
    await a.page.goto("/approvals");
    await a.page.getByTestId("approval-item").filter({ hasText: "Trip that will be rejected" }).getByRole("link", { name: "Review" }).click();
    await a.page.getByRole("button", { name: "Reject" }).click();
    await expect(a.page.getByTestId("flash-error")).toContainText("note");
    await a.page.locator('textarea[name="note"]').fill("Exams are close");
    await a.page.getByRole("button", { name: "Reject" }).click();
    await expect(a.page.getByTestId("request-status")).toContainText("Rejected");
    await a.ctx.close();
    await s.page.goto("/requests");
    await expect(s.page.getByTestId("my-request").first()).toContainText("Exams are close");
    await s.ctx.close();
  });

  test("a parent can only send requests for their own child, and another family's requests are not readable", async ({ browser }) => {
    const p = await jsFree(browser, ACCOUNTS.parent);
    const f = await open(p.page, "grievance");
    await f.locator('select[name="category"]').selectOption("fees");
    await f.locator('textarea[name="text"]').fill("Receipt for last month shows a wrong amount");
    await p.page.getByRole("button", { name: "Send complaint" }).click();
    await expect(p.page.getByTestId("flash-notice")).toContainText("complaint was sent");
    const demoChild = await p.page.locator('input[name="child"]').first().inputValue();

    // Parent two (another family, another branch) forges a post for the first parent's child: refused, nothing created.
    const q = await jsFree(browser, ACCOUNTS.parent2);
    const forged = await q.ctx.request.post("/api/requests/create", { form: { kind: "grievance", child: demoChild, category: "other", text: "I am not this child's parent", back: "/requests" }, maxRedirects: 0 });
    expect(forged.status()).toBe(303);
    expect(decodeURIComponent(forged.headers()["location"] ?? "")).toContain("your own child");
    await q.page.goto("/requests");
    await expect(q.page.getByTestId("my-request")).toHaveCount(0);
    await q.ctx.close();

    // The complaint is for admins: the branch admin answers it, the teacher never sees it, the other branch's admin gets nothing.
    const t = await staff(browser, ACCOUNTS.teacher);
    await t.page.goto("/approvals?kind=grievance");
    await expect(t.page.getByTestId("approval-item")).toHaveCount(0);
    await t.ctx.close();
    const a = await staff(browser, ACCOUNTS.adminGeeta);
    await a.page.goto("/approvals?kind=grievance");
    const href = await a.page.getByTestId("approval-item").filter({ hasText: "wrong amount" }).getByRole("link", { name: "Review" }).getAttribute("href");
    expect(href).toMatch(/^\/approvals\//);
    const k = await staff(browser, ACCOUNTS.adminKalyanpur);
    await k.page.goto("/approvals");
    await expect(k.page.getByText("wrong amount")).toHaveCount(0);
    const direct = await k.page.goto(href!);
    expect(direct?.status()).toBe(404);
    await k.ctx.close();
    await a.page.goto(href!);
    await a.page.locator('textarea[name="note"]').fill("Corrected the receipt, sorry for the mix-up");
    await a.page.getByRole("button", { name: "Reply and close" }).click();
    await expect(a.page.getByTestId("request-status")).toContainText("Closed");
    await a.ctx.close();
    await p.page.goto("/requests");
    await expect(p.page.getByTestId("my-request").first()).toContainText("Corrected the receipt");
    await p.ctx.close();
  });

  test("a correction request for a marked class is approved and changes exactly that mark", async ({ browser }) => {
    const s = await jsFree(browser, ACCOUNTS.student);
    const f = await open(s.page, "correction");
    const sel = f.locator('select[name="sheetId"]');
    const label = (await sel.locator("option").first().textContent()) ?? "";
    const current = /marked (\w+)/.exec(label)?.[1] ?? "present";
    const wanted = current === "present" ? "absent" : "present";
    await f.locator('select[name="to"]').selectOption(wanted);
    await f.locator('textarea[name="reason"]').fill("The register is wrong for this class");
    await s.page.getByRole("button", { name: "Send correction request" }).click();
    await expect(s.page.getByTestId("flash-notice")).toContainText("Correction request sent");
    const a = await staff(browser, ACCOUNTS.adminGeeta);
    await a.page.goto("/approvals?kind=correction");
    await a.page.getByTestId("approval-item").filter({ hasText: "The register is wrong" }).getByRole("link", { name: "Review" }).click();
    await expect(a.page.getByTestId("current-mark")).toContainText(current === "medical" ? "medical" : current);
    await a.page.getByRole("button", { name: "Approve" }).click();
    await expect(a.page.getByTestId("request-decision")).toContainText(`from ${current === "present" ? "present" : current}`);
    await a.ctx.close();
    await s.page.goto("/requests");
    await expect(s.page.getByTestId("my-request").first()).toContainText("The mark was changed");
    await s.ctx.close();
  });

  test("a certificate is requested, issued by the admin and printable by the student", async ({ browser }) => {
    const s = await jsFree(browser, ACCOUNTS.student);
    const f = await open(s.page, "certificate");
    await f.locator('select[name="type"]').selectOption("bonafide");
    await f.locator('input[name="purpose"]').fill("School form");
    await s.page.getByRole("button", { name: "Send certificate request" }).click();
    await expect(s.page.getByTestId("flash-notice")).toContainText("Certificate request sent");
    const a = await staff(browser, ACCOUNTS.adminGeeta);
    await a.page.goto("/approvals?kind=certificate");
    await a.page.getByTestId("approval-item").filter({ hasText: "Bonafide" }).first().getByRole("link", { name: "Review" }).click();
    await a.page.getByRole("button", { name: "Issue certificate" }).click();
    await expect(a.page.getByTestId("request-status")).toContainText("Issued");
    await a.ctx.close();
    await s.page.goto("/requests");
    const link = s.page.getByTestId("open-certificate").first();
    const href = await link.getAttribute("href");
    const res = await s.ctx.request.get(href!);
    expect(res.status()).toBe(200);
    const html = await res.text();
    expect(html).toContain("Bonafide certificate");
    expect(html).toContain("Demo Student");
    expect(html).not.toMatch(/<script/i);
    // A different login cannot open it.
    const o = await jsFree(browser, ACCOUNTS.parent2);
    expect((await o.ctx.request.get(href!)).status()).toBe(404);
    await o.ctx.close();
    await s.ctx.close();
  });

  test("the home page links to the requests page and admins have an inbox", async ({ browser }) => {
    const s = await jsFree(browser, ACCOUNTS.student);
    await s.page.goto("/home");
    await expect(s.page.getByTestId("home-requests-link")).toBeVisible();
    await s.ctx.close();
    const a = await staff(browser, ACCOUNTS.adminGeeta);
    await a.page.goto("/inbox");
    await expect(a.page.getByRole("heading", { name: "Inbox" })).toBeVisible();
    await expect(a.page.getByRole("link", { name: /^Requests/ }).first()).toBeVisible();
    await a.ctx.close();
  });
});
