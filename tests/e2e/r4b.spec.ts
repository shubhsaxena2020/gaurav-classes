import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { ACCOUNTS, loginAs } from "./helpers";
import { PAPERS, paperPdf } from "../../scripts/ai-eval/fixtures/papers";

/**
 * R4b: the staff assistant and the test generator.
 * These run against a server started with AI_TEST_PROVIDER=scripted (a deterministic stand-in for the model, so the suite never
 * depends on a network model). The offline test talks to a second server whose gateway address is dead.
 *   scripted server: E2E_AI=scripted (port 3217)     offline server: E2E_OFFLINE_URL (port 3218)
 */
const scripted = process.env.E2E_AI === "scripted";
const OFFLINE_URL = process.env.E2E_OFFLINE_URL;
const stamp = Date.now().toString().slice(-6);
const phone = () => `9${Math.floor(Math.random() * 1e9).toString().padStart(9, "0")}`;

test.describe.configure({ mode: "serial" });

async function switchOn(page: Page) {
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/ai");
  for (const f of ["AI assistant (chat)", "AI test-paper generator"]) {
    const b = page.getByRole("button", { name: `Switch on ${f}` });
    for (let remaining = await b.count(); remaining > 0; remaining--) {
      await b.first().click();
      await expect(b).toHaveCount(remaining - 1);
    }
  }
}

async function newChat(page: Page) {
  const clear = page.getByRole("button", { name: "New chat", exact: true });
  await expect(page.getByText("Opening chat…")).toHaveCount(0);
  if (await clear.isEnabled()) {
    await clear.click();
    await page.getByRole("button", { name: "Start new chat" }).click();
    await expect(page.getByRole("dialog", { name: "Start a new chat?" })).toBeHidden();
  }
  await expect(clear).toBeDisabled();
}

async function ask(page: Page, text: string) {
  await page.goto("/assistant");
  await newChat(page);
  await page.getByTestId("assistant-input").fill(text);
  await page.getByTestId("assistant-send").click();
}

