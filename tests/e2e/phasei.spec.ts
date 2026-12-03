import { test, expect, type Browser } from "@playwright/test";
import { ACCOUNTS, loginAs } from "./helpers";

const deployed = (process.env.E2E_BASE_URL ?? "").includes("vercel.app");

async function as(browser: Browser, who: string) {
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const page = await ctx.newPage();
  await loginAs(page, who);
  return { ctx, page };
}
const strip = (t: string) => t.replace(/^﻿/, "");

test.describe("phase I: reports from summary tables, streamed CSV, background exports", () => {
  test.skip(deployed, "the background export reads back what it just wrote: single local server only");
  test.describe.configure({ mode: "serial" });

  test("the dues report is most-overdue-first by default and switches to name order", async ({ browser }) => {
    const o = await as(browser, ACCOUNTS.owner);
    await o.page.goto("/reports?r=dues");
    await expect(o.page.getByTestId("dues-sort")).toContainText("most overdue first");
    await expect(o.page.getByTestId("rep-dues-total")).toBeVisible();
    await o.page.getByTestId("dues-sort").getByRole("link", { name: "Sort by name" }).click();
    await expect(o.page.getByTestId("dues-sort")).toContainText("student name");
    // The streamed dues CSV is in the same overdue-first order (Overdue column, third from the end).
    const csv = strip(await (await o.page.request.get("/reports/export?kind=dues")).text()).trim().split("\r\n");
    const overdue = csv.slice(1, -1).map((l) => Number(l.split(",").at(-3)));
    for (let i = 1; i < overdue.length; i++) expect(overdue[i - 1]).toBeGreaterThanOrEqual(overdue[i]);
    expect(csv.at(-1)!.startsWith("Total,")).toBe(true);
    await o.ctx.close();
  });

  test("the tests report and the test-results CSV load, and the CSV is one row per submitted attempt", async ({ browser }) => {
    const o = await as(browser, ACCOUNTS.owner);
    await o.page.goto("/reports?r=tests&from=2000-01-01");
    await expect(o.page.getByRole("heading", { name: "Reports" })).toBeVisible();
    const res = await o.page.request.get("/reports/export?kind=tests&from=2000-01-01");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("text/csv");
    const lines = strip(await res.text()).trim().split("\r\n");
    expect(lines[0]).toBe("Test,Batch,Branch,Student,Score,Out of,Percent,Correct,Wrong,Skipped,Submitted at (IST),Auto-submitted");
    const shown = Number((await o.page.getByTestId("rep-tests-attempts").innerText().catch(() => "0")).replace(/\D/g, "") || 0);
    expect(lines.length - 1).toBe(shown);
    await o.ctx.close();
  });

  test("a background export is queued, built by the jobs queue, and only its owner can download it", async ({ browser }) => {
    const o = await as(browser, ACCOUNTS.owner);
    await o.page.goto("/reports?r=collections&from=2000-01-01");
    await o.page.getByTestId("export-background").click();
    await expect(o.page.getByTestId("export-queued")).toBeVisible();
    // The queue drains after the response; give it a moment, then the file is listed with a Download link.
    const list = o.page.getByTestId("exports");
    await expect(async () => {
      await o.page.reload();
      await expect(list.getByRole("link", { name: /Download/ }).first()).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 40_000, intervals: [1_500] });
    const href = await list.getByRole("link", { name: /Download/ }).first().getAttribute("href");
    const queued = await o.page.request.get(href!);
    expect(queued.status()).toBe(200);
    const streamed = await o.page.request.get("/reports/export?kind=collections&from=2000-01-01");
    expect(strip(await queued.text())).toBe(strip(await streamed.text()));
    const other = await as(browser, ACCOUNTS.adminGeeta);
    expect((await other.page.request.get(href!)).status()).toBe(404);
    await other.ctx.close();
    await o.ctx.close();
  });

  test("teachers and students cannot reach the export or a download", async ({ browser }) => {
    for (const who of [ACCOUNTS.teacher, ACCOUNTS.student]) {
      const x = await as(browser, who);
      expect((await x.page.request.get("/reports/export?kind=tests", { maxRedirects: 0 })).status()).not.toBe(200);
      expect((await x.page.request.get("/reports/export/00000000-0000-0000-0000-000000000000", { maxRedirects: 0 })).status()).not.toBe(200);
      await x.ctx.close();
    }
  });
});
