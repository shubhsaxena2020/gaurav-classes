/**
 * R7 manual check, scripted: drives a running server in a real browser and saves screenshots to docs/screenshots/r7.
 *   BASE_URL=http://localhost:3320 npx tsx scripts/r7-live.ts [roles|ai|all]
 * `roles` shows each role's main pages (no branch UI anywhere). `ai` exercises each AI feature against whatever model the server is
 * configured with (AI_BASE_URL / AI_API_KEY / AI_MODEL / AI_EXTRA_HEADERS) and keeps going when one step fails, printing a verdict per step.
 */
import { mkdirSync } from "node:fs";
import { chromium, type Page } from "@playwright/test";
import { PAPERS, paperPdf } from "./ai-eval/fixtures/papers";

const BASE = process.env.BASE_URL ?? "http://localhost:3320";
const OUT = "docs/screenshots/r7";
const ACC = { owner: "9000000001", admin: "9000000002", teacher: "9000000011", student: "9000000021", parent: "9000000031" };
mkdirSync(OUT, { recursive: true });

async function login(page: Page, who: string) {
  await page.goto(`${BASE}/login`);
  await page.getByLabel("Mobile number or email").fill(who);
  await page.getByLabel("Password").fill("Demo@1234");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30_000 });
}
const shot = (page: Page, name: string) => page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });

const PAGES: Record<string, [string, string][]> = {
  owner: [["dashboard", "/dashboard"], ["students", "/students"], ["batches", "/batches"], ["fees-dues", "/fees/dues"], ["staff", "/staff"], ["centre", "/centre"], ["reports", "/reports"], ["audit", "/audit"], ["ai-settings", "/ai"]],
  admin: [["dashboard", "/dashboard"], ["students", "/students"], ["admissions", "/admissions"], ["fees-collect", "/fees/collect"], ["centre", "/centre"], ["announcements", "/announcements"], ["imports", "/imports"]],
  teacher: [["portal", "/portal"], ["attendance", "/attendance"], ["tests", "/tests"]],
  student: [["home", "/home"], ["tests", "/learn/tests"]],
  parent: [["home", "/home"]],
};

async function roles() {
  const b = await chromium.launch();
  for (const [role, pages] of Object.entries(PAGES)) {
    const ctx = await b.newContext({ viewport: { width: 1366, height: 800 } });
    const page = await ctx.newPage();
    await login(page, ACC[role as keyof typeof ACC]);
    for (const [n, path] of pages) {
      await page.goto(`${BASE}${path}`);
      await page.waitForLoadState("networkidle").catch(() => {});
      const text = (await page.locator("body").innerText()).toLowerCase();
      const hits = ["all branches", "geeta nagar", "kalyanpur", "kakadeo", "branch switcher", "new branch"].filter((w) => text.includes(w));
      const hasSwitcher = (await page.locator("#branch-switcher").count()) > 0;
      console.log(`${hits.length || hasSwitcher ? "BRANCH-UI" : "ok       "} ${role}/${n} ${hits.join(",")}`);
      await shot(page, `${role}-${n}`);
    }
    await ctx.close();
  }
  await b.close();
}

async function step(name: string, fn: () => Promise<string | void>) {
  const t0 = Date.now();
  try {
    const note = await fn();
    console.log(`PASS ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s) ${note ?? ""}`);
  } catch (e) {
    console.log(`FAIL ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s) ${(e as Error).message.split("\n")[0]}`);
  }
}