test("the report PDF button downloads a readable document", async ({ page, baseURL }) => {
  const code = process.env.E2E_EXAM_CODE;
  test.skip(!scripted && !code, "needs the scripted demo or a local exam pilot");
  if (code) {
    expect(new URL(baseURL!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
    await page.goto("/demo");
    await page.locator("[name=code]").fill(code);
    await page.locator("[name=code]").press("Enter");
    const owner = page.locator("button[value=super_admin]");
    // A fresh sample pilot seeds the in-memory exam database on the first login.
    await expect(owner).toBeVisible({ timeout: 90_000 });
    const login = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/demo"));
    await owner.click();
    await (await login).finished();
    // Reproduce the failing pilot card without requiring a model or a particular wording.
    // Only the chat stream is stubbed. The action refreshes the teacher from the sample DB.
    const card = { type: "report", title: "Abhishek Verma", asOf: new Date().toISOString(), stats: [], sections: [],
      source: { tool: "person_report", args: { kind: "teacher", name: "Abhishek Verma" } } };
    await page.route("**/api/assistant/turn", route => route.fulfill({
      contentType: "application/x-ndjson",
      body: [{ type: "card", card }, { type: "done", outcome: "answer", cards: [card] }]
        .map(event => JSON.stringify(event) + "\n").join(""),
    }));
  } else {
    await switchOn(page);
  }
  await ask(page, code ? "Show the full teacher report for Abhishek Verma." : "Show this month's fees in a graph.");
  const pdf = page.getByTestId("assistant-reply").last().getByRole("button", { name: "PDF", exact: true }).last();
  await expect(pdf).toBeVisible({ timeout: 45_000 });
  const pending = page.waitForEvent("download");
  await pdf.click();
  const file = await pending;
  expect(file.suggestedFilename()).toMatch(/\.pdf$/i);
  const bytes = await readFile(await file.path());
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThan(0);
});

test.describe("assistant (scripted model)", () => {
  test.skip(!scripted, "needs a server started with AI_TEST_PROVIDER=scripted");

  test("the owner turns the switches on", async ({ page }) => {
    await switchOn(page);
  });

  test("owner adds a student through the assistant: preview first, saved only after Confirm", async ({ page }) => {
    const name = `Eve Tester${stamp}`;
    await loginAs(page, ACCOUNTS.owner);
    await ask(page, `add student ${name} phone ${phone()} class 9`);
    const card = page.getByTestId("assistant-preview");
    await expect(card).toBeVisible();
    await expect(card).toContainText(name);
    // nothing is saved yet
    await page.goto(`/students?q=${encodeURIComponent(name)}`);
    await expect(page.getByRole("link", { name: new RegExp(name) })).toHaveCount(0);
    await page.goto("/assistant");
    await page.getByTestId("assistant-confirm").click();
    await expect(page.getByTestId("assistant-settled")).toContainText("added");
    await page.goto(`/students?q=${encodeURIComponent(name)}`);
    await expect(page.getByText(name).first()).toBeVisible();
  });

  test("a confirmation cannot be used twice (reload and press Confirm again on the history card)", async ({ page }) => {
    await loginAs(page, ACCOUNTS.owner);
    await ask(page, `add student Twice Tester${stamp} phone ${phone()} class 9`);
    await page.getByTestId("assistant-confirm").click();
    await expect(page.getByTestId("assistant-settled")).toContainText("added");
    const student = await page.getByRole("link", { name: "Open student", exact: true }).getAttribute("href");
    expect(student).toMatch(/^\/students\//);
    await page.reload();
    // A second confirmation returns the stored result for the original student.
    await page.getByTestId("assistant-confirm").first().click();
    await expect(page.getByTestId("assistant-settled").first().getByRole("link")).toHaveAttribute("href", student!);
  });

  test("branch admin records a fee through the assistant and a receipt exists", async ({ page }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await ask(page, "record fee of 100 cash for Aarav Demo Sharma");
    await expect(page.getByTestId("assistant-preview")).toContainText("Aarav");
    await page.getByTestId("assistant-confirm").click();
    const done = page.getByTestId("assistant-settled");
    await expect(done).toContainText(/Receipt/);
    await done.getByRole("link", { name: "Open receipt" }).click();
    await expect(page).toHaveURL(/\/receipts\//);
    await expect(page.getByText(/Aarav/).first()).toBeVisible();
  });

  test("teacher marks attendance through the assistant", async ({ page }) => {
    await loginAs(page, ACCOUNTS.teacher);
    await ask(page, "mark Aarav Demo Sharma absent in Class 10 Morning");
    await expect(page.getByTestId("assistant-preview")).toContainText("Aarav");
    await page.getByTestId("assistant-confirm").click();
    await expect(page.getByTestId("assistant-settled")).toContainText(/1 absent/);
  });

  test("teacher asks for a fee and is refused (no preview, no fee data)", async ({ page }) => {
    await loginAs(page, ACCOUNTS.teacher);
    await ask(page, "record fee of 100 cash for Aarav Demo Sharma");
    await expect(page.getByTestId("assistant-reply").last()).toContainText(/cannot record fees/i);
    await expect(page.getByTestId("assistant-preview")).toHaveCount(0);
    await ask(page, "dues");
    await expect(page.getByTestId("assistant-reply").last()).toContainText(/cannot see fees/i);
  });

  test("owner asks for the top dues: a list of students, and no Confirm card", async ({ page }) => {
    await loginAs(page, ACCOUNTS.owner);
    await ask(page, "top 3 dues");
    await expect(page.getByTestId("assistant-reply").last()).toBeVisible();
    await expect(page.getByText(/Fee dues: .*top \d/)).toBeVisible();
    await expect(page.getByTestId("assistant-preview")).toHaveCount(0);
  });

  test("the fee graph has expandable work, exact values and a live switch", async ({ page }) => {
    await loginAs(page, ACCOUNTS.owner);
    await ask(page, "Show this month's fees in a graph.");
    const chart = page.getByTestId("assistant-chart").first();
    await expect(chart).toBeVisible();
    const work = page.getByRole("button", { name: /Worked for .* steps/ }).last();
    await expect(work).toHaveAttribute("aria-expanded", "false");
    await work.click();
    await expect(work).toHaveAttribute("aria-expanded", "true");
    await chart.getByRole("button", { name: "Table", exact: true }).click();
    await expect(chart.getByRole("table")).toBeVisible();
    await chart.getByRole("button", { name: "Chart", exact: true }).click();
    await expect(chart.locator("svg[role=group]")).toBeVisible();
    const live = page.getByRole("button", { name: "Live updates" }).first();
    await live.click();
    await expect(live).toHaveAttribute("aria-pressed", "false");
  });

  for (const role of ["student", "parent"] as const) {
    test(role + " can open Ask AI from the phone layout @mobile", async ({ page }) => {
      await loginAs(page, ACCOUNTS[role]);
      await page.goto("/home");
      await page.getByRole("link", { name: "Ask AI", exact: true }).first().click();
      await expect(page.getByTestId("assistant-chat")).toBeVisible();
      if (role === "student") {
        await page.getByRole("link", { name: "Open study tutor" }).click();
        await expect(page.getByRole("heading", { name: "Study assistant" })).toBeVisible();
      } else await page.goto("/parent/results");
      await page.getByRole("button", { name: "Ask AI", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "Ask AI" }).getByTestId("assistant-input")).toBeVisible();
    });
  }

  test("Ctrl+J opens the panel on any staff page", async ({ page }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.goto("/students");
    await page.keyboard.press("Control+j");
    await expect(page.getByTestId("assistant-input")).toBeVisible();
  });

  test("receptionist generates an SSC-style mock from an uploaded paper, reviews flags, edits one and publishes", async ({ page }) => {
    await loginAs(page, ACCOUNTS.owner);
    await page.goto("/tests/generator");
    // upload a self-written demo paper
    const src = page.getByTestId("source-form");
    await src.locator('input[name="title"]').fill(`Demo paper ${stamp}`);
    await src.locator('input[name="exam"]').fill("SSC CGL Tier 1");
    await src.locator('input[name="year"]').fill("2023");
    await page.getByTestId("source-file").setInputFiles({ name: "ssc-2023.pdf", mimeType: "application/pdf", buffer: paperPdf(PAPERS[1]) });
    await page.getByTestId("source-submit").click();
    await expect(page.getByTestId("source-list")).toContainText(`Demo paper ${stamp}`);
    // generate
    const form = page.getByTestId("generator-form");
    await form.locator('select[name="batchId"]').selectOption({ label: "Bank PO Foundation" });
    await form.locator('input[name="count"]').fill("14");
    await form.locator('input[name="title"]').fill(`SSC mock ${stamp}`);
    await page.getByTestId("gen-instructions").fill("like the last years of SSC, a bit harder");
    await page.getByTestId("gen-submit").click();
    await expect(page).toHaveURL(/\/tests\/generator\/[0-9a-f-]{36}/, { timeout: 60_000 });
    await expect(page.getByTestId("gen-summary")).toContainText("AI-generated draft");
    const qs = page.getByTestId("gen-question");
    await expect(qs).toHaveCount(14);
    const flagged = await page.locator('[data-testid="gen-question"][data-flagged]').count();
    expect(flagged).toBeGreaterThan(0);
    expect(flagged).toBeLessThan(14);
    // publishing is blocked while flagged questions are unchecked
    await expect(page.getByTestId("gen-publish")).toBeDisabled();
    // edit the first flagged question: change the explanation, which counts as a person checking it
    const first = page.locator('[data-testid="gen-question"][data-flagged]').first();
    await first.getByText("Edit this question").click();
    await first.getByTestId("edit-body").fill((await first.getByTestId("edit-body").inputValue()) + " (checked)");
    await first.getByTestId("edit-save").click();
    await expect(page.locator('[data-testid="gen-question"][data-flagged]')).toHaveCount(flagged - 1);
    // mark the rest as checked, one by one
    for (let n = flagged - 1; n > 0; n--) {
      await page.getByTestId("mark-reviewed").first().click();
      await expect(page.locator('[data-testid="gen-question"][data-flagged]')).toHaveCount(n - 1);
    }
    await expect(page.getByTestId("gen-publish")).toBeEnabled();
    // printable paper and answer key exist
    const paper = await page.request.get(`${page.url()}/print`);
    expect(paper.status()).toBe(200);
    const key = await page.request.get(`${page.url()}/print?key=1`);
    expect(await key.text()).toMatch(/Answer key/i);
    await page.getByTestId("gen-publish").click();
    await expect(page.getByTestId("gen-published")).toBeVisible();
  });
});

test.describe("assistant offline", () => {
  test.skip(!OFFLINE_URL, "needs E2E_OFFLINE_URL, a server whose AI gateway address is dead");

  test("a dead gateway gives one clear offline message, quickly, and nothing is saved", async ({ page }) => {
    await page.goto(`${OFFLINE_URL}/login`);
    await page.getByLabel("Mobile number or email").fill(ACCOUNTS.owner);
    await page.getByLabel("Password").fill("Demo@1234");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).not.toHaveURL(/\/login/);
    await page.goto(`${OFFLINE_URL}/ai`);
    {
      const b = page.getByRole("button", { name: "Switch on AI assistant (chat)" });
      if (await b.count()) await b.click();
      await page.waitForTimeout(300);
    }
    await page.goto(`${OFFLINE_URL}/assistant`);
    // the owner's earlier conversation (same database) is on this page: start clean
    await newChat(page);
    await expect(page.getByText("Offline", { exact: true })).toBeVisible();
    const message = "add student Offline Tester phone 9876512345";
    await page.getByTestId("assistant-input").fill(message);
    await expect(page.getByTestId("assistant-send")).toBeDisabled();
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByText("Offline", { exact: true })).toBeVisible();
    await expect(page.getByTestId("assistant-input")).toHaveValue(message);
    await expect(page.getByTestId("assistant-preview")).toHaveCount(0);
  });
});
