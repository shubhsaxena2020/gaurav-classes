import { expect, test, type Locator, type Page } from "@playwright/test";
import { ACCOUNTS, loginAs } from "./helpers";

// Start local Next with ASSISTANT_UI_E2E=1, NODE_OPTIONS=--require=./tests/e2e/assistant-provider.cjs and no DB URL.
const button = (page: Page | Locator, name: string) => page.getByRole("button", { name, exact: true });
const input = (page: Page) => page.getByTestId("assistant-input");
const reply = (page: Page) => page.getByTestId("assistant-reply").last();
const snap = async (page: Page, name: string) => {
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: (process.env.CHAT_SHOTS ?? test.info().outputDir) + "/" + name + ".png", animations: "disabled" });
};
async function fresh(page: Page) {
  await expect(page.getByText("Opening chat…")).toHaveCount(0);
  if (await button(page, "New chat").isEnabled()) {
    await button(page, "New chat").click();
    await expect(page.getByRole("dialog", { name: "Start a new chat?" })).toHaveCount(0);
  }
  await expect(page.getByRole("heading", { name: /^Hello,/ })).toBeVisible();
}
async function ask(page: Page, message: string) {
  await input(page).fill(message);
  await page.getByTestId("assistant-send").click();
  await expect(page.getByTestId("assistant-send")).toBeVisible();
  await expect(reply(page)).toBeVisible();
}
test.beforeEach(async ({ page, baseURL }) => {
  test.skip(process.env.ASSISTANT_UI_E2E !== "1" || !baseURL?.startsWith("http://localhost:"), "Demo provider only");
  page.on("pageerror", error => console.log("Browser error", error.message.slice(0, 280)));
  await loginAs(page, ACCOUNTS.owner);
  await page.goto("/ai");
  for (const label of ["AI assistant (chat)", "AI test-paper generator"]) {
    const toggle = button(page, "Switch on " + label);
    for (let i = await toggle.count(); i > 0; i--) {
      await toggle.first().click();
      await expect(toggle).toHaveCount(i - 1);
    }
  }
  await page.addInitScript(() => {
    class Speech {
      onend?: () => void;
      onresult?: (event: object) => void;
      start() {}
      stop() { this.onresult?.({ results: [[{ transcript: "Check attendance" }]] }); this.onend?.(); }
      abort() { this.onend?.(); }
    }
    Object.defineProperty(window, "SpeechRecognition", { value: Speech });
  });
  await page.goto("/assistant");
  await expect(page.getByText("Connected", { exact: true }).first()).toBeVisible();
  await fresh(page);
});