async function ai() {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(120_000);
  await login(page, ACC.owner);

  // The demo seed leaves the assistant and the test-paper generator off; the owner switches every AI feature on first (a real step an owner does).
  await page.goto(`${BASE}/ai`);
  for (let i = 0; i < 10; i++) {
    const on = page.getByRole("button", { name: /^Switch on / }).first();
    if (!(await on.count())) break;
    await on.click();
    await page.waitForTimeout(700);
  }
  await shot(page, "ai-settings-all-on");

  await step("fee reminder draft", async () => {
    await page.goto(`${BASE}/fees/reminders`);
    await page.getByRole("button", { name: "Write drafts" }).click();
    await page.getByTestId("reminder-drafts").waitFor();
    const t = await page.getByTestId("reminder-drafts").innerText();
    await shot(page, "ai-fee-reminder-draft");
    if (/Demo writer/i.test(t)) throw new Error("the demo writer answered, not the model");
    return `${t.length} chars, provider line: ${(t.match(/Written by [^\n]+/i) ?? [""])[0]}`;
  });

  await step("MCQ generator", async () => {
    await page.goto(`${BASE}/tests/ai`);
    const notes = "Light travels in straight lines, a fact called the rectilinear propagation of light. A shadow forms when an opaque object blocks the light. Reflection is the bouncing back of light from a polished surface. The angle of incidence equals the angle of reflection in every case. Refraction is the bending of light when it passes from one medium to another. A convex lens converges parallel rays to a single point called the focus. White light splits into seven colours when it passes through a glass prism.";
    await page.locator("textarea[name=notes]").fill(notes);
    await page.getByLabel("Chapter", { exact: true }).fill("Light");
    await page.getByRole("button", { name: "Draft questions" }).click();
    await page.getByText(/draft questions saved below/).waitFor();
    const n = await page.getByTestId("draft-list").locator("li").count();
    await shot(page, "ai-mcq-generator");
    return `${n} drafts`;
  });

  await step("test-paper generator", async () => {
    await page.goto(`${BASE}/tests/generator`);
    const src = page.getByTestId("source-form");
    await src.locator('input[name="title"]').fill("R7 demo paper");
    await src.locator('input[name="exam"]').fill("SSC CGL Tier 1");
    await src.locator('input[name="year"]').fill("2023");
    await page.getByTestId("source-file").setInputFiles({ name: "ssc-2023.pdf", mimeType: "application/pdf", buffer: paperPdf(PAPERS[1]) });
    await page.getByTestId("source-submit").click();
    await page.getByTestId("source-list").getByText("R7 demo paper").first().waitFor();
    const form = page.getByTestId("generator-form");
    await form.locator('select[name="batchId"]').selectOption({ index: 1 });
    await form.locator('input[name="count"]').fill("6");
    await form.locator('input[name="title"]').fill("R7 SSC mock");
    await page.getByTestId("gen-instructions").fill("like the last years of SSC, a bit harder");
    await page.getByTestId("gen-submit").click();
    await page.waitForURL(/\/tests\/generator\/[0-9a-f-]{36}/, { timeout: 150_000 }).catch(async (e) => { await shot(page, "ai-test-paper-generator-stuck"); throw new Error(`${e.message.split("\n")[0]}; page said: ${(await page.locator("p[role=alert], [data-testid=ai-message]").allInnerTexts()).join(" | ").slice(0, 300)}`); });
    const n = await page.getByTestId("gen-question").count();
    await shot(page, "ai-test-paper-generator");
    return `${n} questions`;
  });

  const ask = async (text: string) => {
    await page.goto(`${BASE}/assistant`);
    const clear = page.getByRole("button", { name: "Clear history" });
    await page.getByTestId("assistant-input").waitFor();
    await page.waitForTimeout(800);
    if (await clear.isEnabled()) await clear.click();
    await page.getByTestId("assistant-input").fill(text);
    await page.getByTestId("assistant-send").click();
  };

  await step("command agent: read", async () => {
    await ask("Who has fee dues pending? Show me the top few.");
    await page.waitForTimeout(500);
    await page.getByTestId("assistant-chat").locator("[data-role=assistant], li, article").last().waitFor({ timeout: 120_000 }).catch(() => {});
    await page.waitForTimeout(20_000);
    await shot(page, "ai-agent-read");
    return (await page.getByTestId("assistant-chat").innerText()).slice(-200).replace(/\s+/g, " ");
  });

  await step("command agent: write preview then confirm", async () => {
    await ask("Record a cash fee payment of 500 rupees from Aarav Demo Sharma");
    await page.getByTestId("assistant-preview").waitFor({ timeout: 120_000 });
    await shot(page, "ai-agent-write-preview");
    await page.getByTestId("assistant-confirm").click();
    await page.getByTestId("assistant-settled").waitFor({ timeout: 60_000 });
    await shot(page, "ai-agent-write-confirmed");
    return (await page.getByTestId("assistant-settled").innerText()).slice(0, 120);
  });

  await b.close();
}

const mode = process.argv[2] ?? "all";
(async () => {
  if (mode === "roles" || mode === "all") await roles();
  if (mode === "ai" || mode === "all") await ai();
})().catch((e) => { console.error(e); process.exit(1); });
