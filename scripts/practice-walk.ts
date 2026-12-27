// Run with tsx against an isolated DEMO_DATASET=exam instance on 3312.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect, type Page } from "@playwright/test";
import { ACCOUNTS, expectNoHorizontalScroll, login } from "../tests/e2e/helpers";
import { examId, paperId } from "../src/db/exam-config";

const dir = process.env.SHOTS_DIR || "test-results/practice";
const baseURL = "http://127.0.0.1:3312";
const mode = process.argv[2];
const sizes = [1440, 390];

async function shot(page: Page, name: string, fullPage = false) {
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expectNoHorizontalScroll(page);
  if (fullPage) await page.setViewportSize({ width: page.viewportSize()!.width, height: await page.evaluate(() => document.documentElement.scrollHeight) });
  await page.screenshot({ path: join(dir, name + "-" + page.viewportSize()!.width + ".png"), fullPage, animations: "disabled", style: "nextjs-portal { display: none !important }" });
}

async function sizesFor(page: Page, name: string, full = false) {
  for (const width of sizes) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 940 });
    await shot(page, name, full);
  }
}

async function main() {
  await mkdir(dir, { recursive: true });
  const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"] });
  try {
    const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 940 }, serviceWorkers: "block" });
    context.setDefaultTimeout(30000);
    const page = await context.newPage();
    context.on("page", p => p.on("pageerror", e => console.warn("Page error", e.message)));
    await login(page, ACCOUNTS.student);
    await expect(page).not.toHaveURL(/\/login/, { timeout: 60000 });
    console.log("Student signed in", page.url());
    if (mode === "offline" || mode === "warm") {
      await page.goto("/learn/tests/" + paperId(0, 2));
      if (await page.getByTestId("start-test").count()) await page.getByTestId("start-test").click();
      await page.getByTestId("runner").waitFor();
      const live = await context.newPage();
      await live.goto("/classes/" + examId(9000));
      await live.getByRole("button", { name: "Poll", exact: true }).click();
      const vote = live.getByRole("button", { name: /Vote B/ });
      await vote.waitFor();
      if (mode === "warm") return;
      const seconds = async () => (await page.getByTestId("timer").innerText()).split(":").reduce((a,b) => a * 60 + Number(b), 0);
      const before = await seconds();
      const start = Date.now();
      await context.setOffline(true);
      await page.getByRole("radio").nth(3).check();
      await page.getByTestId("next").click();
      await page.getByRole("radio").nth(1).check();
      await expect(page.getByTestId("save-state")).toContainText("Saved on this device");
      await vote.click();
      await live.getByRole("button", { name: "Chat", exact: true }).click();
      const message = "Could you explain that step again? " + start.toString().slice(-5);
      await live.getByLabel("Message", { exact: true }).fill(message);
      await live.getByRole("button", { name: "Send", exact: true }).click();
      await expect(live.getByTestId("room-sync")).toContainText("2 pending");
      await sizesFor(page, "test-offline");
      await sizesFor(live, "class-offline");
      console.log("Both offline. Waiting for 60 seconds before reconnecting.");
      await new Promise(resolve => setTimeout(resolve, Math.max(0, 60100 - (Date.now() - start))));
      const after = await seconds();
      console.log({ offlineMs: Date.now() - start, before, after });
      await context.setOffline(false);
      expect(before - after).toBeGreaterThanOrEqual(58);
      await expect(page.getByTestId("save-state")).toHaveText("Saved", { timeout: 25000 });
      await expect(live.getByTestId("room-sync")).toContainText("Sent to class", { timeout: 25000 });
      await expect(live.getByText(message, { exact: true })).toHaveCount(1, { timeout: 15000 });
      await live.getByRole("button", { name: "Poll", exact: true }).click();
      await expect(vote).toHaveAttribute("aria-pressed", "true");
      await page.reload();
      await expect(page.getByRole("radio").nth(3)).toBeChecked();
      await page.getByTestId("next").click();
      await expect(page.getByRole("radio").nth(1)).toBeChecked();
      await expect(page.getByTestId("save-state")).toHaveText("Saved", { timeout: 15000 });
      await sizesFor(page, "test-recovered");
      await sizesFor(live, "class-recovered");
      console.log("Server kept both answers, one chat message and the vote.");
      return;
    }
    if (mode === "review") {
      await page.goto("/learn/tests/" + paperId(0, 0));
      await page.getByText("Practice & progress", { exact: true }).waitFor();
      await sizesFor(page, "review", true);
      await page.getByRole("button", { name: /Practise mistakes/ }).click();
      await page.getByTestId("runner").waitFor();
      await page.getByRole("radio").nth(2).check();
      await sizesFor(page, "mistakes");
      await finish(page);
      await page.getByText(/Pace & mistakes · Mistakes/).waitFor();
      await sizesFor(page, "mistakes-result", true);
      await page.goto("/learn/tests/" + paperId(0, 1));
      const rank = await page.getByTestId("result-rank").innerText();
      await page.getByRole("button", { name: "Retake test" }).click();
      await page.getByTestId("runner").waitFor();
      await page.getByRole("radio").first().check();
      await sizesFor(page, "retake");
      await finish(page);
      await page.getByText("Practice score", { exact: true }).waitFor();
      await sizesFor(page, "comparison", true);
      await page.getByRole("link", { name: "Official", exact: true }).click();
      await expect(page.getByTestId("result-rank")).toHaveText(rank, { timeout: 15000 });
      console.log("Review, mistakes, timed retake and official rank verified.");
    }
  } finally { await browser.close(); }
}

async function finish(page: Page) {
  await page.getByTestId("submit").click();
  await page.getByText(/Press again to submit/).waitFor();
  await page.getByTestId("submit").click();
}

main().catch(e => { console.error(e); process.exitCode = 1; });