async function download(page: Page, control: ReturnType<typeof button>, ext: string) {
  const [file] = await Promise.all([page.waitForEvent("download", { timeout: 70000 }), control.click()]);
  expect(file.suggestedFilename().toLowerCase()).toMatch(new RegExp("[.]" + ext + "$"));
  expect(await file.failure()).toBeNull();
}
test("documents open, download, make another set and schedule a draft", async ({ page }) => {
  await ask(page, "Make a welcome letter in Word and PDF");
  console.log("letter", (await reply(page).innerText()).slice(0, 350));
  const files = reply(page).getByTestId("assistant-file");
  await expect(files).toHaveCount(2);
  const word = files.filter({ hasText: ".docx" });
  await word.getByRole("button", { name: "Open" }).click();
  await expect(page.getByRole("dialog")).toContainText("Welcome to the new class");
  await page.keyboard.press("Escape");
  await page.route("**/api/assistant/files/*", route => route.fulfill({ status: 503 }), { times: 1 });
  await word.getByRole("button", { name: "Download" }).click();
  await download(page, word.getByRole("button", { name: "Retry" }), "docx");
  const pdf = files.filter({ hasText: ".pdf" });
  const view = pdf.getByRole("link", { name: "Open" });
  const [popup] = await Promise.all([page.waitForEvent("popup"), view.click()]);
  await popup.waitForURL(/view=1/);
  await popup.close();
  await pdf.locator("summary").click();
  await expect(pdf.locator("iframe")).toBeVisible();
  await download(page, pdf.getByRole("button", { name: "Download" }), "pdf");
  await ask(page, "Make an Algebra paper with 3 questions for Class 10 Morning and an answer key");
  console.log("paper", (await reply(page).innerText()).slice(0, 350));
  await expect(button(page, "Another set")).toBeVisible();
  await page.route("**/api/assistant/files/*", route => route.fulfill({ status: 404 }), { times: 1 });
  await button(page, "Download paper").click();
  await download(page, button(page, "Make it again"), "pdf");
  await download(page, button(page, "Download answer key"), "pdf");
  await button(page, "Another set").click();
  await button(page, "Back to original").click();
  await button(page, "Use as online test").click();
  await button(page, "Cancel").click();
  await button(page, "Use as online test").click();
  const day = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  await page.getByLabel("Starts (IST)").fill(day + "T10:00");
  await page.getByLabel("Ends (IST)").fill(day + "T09:00");
  await button(page, "Create draft").click();
  await expect(reply(page)).toContainText("later end");
  await page.getByLabel("Ends (IST)").fill(day + "T11:00");
  await expect(reply(page)).not.toContainText("later end");
  await page.getByLabel("Ends (IST)").scrollIntoViewIfNeeded();
  await snap(page, "draft-window");
  await button(page, "Create draft").click();
  await page.getByRole("link", { name: "Review draft" }).click();
  await expect(page).toHaveURL(/\/tests\/[^/]+\/edit/);
  await expect(page.getByText("Page not found")).toHaveCount(0);
});

test("reports download in every offered format", async ({ page }) => {
  await ask(page, "Show a report for today");
  console.log("report", (await reply(page).innerText()).slice(0, 350));
  await button(page, "Live updates").click();
  await expect(button(page, "Live updates")).toHaveText("Paused");
  await page.getByText("Export report", { exact: true }).click();
  for (const [label, kind] of Object.entries({ "Download CSV": "csv", PDF: "pdf", Excel: "xlsx", Word: "docx", PowerPoint: "pptx" })) {
    await download(page, button(page, label), kind);
    console.log("downloaded", kind);
  }
  await download(page, reply(page).getByRole("link", { name: /^Download/ }), "pptx");
});

test("preview cancels and confirms only once", async ({ page }) => {
  const message = "Add student Demo Applicant phone 9182736405";
  await ask(page, message);
  console.log("action", (await reply(page).innerText()).slice(0, 350));
  await button(page, "Cancel").click();
  await expect(reply(page)).toContainText("Nothing was changed");
  await ask(page, message);
  await expect(button(page, "Confirm")).toBeEnabled();
  await button(page, "Confirm").evaluate(node => { (node as HTMLButtonElement).click(); (node as HTMLButtonElement).click(); });
  const settled = reply(page).getByTestId("assistant-settled");
  await expect(settled).toHaveCount(1);
  console.log("settled", await settled.innerText());
  await expect(settled).toHaveClass(/text-ok/);
  await expect(button(page, "Confirm")).toHaveCount(0);
});

async function theme(page: Page, mode: string) {
  await page.evaluate(t => document.documentElement.dataset.theme = t, mode);
}

test("small screens, inputs, progress and reading position", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await snap(page, "phone-390-light");
  await button(page, "Dictate message").click();
  await button(page, "Stop dictation").click();
  await expect(input(page)).toHaveValue("Check attendance");
  await input(page).clear();
  for (const [action, name] of [["Attach", "lesson.txt"], ["Take a photo", "notes.jpg"]]) {
    const [picker] = await Promise.all([page.waitForEvent("filechooser"), button(page, action).click()]);
    if (action === "Take a photo") expect(await picker.element().getAttribute("capture")).toBe("environment");
    await picker.setFiles({ name, mimeType: action === "Attach" ? "text/plain" : "image/jpeg", buffer: Buffer.from("class") });
    await button(page, "Remove " + name).click();
  }
  for (const mode of ["paste", "drop"]) {
    await input(page).evaluate((el, mode) => {
      const files = new DataTransfer();
      files.items.add(new File(["page"], "image.png", { type: "image/png" }));
      el.dispatchEvent(mode === "paste" ? new ClipboardEvent("paste", { bubbles: true, clipboardData: files }) :
        new DragEvent("drop", { bubbles: true, dataTransfer: files }));
    }, mode);
    await button(page, "Remove image.png").click();
  }
  await page.evaluate(() => {
    window.print = () => {
      document.body.dataset.print = document.querySelector(".assistant-print")?.textContent ?? "";
      window.dispatchEvent(new Event("afterprint"));
    };
  });
  let cards: object[] = [];
  const chart = { type: "chart", title: "Class attendance", kind: "bar", unit: "count", asOf: new Date().toISOString(),
    labels: ["Morning", "Evening"], series: [{ name: "Present", values: [21, 16] }] };
  const report = { type: "report", title: "Daily register", asOf: chart.asOf, source: { tool: "insights", args: {} }, stats: [],
    sections: [{ heading: "Follow up", columns: ["Class", "Reason", "Pending", "Day", "Priority"],
      rows: Array.from({ length: 8 }, (_, i) => ["Batch " + (i + 1), "Missing work", "3", "Today", "High"]) }] };
  await page.route("**/api/assistant/turn", async route => {
    const events = [{ type: "step", step: { id: "check", label: "Checking attendance", status: "done" } },
      { type: "text", text: "Morning attendance is higher." }, ...cards.map(card => ({ type: "card", card })), { type: "done", outcome: "answer" }];
    await route.fulfill({ body: events.map(e => JSON.stringify(e)).join("\n") + "\n" });
  });
  cards = [chart, report];
  await ask(page, "Compare class attendance");
  await button(page, "Live updates").click();
  await expect(reply(page).getByText("Batch 6")).toBeHidden();
  await button(page, "Show all 8").click();
  await expect(reply(page).getByText("Batch 8")).toBeVisible();
  await button(page, "Show fewer").click();
  await button(page, "Print / Save as PDF").click();
  expect(await page.locator("body").getAttribute("data-print")).toContain("Batch 8");
  await button(page, "Table").click();
  await expect(page.getByTestId("assistant-chart").getByRole("table")).toContainText("21");
  await button(page, "Chart").click();
  await reply(page).getByRole("button", { name: /Morning, Present/ }).click();
  await page.getByTestId("assistant-chart").evaluate(el => el.scrollIntoView({ block: "center" }));
  await theme(page, "dark");
  await snap(page, "phone-390-dark");
  for (const [width, height] of [[768, 1024], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    await reply(page).evaluate(el => el.scrollIntoView({ block: "start" }));
    for (const t of ["light", "dark"]) {
      await theme(page, t);
      await snap(page, "chart-" + width + "-" + t);
    }
  }
  await button(page, "Latest message").click();
  await reply(page).getByRole("button", { name: /Worked for/ }).click();
  await expect(reply(page)).toContainText("Checking attendance");
  cards = [{ type: "paper", title: "Practice paper", minutes: 10, marks: 1, href: "/tests", questions: [
    { n: 1, options: [], body: "\\[\n\\frac{1}{\\frac{2}{3}}\n\\] [fake](sandbox:/tmp/x.pdf)", answer: "1.5" }] }];
  await ask(page, "Make a practice paper");
  await button(page, "Show answers").click();
  await expect(reply(page)).toContainText("Answer · 1.5");
  await expect(reply(page)).not.toContainText(/sandbox|frac/);
  await button(page, "Hide answers").click();
  await button(page, "Print").click();
  expect(await page.locator("body").getAttribute("data-print")).toContain("Practice paper");
  await page.setViewportSize({ width: 390, height: 480 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: 200000, uploadThroughput: 93750 });
  await page.unroute("**/api/assistant/turn");
  await input(page).fill("Please wait for stop");
  await theme(page, "light");
  await page.getByTestId("assistant-log").evaluate(el => { el.scrollTop = el.scrollHeight; });
  await snap(page, "keyboard-390-light");
  const time = await page.evaluate(() => new Promise<number>(resolve => {
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-testid="assistant-thinking"]')) {
        observer.disconnect();
        requestAnimationFrame(() => resolve(performance.now() - start));
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const start = performance.now();
    document.querySelector<HTMLButtonElement>('[data-testid="assistant-send"]')!.click();
  }));
  console.log("slow phone feedback ms", time);
  await theme(page, "dark");
  await input(page).focus();
  await snap(page, "keyboard-390-dark");
  const log = page.getByTestId("assistant-log");
  await log.evaluate(el => { el.scrollTop = 0; });
  await expect(button(page, "Latest message")).toBeVisible();
  await expect(button(page, "Send")).toBeVisible();
  expect(await log.evaluate(el => el.scrollTop)).toBeLessThan(3);
  await button(page, "Latest message").click();
  await expect(button(page, "Latest message")).toHaveCount(0);
  expect(time).toBeLessThan(200);
});

test("all five roles get four working starters and only permitted actions", async ({ page, browser, baseURL }) => {
  for (const role of ["owner", "adminGeeta", "teacher", "student", "parent"] as const) {
    const p = role === "owner" ? page : await browser.newPage({ baseURL });
    if (p !== page) {
      await loginAs(p, ACCOUNTS[role]);
      await p.goto("/assistant");
      await expect(p.getByText("Connected", { exact: true }).first()).toBeVisible();
      await fresh(p);
    }
    const starters = p.getByTestId("assistant-chat").locator("button.group");
    await expect(starters).toHaveCount(4);
    const labels = await starters.allTextContents();
    console.log(role, labels);
    if (role === "parent") {
      await ask(p, "Hello there");
      await expect(reply(p)).not.toContainText(/permission|couldn’t load/i);
      await expect(reply(p).getByRole("status")).toHaveCount(0);
      await fresh(p);
    }
    let sent: string | undefined;
    await p.route("**/api/assistant/turn", async r => {
      sent = r.request().postDataJSON().text;
      const events = [{ type: "text", text: "Check your class." }, { type: "card", card: {
        type: "link", href: "/system/live", title: "System", label: "Open system" } },
        { type: "suggestions", items: ["Open Fees", "Open Unknown"] }, { type: "done", outcome: "answer" }];
      await r.fulfill({ body: events.map(e => JSON.stringify(e)).join("\n") + "\n" });
    });
    for (const label of labels) {
      await button(p, label).click();
      await expect(reply(p)).toContainText("Check your class");
      expect(sent).toBe(label);
      await expect(reply(p).getByRole("link", { name: "Open system" })).toHaveCount(role === "owner" ? 1 : 0);
      await expect(reply(p).getByRole("link", { name: "Open Fees" })).toHaveCount(["owner", "adminGeeta"].includes(role) ? 1 : 0);
      await expect(reply(p).getByText("Open Unknown")).toHaveCount(0);
      await fresh(p);
    }
    if (role === "student") {
      await p.getByRole("link", { name: "Open study tutor" }).click();
      await expect(p).toHaveURL(/\/study/);
    }
    if (p !== page) await p.close();
  }
});

test("next steps send the right follow-up or open the exact destination", async ({ page }) => {
  let cards: object[] = [], items: string[] = [];
  let sent = "";
  await page.route("**/api/assistant/turn", async route => {
    sent = route.request().postDataJSON().text;
    const events = [{ type: "text", text: "A checked answer." }, ...cards.map(card => ({ type: "card", card })),
      { type: "suggestions", items }, { type: "done", outcome: "answer" }];
    await route.fulfill({ body: events.map(e => JSON.stringify(e)).join("\n") + "\n" });
  });
  // Capture the browser's anchor destination on click without leaving the chat or visiting outside sites.
  async function visit(label: string, url: string) {
    const link = reply(page).getByRole("link", { name: label, exact: true });
    await link.evaluate(node => node.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      document.body.dataset.visited = (node as HTMLAnchorElement).href;
    }, { once: true }));
    await link.click();
    expect(await page.locator("body").getAttribute("data-visited")).toBe(url);
  }
  for (const name of ["Students", "Fees", "Attendance", "Batches", "Homework", "Tests", "Orders"]) {
    items = ["Open " + name, "Open " + name, "Open Unknown"];
    await ask(page, "List " + name);
    await visit(items[0], new URL("/" + name.toLowerCase(), page.url()).href);
  }
  cards = [{ type: "link", title: "Inbox", label: "Open Inbox", href: "/inbox" }];
  await ask(page, "My inbox");
  await visit("Open Inbox", new URL("/inbox", page.url()).href);
  cards = [{ type: "paper", minutes: 20, marks: 1, questions: [], title: "Review", href: "/tests" }];
  await ask(page, "Review test");
  await visit("Open and edit", new URL("/tests", page.url()).href);
  const source = "https://example.test/notice";
  cards = [{ type: "sources", items: [{ url: source, title: "Notice" }] }];
  items = ["Find more sources", "Research Tier 2"];
  await ask(page, "Show exam sources");
  await visit("Notice", source);
  for (const label of items) {
    await button(page, label).click();
    await expect.poll(() => sent).toBe(label);
    await expect(button(page, "Send")).toBeVisible();
  }
  cards = [{ type: "result", title: "Fees by month", rows: [["March", "10"], ["April", "15"]] }];
  items = ["Make a PDF", "Graph it"];
  await ask(page, "Compare fees");
  for (const label of items) {
    await button(page, label).click();
    await expect.poll(() => sent).toBe(label);
    await expect(button(page, "Send")).toBeVisible();
  }
  cards = [{ type: "choices", question: "Which class?", options: ["Morning", "Evening"] }];
  items = [];
  await ask(page, "List my classes");
  for (const label of ["Morning", "Evening"]) {
    await button(page, label).click();
    await expect.poll(() => sent).toBe(label);
    await expect(button(page, "Send")).toBeVisible();
    await expect(button(page, "Graph it")).toHaveCount(0);
  }
});

test("switch chats during a reply and recover a saved answer across reload", async ({ page }) => {
  const title = "Please wait for stop " + Date.now();
  await input(page).fill(title);
  await button(page, "Send").click();
  await expect(button(page, "Stop")).toBeVisible();
  await fresh(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await ask(page, "Different thread");
  await button(page, "Past chats").click();
  await button(page, title).click();
  await expect(reply(page)).toContainText("Ready for your next question");
  await expect(page.getByTestId("assistant-user-msg")).toHaveCount(1);
  await input(page).fill("Ten second reply");
  await button(page, "Send").click();
  await expect(page.getByTestId("assistant-thinking")).toBeVisible();
  await page.waitForTimeout(2000);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByText("Still working", { exact: false }).first()).toBeAttached();
  await expect(page.getByTestId("assistant-thinking")).toBeVisible();
  await expect(page.getByTestId("assistant-reply")).toHaveCount(2);
  await expect(reply(page)).toContainText("Ready for your next question");
  await expect(button(page, "Send")).toBeVisible();
});

test("file conversion steps follow the finished file and keep the correct chat", async ({ page }) => {
  const title = "Uncached register " + Date.now();
  await ask(page, title);
  await fresh(page);
  await ask(page, "Start another conversation");
  await page.reload();
  await expect(page.getByText("Connected", { exact: true }).first()).toBeVisible();
  await button(page, "Past chats").click();
  await expect(button(page, title)).toBeVisible();
  const elapsed = await button(page, title).evaluate((node, title) => new Promise<number>(resolve => {
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-testid="assistant-user-msg"] p')?.textContent === title) {
        observer.disconnect();
        requestAnimationFrame(() => resolve(performance.now() - start));
      }
    });
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });
    const start = performance.now();
    (node as HTMLButtonElement).click();
    setTimeout(() => { observer.disconnect(); resolve(-1); }, 5000);
  }), title);
  console.log("uncached chat ms", elapsed);
  expect(elapsed).toBeGreaterThan(0);
  let sent = "", thread = "";
  let format = "pdf";
  const used = new Set<string>();
  await page.route("**/api/assistant/turn", async route => {
    const body = route.request().postDataJSON();
    sent = body.text;
    thread ||= body.thread;
    used.add(body.thread);
    if (sent === "Make an Excel file") format = "xlsx";
    if (sent === "Make a PDF") format = "pdf";
    const file = { type: "file", title: "Register", name: "Register." + format, bytes: 2400, format,
      href: "/api/assistant/files/00000000-0000-4000-8000-000000000001" };
    const events = [{ type: "text", text: "Your register is ready." }, { type: "card", card: file },
      { type: "suggestions", items: [format === "pdf" ? "Make an Excel file" : "Make a PDF"] }, { type: "done", outcome: "answer" }];
    await route.fulfill({ body: events.map(e => JSON.stringify(e)).join("\n") + "\n" });
  });
  await ask(page, "Make my register");
  for (const [label, suffix] of [["Make an Excel file", ".xlsx"], ["Make a PDF", ".pdf"]]) {
    await button(page, label).click();
    await expect(reply(page)).toContainText("Register" + suffix);
    expect(sent).toBe(label);
    expect(used).toEqual(new Set([thread]));
  }
});

test("retry restores a failed background turn without resending the other chat", async ({ page }) => {
  const title = "Register " + Date.now();
  const failed: object[] = [];
  let fail!: () => void;
  const gate = new Promise<void>(resolve => { fail = resolve; });
  await page.route("**/api/assistant/turn", async route => {
    const body = route.request().postDataJSON();
    if (body.text === title) {
      failed.push(body);
      if (failed.length === 1) {
        await gate;
        return route.fulfill({ status: 503, json: { error: "Temporarily unavailable" } });
      }
    }
    await route.fulfill({ body: JSON.stringify({ type: "text", text: body.text + " ready" }) + "\n" +
      JSON.stringify({ type: "done", outcome: "answer" }) + "\n" });
  });
  await input(page).fill(title);
  await button(page, "Send").click();
  await expect.poll(() => failed.length).toBe(1);
  await fresh(page);
  await ask(page, "Different question");
  fail();
  await expect(reply(page)).toContainText("Different question ready");
  await button(page, "Past chats").click();
  await button(page, title).click();
  await expect(reply(page)).toContainText("Temporarily unavailable");
  await button(page, "Retry").click();
  await expect(reply(page)).toContainText(title + " ready");
  expect(failed).toHaveLength(2);
  expect(failed[1]).toEqual(failed[0]);
  await expect(page.getByTestId("assistant-user-msg")).toHaveCount(1);
});

test("history, copy, edit, retry and stop", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await snap(page, "owner-1366-light");
  const title = "Morning discussion " + Date.now();
  await ask(page, title);
  await expect(reply(page)).toContainText("Ready for your next question");
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: async (value: string) => { document.body.dataset.copy = value; } } }));
  await button(page, "Copy").last().click();
  expect(await page.locator("body").getAttribute("data-copy")).toContain("Ready");
  await button(page, "Retry").click();
  await expect(page.getByTestId("assistant-user-msg")).toHaveCount(2);
  await button(page, "Edit").click();
  await expect(input(page)).toHaveValue(title);
  await ask(page, "A revised question");
  await input(page).fill("Please wait for stop");
  await button(page, "Send").click();
  await expect(page.getByTestId("assistant-thinking")).toContainText("1 s");
  await button(page, "Stop").click();
  await expect(button(page, "Send")).toBeVisible({ timeout: 1000 });
  await ask(page, "Open inbox");
  await expect(reply(page).getByRole("link", { name: "Open Inbox" })).toHaveAttribute("href", "/inbox");
  await fresh(page);
  await button(page, "Past chats").click();
  await page.getByLabel("Search past chats").fill(title);
  await button(page, "Rename " + title).click();
  const renamed = "Morning work " + Date.now();
  await page.getByLabel("Chat title").fill(renamed);
  await button(page, "Save title").click();
  await expect(button(page, renamed)).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("assistant-user-msg").first()).toHaveText(title);
  await fresh(page);
  await button(page, "Past chats").click();
  await expect(button(page, renamed)).toBeVisible();
  const before = Date.now();
  await button(page, renamed).click();
  await expect(page.getByTestId("assistant-user-msg").first()).toBeVisible();
  console.log("open old chat ms", Date.now() - before);
  await button(page, "Past chats").click();
  await button(page, "Delete " + renamed).click();
  await button(page, "Cancel").click();
  await button(page, "Delete " + renamed).click();
  await button(page, "Delete chat").click();
  await expect(page.getByTestId("assistant-user-msg")).toHaveCount(0);
});

test("a parent can attach a photo using the linked learner’s branch and sees when access is off", async ({ page, browser, baseURL }) => {
  const parent = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } });
  try {
    await loginAs(parent, ACCOUNTS.parent);
    await parent.goto("/assistant");
    await expect(parent.getByText("Connected", { exact: true }).first()).toBeAttached();
    await parent.locator('input[type="file"]').first().setInputFiles("public/brand/thumbs/railway.webp");
    const upload = parent.waitForResponse(r => r.url().endsWith("/api/assistant/files"));
    await input(parent).fill("Help me review my attachment.");
    await button(parent, "Send").click();
    expect((await upload).status()).toBe(200);
    await expect(button(reply(parent), "Copy")).toBeVisible();
    await page.goto("/ai");
    const off = button(page, "Switch off AI assistant (chat)");
    for (let i = await off.count(); i > 0; i--) {
      await off.first().click();
      await expect(off).toHaveCount(i - 1);
    }
    await parent.reload();
    const on = button(page, "Switch on AI assistant (chat)");
    for (let i = await on.count(); i > 0; i--) {
      await on.first().click();
      await expect(on).toHaveCount(i - 1);
    }
    await expect(parent.getByText("Ask AI is unavailable for this account. Contact your centre to check access.")).toBeVisible();
    await expect(input(parent)).toHaveCount(0);
  } finally { await parent.close(); }
});

test("a dropped response restores one saved turn in both tabs and preserves a draft", async ({ page }) => {
  await ask(page, "Suggest a short revision routine.");
  await expect(button(reply(page), "Copy")).toBeVisible();
  const other = await page.context().newPage();
  try {
    // The server-rendered box is writable even while the browser is still loading scripts.
    let release!: () => void;
    const loading = new Promise<void>(resolve => { release = resolve; });
    await other.route(/\.js(?:\?|$)/, async route => { await loading; await route.continue(); });
    try {
      await other.goto("/assistant", { waitUntil: "commit" });
      await input(other).fill("A different follow-up");
    } finally { release(); }
    await expect(button(other, "Send")).toBeEnabled();
    await expect(button(reply(other), "Copy")).toBeVisible();
    await page.bringToFront();
    const attempts: string[] = [];
    await page.route("**/api/assistant/turn", async route => {
      attempts.push(route.request().postDataJSON().clientId);
      // The first request runs to completion on the server. Lose both responses.
      if (attempts.length === 1) expect((await route.fetch()).ok()).toBe(true);
      await route.abort("connectionreset");
    });
    await input(page).fill("How can I check my work?");
    await button(page, "Send").click();
    for (const tab of [page, other]) {
      await expect(tab.getByTestId("assistant-user-msg")).toHaveCount(2);
      await expect(tab.getByTestId("assistant-reply")).toHaveCount(2);
      await expect(button(reply(tab), "Copy")).toBeVisible({ timeout: 15000 });
    }
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toBeTruthy();
    expect(attempts[1]).toBe(attempts[0]);
    await expect(input(other)).toHaveValue("A different follow-up");
    await expect(input(page)).toHaveValue("");
    await page.reload();
    await expect(page.getByTestId("assistant-reply")).toHaveCount(2);
  } finally { await other.close(); }
});
