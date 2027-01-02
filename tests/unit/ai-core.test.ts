import { beforeAll, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { createTestDb, type DB } from "@/db";
import { aiChatMessages, aiPendingActions } from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { checkNumbers, followUps, splitAnswer } from "@/server/ai/agent/answer";
import { runTurn, chatHistory, clearHistory, turnTools } from "@/server/ai/agent/loop";
import { callModel } from "@/server/ai/agent/call";
import { confirmPending, cancelPending } from "@/server/ai/agent/pending";
import { cancelTurn } from "@/server/ai/agent/turn-state";
import { chatThread } from "@/server/ai/agent/chat-thread";
import { recall, recentMessages } from "@/server/ai/agent/memory";
import type { AgentEvent } from "@/server/ai/agent/events";
import type { ChatLlm, ChatResult } from "@/server/ai/agent/llm";
import { defineTool, registerTool, toolByName } from "@/server/ai/agent/tools";

let db: DB, scope: Scope;
const ctx = (llm: ChatLlm) => ({ db, scope, ip: "", llm });
const say = (content: string): ChatResult => ({ content, toolCalls: [] });
const call = (name: string, args = {}) => ({ id: name, type: "function" as const, function: { name, arguments: JSON.stringify(args) } });
function script(...steps: ChatResult[]): ChatLlm {
  return { name: "test", model: "test", chat: vi.fn(async () => steps.shift()!) };
}

beforeAll(async () => {
  db = await createTestDb("multi");
  scope = makeScope((await loadAuthedUser(db, DEMO_IDS.adminGeeta))!);
  const owner = makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!);
  await setSwitch(db, owner, DEMO_IDS.geeta, "assistant", true);
});

it("keeps a stop personal and cancels the preview even during a slow follow-up", async () => {
  await clearHistory(db, scope.userId);
  const clientId = crypto.randomUUID();
  const ready = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const llm = script({ content: null, toolCalls: [call("post_notice", { title: "Office", body: "Office closed today", target: "batch", batch: "Class 10 Morning" })] });
  vi.mocked(llm.chat).mockResolvedValueOnce({ content: null, toolCalls: [call("post_notice", { title: "Office", body: "Office closed today", target: "batch", batch: "Class 10 Morning" })] })
    .mockImplementationOnce(async () => { ready.resolve(); await release.promise; return say("Do not keep this."); });
  const turn = runTurn({ ...ctx(llm), clientId }, "Post notice to Class 10 Morning, office closed today");
  await ready.promise;
  expect((await db.select().from(aiPendingActions).where(eq(aiPendingActions.userId, scope.userId))).some(p => p.status === "pending")).toBe(true);
  expect(await cancelTurn(db, DEMO_IDS.owner, clientId)).toBe(false);
  expect(await cancelTurn(db, scope.userId, clientId)).toBe(true);
  release.resolve();
  await expect(turn).rejects.toThrow(/stopped/i);
  expect((await chatHistory(db, scope.userId)).some(row => row.role === "assistant")).toBe(false);
  expect((await db.select().from(aiPendingActions).where(eq(aiPendingActions.userId, scope.userId))).some(p => p.status === "pending")).toBe(false);
  expect((await runTurn(ctx(script(say("Welcome"))), "Hi")).text).toBe("Welcome");
});

it("takes over a dead worker and saves exactly one answer", async () => {
  await clearHistory(db, scope.userId);
  const clientId = crypto.randomUUID();
  await db.insert(aiChatMessages).values({ id: clientId, userId: scope.userId, role: "user", content: "Hello",
    createdAt: new Date(Date.now() - 60_000), cards: [{ type: "assistant_results", branches: scope.branchIds,
      replyId: crypto.randomUUID(), attachments: [], results: [], heartbeat: Date.now() - 31_000 }] });
  const llm = script(say("Welcome back"));
  const send = () => runTurn({ ...ctx(llm), clientId }, "Hello");
  expect((await Promise.all([send(), send()])).map(a => a.text)).toEqual(["Welcome back", "Welcome back"]);
  expect(llm.chat).toHaveBeenCalledTimes(1);
  expect(await chatHistory(db, scope.userId)).toHaveLength(2);
});

it("offers dashboard actions without superseded individual tools", () => {
  const names = turnTools("super_admin").map(t => t.name);
  expect(names).toEqual(expect.arrayContaining(["do_action", "action_help", "query_data", "person_report", "add_student"]));
  for (const removed of ["change_class", "fee_dues", "find_students"]) expect(names).not.toContain(removed);
  expect(turnTools("student").map(t => t.name)).toEqual(expect.arrayContaining(["do_action", "action_help", "remember"]));
});

it("strips follow-ups even when the marker arrives one character at a time", () => {
  const raw = "Ready.\nNEXT: Graph it | Show April | Export this | Extra";
  for (let i = 6; i < raw.length; i++) expect(splitAnswer(raw.slice(0, i), true).text).toBe("Ready.");
  expect(splitAnswer(raw)).toEqual({ text: "Ready.", items: ["Graph it", "Show April", "Export this"] });
  expect(splitAnswer("No suggestions").items).toEqual([]);
});

it("checks grouped rupees, percentages, counts and decimals without flagging dates or times", () => {
  const good = "On 2026-10-22 at 15:30, 140 students paid ₹1,23,456.50. In 2024 it was 8.5%.";
  const bad = " It grew 12%. Another 384 joined. Missing ₹4.";
  expect(checkNumbers(good + bad, "140 123456.5 8.5")).toEqual({ text: good, unknown: ["12%", "384", "₹4"] });
});

it("keeps the first report available after forty long messages", () => {
  const first = { ref: "R1", title: "First learner report", basis: "Term", source: { tool: "person_report", args: { name: "First learner" } } };
  const history = recall(Array.from({ length: 42 }, (_, i) => ({
    id: String(i), userId: scope.userId, createdAt: new Date(), tainted: false, role: i % 2 ? "user" : "assistant",
    content: i === 41 ? "Find the first learner" : "Recent chat ".repeat(140),
    cards: [{ type: "assistant_results", branches: [], results: i === 40 ? [first] : [] }],
  })), []);
  const text = history.history.map(m => m.content).join("");
  expect(text).toContain("First learner report");
  expect(text).toContain("Find the first learner");
  expect(text.length).toBeLessThanOrEqual(24000);
  expect(history.saved.get("R1")).toEqual(first);
});

it("reopens a past chat without mixing another thread or its results", async () => {
  await clearHistory(db, scope.userId);
  const first = crypto.randomUUID();
  await chatThread.run(first, () => runTurn(ctx(script(say("Hello"))), "First conversation"));
  expect(await recentMessages(db, scope.userId)).toHaveLength(0);
  await runTurn(ctx(script(say("Hi"))), "Second conversation");
  const rows = await chatThread.run(first, () => chatHistory(db, scope.userId));
  expect(rows.map(m => m.content)).toEqual(["First conversation", "Hello"]);
  expect((await chatHistory(db, scope.userId))[0].content).toBe("Second conversation");
  await clearHistory(db, scope.userId);
  expect(await chatThread.run(first, () => recentMessages(db, scope.userId))).toEqual([]);
});

it("keeps newest history within 24k and excludes a different child", async () => {
  const row = { userId: scope.userId, role: "user", content: "a".repeat(12000), cards: [], createdAt: new Date(), tainted: false };
  const history = recall(["new", "mid", "old"].map(id => ({ ...row, id, content: id + row.content })), []);
  expect(history.history.map(m => m.content?.slice(0, 3))).toEqual(["mid", "new"]);
  expect(history.history.map(m => m.content).join("")).toHaveLength(24000);
  expect(recall([{ ...row, id: "x", cards: [{ type: "assistant_results", child: "a", branches: [], results: [] }] }], [], "b").history).toEqual([]);
});

it("restores only requested results under current permissions, excluding rows from metadata", async () => {
  let reads = 0;
  registerTool(defineTool({
    name: "sample_read", description: "records", kind: "read", perm: "students.view", schema: z.object({}),
    async prepare(c) {
      reads++;
      const result = c.results!.add({ title: "Class sizes", basis: "Today", asOf: "", source: { tool: "sample_read", args: {} },
        rows: [{ value: "private-row-" + reads }], columns: [] });
      return { kind: "answer", summary: "One result", model: { ref: result.ref, paid: 500 } };
    },
  }));
  registerTool(defineTool({
    name: "sample_export", description: "export", kind: "read", perm: "students.view", schema: z.object({ refs: z.array(z.string()) }),
    async prepare(c, a) { return { kind: "answer", model: c.results?.get(a.refs[0])?.rows }; },
  }));
  const first = script({ content: null, toolCalls: [call("sample_read")] }, say("Here are the class sizes."));
  const result = await runTurn(ctx(first), "Check the classes");
  expect(result.text).toContain("class sizes");
  const stored = await db.select().from(aiChatMessages).where(eq(aiChatMessages.userId, scope.userId));
  expect(JSON.stringify(stored)).not.toContain("private-row");
  expect(JSON.stringify(stored)).toContain("sample_read");
  expect((await chatHistory(db, scope.userId)).at(-1)?.cards).toEqual([]);
  await runTurn(ctx(script(say("Hello"))), "Hi");
  expect(reads).toBe(1);
  const next = script({ content: null, toolCalls: [call("sample_export", { refs: ["R1"] })] }, say("Fresh."));
  await runTurn(ctx(next), "Export that");
  expect(reads).toBe(2);
  const seen = JSON.stringify(vi.mocked(next.chat).mock.calls);
  expect(seen).toContain("R1 — Class sizes");
  expect(seen).toContain("private-row-2");
  expect(recall(await recentMessages(db, scope.userId), []).saved.size).toBe(0);
  await clearHistory(db, scope.userId);
});

it("streams restored references only and presents suggestions separately", async () => {
  const events: AgentEvent[] = [];
  const model: ChatLlm = { name: "test", model: "test", async chat(messages, opts) {
    const ref = messages.at(-1)!.content!;
    expect(ref).toMatch(/^\[STU_/);
    const full = "Hello " + ref + "\nNEXT: Look up my classes";
    for (let i = 1; i < full.length; i++) opts?.onText?.(full.slice(0, i));
    return say(full);
  } };
  const pending = runTurn({ ...ctx(model), names: new Set(["Sam"]) }, "Sam", e => events.push(e));
  expect(events[0]).toMatchObject({ type: "step", step: { status: "running" } });
  await pending;
  const text = events.flatMap(e => e.type === "text" ? [e.text] : []);
  expect(text).toContain("Hello Sam");
  expect(text.join("")).not.toMatch(/\[|STU_|NEXT/);
  expect(events.some(e => e.type === "suggestions")).toBe(false);
});

it("keeps only new, available transformations of actual results", () => {
  const items = ["Show Riya", "Chart SSC morning", "Open secret.pdf", "Make a PDF", "Graph it", "Plot this"];
  expect(followUps(items, "Graph fees", "Paid ₹500", ["make_file", "make_chart"], true)).toEqual(["Make a PDF"]);
  expect(followUps(items, "List fees", "Paid ₹500", ["make_chart"], true)).toEqual(["Graph it"]);
  expect(followUps(items, "List fees", "Paid ₹500", ["make_chart"], false)).toEqual([]);
});

it.each([["How many students attend?", "There are 73 students."], ["How much was collected?", "₹1,43,000"],
  ["What is my attendance?", "99.1%"], ["When is her fee due?", "On 2026-10-22."]])("requires a real lookup for %s", async (question, invention) => {
  await clearHistory(db, scope.userId);
  const model = script(say(invention), say(invention));
  const answer = await runTurn(ctx(model), question);
  expect(model.chat).toHaveBeenCalledTimes(2);
  expect(answer.text).toMatch(/couldn.t look up|not look.*up/i);
  expect(answer.text).not.toMatch(/\d/);
});

it("requests one silent correction without repeating a false figure", async () => {
  const model = script({ content: null, toolCalls: [call("sample_read")] }, say("There are 801. You supplied 150."), say("There are 802. You supplied 150."));
  const result = await runTurn(ctx(model), "Check 150");
  expect(result.text).toContain("You supplied 150.");
  expect(result.text).not.toMatch(/801|802/);
  expect(result.text).not.toContain("couldn’t verify part");
  expect(model.chat).toHaveBeenCalledTimes(3);
  expect(vi.mocked(model.chat).mock.calls[2][0].at(-1)?.content).toContain("801");
});

it("can verify a new total using only calculate during correction", async () => {
  if (!toolByName("calculate")) registerTool(defineTool({
    name: "calculate", description: "sum", kind: "read", perm: "assistant.use", schema: z.looseObject({}),
    async prepare() { return { kind: "answer", model: { value: 675 } }; },
  }));
  const model = script({ content: null, toolCalls: [call("sample_read")] }, say("It is ₹675."),
    { content: null, toolCalls: [call("calculate", { operation: "sum", values: [500, 150, 25] })] });
  expect((await runTurn(ctx(model), "Add 150 and 25 to the payment")).text).toBe("It is ₹675.");
  expect(vi.mocked(model.chat).mock.calls[2][1]?.tools?.map(t => t.function.name)).toEqual(["calculate"]);
});

it.each([["234 x 567?", "132678"], ["15% off Rs 4,000", "₹3,400"], ["Draft an example notice", "Example: please pay ₹800."],
  ["Explain a share", "Half of ₹650 is ₹325."]])("keeps non-record numbers for %s", async (request, reply) => {
  expect((await runTurn(ctx(script(say(reply))), request)).text).toBe(reply);
});

it("accepts a previously verified amount in a pronoun follow-up without another correction", async () => {
  registerTool(defineTool({
    name: "sample_payment", description: "paid", kind: "read", perm: "fees.view", schema: z.object({}),
    async prepare() { return { kind: "answer", model: { paid: 500 } }; },
  }));
  const model = script({ content: null, toolCalls: [call("sample_payment")] }, say("He paid ₹500."), say("He paid ₹500."));
  await runTurn(ctx(model), "Check Aarav's payment");
  const r = await runTurn(ctx(model), "How much did he pay?");
  expect(r.text).toBe("He paid ₹500.");
  expect(model.chat).toHaveBeenCalledTimes(3);
  const arithmetic = script({ content: null, toolCalls: [call("query_data", { dataset: "missing" })] },
    { content: null, toolCalls: [call("calculate", { operation: "divide", values: [500, 2] })] }, say("Average per batch is ₹250."));
  const derived = await runTurn(ctx(arithmetic), "Average across 2 batches?");
  expect(derived.text).toContain("₹250");
});

it("passes the proposed role to the resolver and restores its matching report tables only once", async ({ onTestFinished }) => {
  const lookups: object[] = [];
  const report = defineTool({
    name: "person_report", description: "report", kind: "read", perm: "assistant.use",
    schema: z.strictObject({ name: z.string(), kind: z.string().optional() }),
    async prepare(c, args) {
      lookups.push(args);
      for (const table of ["Classes", "Feedback"]) {
        c.results!.add({ title: table, basis: "Today", asOf: "", rows: [{ table }], columns: [],
          source: { tool: "person_report", args: { name: "staff-id", kind: "teacher", table } } });
      }
      return { kind: "answer", model: { kind: "teacher" } };
    },
  });
  const registered = toolByName(report.name);
  if (registered) {
    const mock = vi.spyOn(registered, "prepare").mockImplementation(report.prepare);
    onTestFinished(() => { mock.mockRestore(); });
  } else registerTool(report);
  registerTool(defineTool({
    name: "sample_tables", description: "export", kind: "read", perm: "assistant.use",
    schema: z.object({ refs: z.array(z.string()) }),
    async prepare(c, a) { return { kind: "answer", model: a.refs.map(r => c.results?.get(r)?.title) }; },
  }));
  await clearHistory(db, scope.userId);
  const model = script({ content: null, toolCalls: [call("person_report", { name: "Abhishek Verma", kind: "student" })] },
    say("Teacher report."), { content: null, toolCalls: [call("sample_tables", { refs: ["R2", "R1"] })] }, say("Ready."));
  await runTurn(ctx(model), "Give me a report on Abhishek Verma and highlight the classes");
  await runTurn(ctx(model), "Make a PDF of that");
  expect(lookups).toEqual([{ name: "Abhishek Verma", kind: "student" }, { name: "staff-id", kind: "teacher" }]);
  expect(vi.mocked(model.chat).mock.calls.at(-1)?.[0].at(-1)?.content).toContain('["Feedback","Classes"]');
});

it("completes other calls before a clarification and a preview, then summarises without tools", async () => {
  const model = script({ content: null, toolCalls: [
    call("ask_user", { question: "Which batch?" }), call("open_page", { page: "dashboard" }),
    call("post_notice", { title: "Office hours", body: "The desk opens early today.", target: "batch", batch: "Class 10 Morning" }),
  ] }, say("I found the classes and drafted the notice. Which batch needs homework?"));
  const r = await runTurn(ctx(model), "List classes and draft the notice for Class 10 Morning and set homework");
  expect(r.cards.map(c => c.type)).toEqual(expect.arrayContaining(["choices", "link", "preview"]));
  expect(r.text).toContain("drafted the notice");
  expect(r.text).toContain("press Confirm");
  expect(vi.mocked(model.chat).mock.calls[1][1]?.tools).toBeUndefined();
});

it("can repair a failed read after a parallel preview and finish more changes", async () => {
  const notice = call("post_notice", { title: "Class reminder", body: "Please bring notebooks.", target: "batch", batch: "Class 10 Morning" });
  const model = script({ content: null, toolCalls: [call("open_page", { page: "unknown" }), notice] },
    { content: null, toolCalls: [call("open_page", { page: "dashboard" })] }, say("The dashboard link and notice are ready."));
  const result = await runTurn(ctx(model), "Find the dashboard and draft a notice for Class 10 Morning");
  expect(result.cards.map(c => c.type)).toEqual(["preview", "link"]);
  const remaining = vi.mocked(model.chat).mock.calls[1][1]?.tools?.map(t => t.function.name);
  expect(remaining).toContain("open_page");
  expect(remaining).toContain("post_notice");
  expect(result.text).toContain("press Confirm");
});

it("deduplicates proposals across steps, blocks a dependent fee and caps previews at five", async () => {
  const notices = Array.from({ length: 6 }, (_, i) => call("post_notice", {
    title: "Homework " + i, body: "Bring books.", target: "batch", batch: "Class 10 Morning",
  }));
  const model = script({ content: null, toolCalls: [notices[0]] }, { content: null, toolCalls: [
    notices[0], call("record_fee", { student: "Riya", amountRupees: 2000, mode: "cash" }),
    call("do_action", { action: "add_student", values: { name: "Riya", phone: "9000000243", batch: "Class 10 Morning" } })] },
    { content: null, toolCalls: notices.slice(1) }, say("Please review these changes."));
  const result = await runTurn(ctx(model), "Add Riya, record her fee and post six notices");
  const previews = result.cards.filter(c => c.type === "preview");
  expect(previews).toHaveLength(5);
  expect(new Set(previews.map(c => JSON.stringify(c.preview))).size).toBe(5);
  expect(result.text).toContain("Confirm the new admission first");
  expect(result.text).toContain("up to five");
});

it("keeps the model-selected payment filters independent of the wording", async ({ onTestFinished }) => {
  const inputs: unknown[] = [];
  const query = defineTool({
    name: "query_data", description: "query", kind: "read", perm: "fees.view", schema: z.looseObject({}),
    async prepare(_ctx, args) { inputs.push(args); return { kind: "answer", model: { ref: "R1" } }; },
  });
  const registered = toolByName(query.name);
  if (registered) {
    const mock = vi.spyOn(registered, "prepare").mockImplementation(query.prepare);
    onTestFinished(() => { mock.mockRestore(); });
  } else registerTool(query);
  const filters = [{ column: "kind", op: "is", value: "payment" }];
  const params = { dataset: "payments", columns: ["date"], group_by: ["date"], measures: [{ column: "net", fn: "sum" }], filters };
  for (const request of ["Graph fees collected", "Graph gross fees collected"]) {
    await runTurn(ctx(script({ content: null, toolCalls: [call("query_data", params)] }, say("Ready"))), request);
  }
  expect(inputs[0]).not.toHaveProperty("columns");
  expect(inputs[0]).toMatchObject({ filters });
  expect(inputs[1]).toMatchObject({ filters });
});

it.each(["reconnect", "concurrent"])("shares one user message, answer and draft on %s", async mode => {
  await clearHistory(db, scope.userId);
  const drafts = () => db.select().from(aiPendingActions).where(eq(aiPendingActions.userId, scope.userId));
  const before = (await drafts()).length;
  const clientId = crypto.randomUUID();
  const model = script({ content: null, toolCalls: [call("post_notice", {
    title: "Books", body: "Bring the workbook.", target: "batch", batch: "Class 10 Morning",
  })] }, say("Please check the notice."));
  const send = () => runTurn({ ...ctx(model), clientId }, "Draft a notice for Class 10 Morning");
  const [first, second] = mode === "concurrent" ? await Promise.all([send(), send()]) : [await send(), await send()];
  expect(second).toEqual(first);
  expect(first.outcome).toBe("preview");
  expect(model.chat).toHaveBeenCalledTimes(2);
  expect((await chatHistory(db, scope.userId)).map(row => row.role)).toEqual(["user", "assistant"]);
  expect(await drafts()).toHaveLength(before + 1);
});

it("accepts 12,000 characters and enforces the branch ceiling across users until midnight IST", async () => {
  vi.stubEnv("AI_BRANCH_DAILY_LIMIT", "1");
  try {
    const model = script(say("Ready"), say("Ready"));
    const now = new Date("2031-01-01T18:29:00Z");
    const other = makeScope((await loadAuthedUser(db, DEMO_IDS.teacherMath))!);
    const attempts = await Promise.allSettled([scope, other].map(sc => runTurn({ ...ctx(model), scope: sc, now }, "a".repeat(12000))));
    expect(attempts.filter(a => a.status === "fulfilled")).toHaveLength(1);
    expect(String(attempts.find(a => a.status === "rejected")?.reason)).toContain("midnight IST");
    expect((await runTurn({ ...ctx(model), now: new Date(+now + 60000) }, "hi")).text).toBe("Ready");
    expect((await runTurn(ctx(model), "a".repeat(12001))).text).toContain("12,000");
  } finally { vi.unstubAllEnvs(); }
});

it("names the delivered file when the accompanying figure was not supported", async () => {
  registerTool(defineTool({
    name: "delivered_file", description: "export", kind: "read", perm: "students.view", schema: z.object({}),
    async prepare() {
      return { kind: "answer", model: { status: "created" }, card: { type: "file", title: "Attendance", format: "pdf",
        name: "Attendance.pdf", href: "/api/assistant/files/example", bytes: 201, parts: 1 } };
    },
  }));
  const model = script({ content: null, toolCalls: [call("delivered_file")] }, say("It lists 850 students."), say("It lists 850 students."));
  const result = await runTurn(ctx(model), "Make the file");
  expect(result.text).toContain("Attendance.pdf");
  expect(result.text).not.toMatch(/850|couldn.t verify/);
});

it("keeps the description of a finished file made from an earlier answer", async () => {
  await clearHistory(db, scope.userId);
  const text = "Your PDF is ready. It shows fee collections by batch for 1–28 December 2026.";
  const made = vi.spyOn(toolByName("make_file")!, "prepare").mockResolvedValue({ kind: "answer", model: { ready: true },
    card: { type: "file", title: "Fees", format: "pdf", name: "Fees.pdf", href: "/api/assistant/files/example", bytes: 201, parts: 1 } });
  const make = () => call("make_file", { title: "Fees", format: "pdf", blocks: [{ type: "paragraph", text: "By batch" }] });
  try {
    const model = script({ content: null, toolCalls: [make()] }, say(text), say(text));
    const result = await runTurn(ctx(model), "good, now as a pdf");
    expect(result.text).toContain(text);
    expect(model.chat).toHaveBeenCalledTimes(2);
    const wrong = await runTurn(ctx(script({ content: null, toolCalls: [make()] }, say("It lists 850 students."), say("It lists 850 students."))), "and once more");
    expect(wrong.text).toBe("Your file is ready.");
    expect(wrong.text).not.toMatch(/850|look up/);
  } finally { made.mockRestore(); }
});

it.each([
  ["Of 40 students 60% are girls. How many boys?", "16 students."],
  ["Rita got 71 marks then 13 extra. Find the total.", "84 marks."],
  ["A fee of 600 earns 7% simple interest for 2 years.", "Interest on the fee is ₹84."],
  ["5 days with 3 classes each", "15 classes."],
  ["Split 900 into 6 payments", "Each payment is ₹150."],
])("streams the arithmetic answer to %s", async (question, answer) => {
  const events: AgentEvent[] = [];
  const result = await runTurn(ctx({ name: "math", model: "test", async chat(_, opts) {
    opts?.onText?.("1. Work it out");
    opts?.onText?.(answer);
    return say(answer);
  }}), question, e => events.push(e));
  expect(events).toContainEqual({ type: "text", text: "1. Work it out" });
  expect(result.text).toBe(answer);
});

it("reloads waiting, cancelled, saved and undone states in a reopened chat", async () => {
  const thread = crypto.randomUUID();
  const post = (action: string, values: object) => chatThread.run(thread, () =>
    runTurn(ctx(script({ content: null, toolCalls: [call("do_action", { action, values })] }, say("Review this."))), action));
  const history = () => chatThread.run(thread, async () => recall(await recentMessages(db, scope.userId), scope.branchIds)
    .history.map(m => m.content).join("\n"));
  const edit = async () => {
    const reply = await post("edit_student", { student: "Aarav", changes: { school: "New Academy" } });
    return reply.cards.find(c => c.type === "preview")!.actionId;
  };
  const id = await edit();
  expect(await history()).toContain("waiting for Confirm");
  await cancelPending(db, scope, id);
  expect(await history()).toContain("cancelled");
  expect(await confirmPending(db, scope, await edit())).toMatchObject({ ok: true });
  expect(await history()).toMatch(/saved at .*IST.*can undo.*New Academy/);
  const undo = (await post("undo", {})).cards.find(c => c.type === "preview")!;
  expect(await confirmPending(db, scope, undo.actionId)).toMatchObject({ ok: true });
  expect(await history()).toContain("undone");
});

it("lets twelve users reach their providers before any provider returns", async () => {
  const gate = Promise.withResolvers<void>();
  let count = 0;
  const llm: ChatLlm = { name: "local", model: "local", async chat() {
    if (++count === 12) gate.resolve();
    await gate.promise;
    return say("OK");
  }};
  const requests = Array.from({ length: 12 }, () => callModel({ ...ctx(llm), scope: { ...scope, userId: crypto.randomUUID() },
    branchId: DEMO_IDS.geeta, message: { reserved: false } }, "assistant", [{ role: "user", content: "Hello" }]));
  await Promise.all(requests);
  expect(count).toBe(12);
}, 30000);

it("warns staff before both daily ceilings and counts only messages", async () => {
  vi.stubEnv("AI_USER_DAILY_LIMIT", "2");
  vi.stubEnv("AI_BRANCH_DAILY_LIMIT", "3");
  try {
    const now = new Date("2035-08-10T08:00:00Z");
    const send = () => runTurn({ ...ctx(script(say("Hello"))), now }, "Hi");
    expect((await send()).text).toContain("You have 1 message");
    expect((await send()).text).toContain("centre has 1 message");
    await expect(send()).rejects.toThrow(/your daily/i);
  } finally { vi.unstubAllEnvs(); }
});

beforeAll(() => {
  registerTool(defineTool({
    name: "sample_balance", description: "balance", kind: "read", perm: "fees.view", schema: z.object({}),
    async prepare(c) {
      const rows = [{ batch: "Day class", balance: 7800 }];
      c.results!.add({ title: "Balance", basis: "Today", asOf: "", source: { tool: "sample_balance", args: {} }, rows,
        columns: [{ key: "batch", label: "Batch", type: "text" }, { key: "balance", label: "Balance", type: "rupees" }] });
      return { kind: "answer", model: rows };
    },
  }));
});

it("checks a calculated instalment against the lookup and the user's stated divisor", async () => {
  for (const [divisor, expected] of [[4, 1950], [5, 1560]] as const) {
    await clearHistory(db, scope.userId);
    const reply = "Day class payment per week is ₹" + expected + ".";
    const model = script({ content: null, toolCalls: [call("sample_balance")] },
      { content: null, toolCalls: [call("calculate", { operation: "divide", values: [7800, divisor] })] },
      say(reply), say("Please check the divisor."));
    const answer = await runTurn(ctx(model), "Split the outstanding fee into four weekly payments.");
    if (divisor === 4) {
      expect(answer.text).toContain("₹1,950");
      expect(model.chat).toHaveBeenCalledTimes(3);
    } else expect(answer.text).not.toMatch(/1,?560/);
  }
});

it("checks projected attendance against the register and requested extra lessons", async () => {
  const lookup = toolByName("query_data")!;
  const mock = vi.spyOn(lookup, "prepare").mockResolvedValue({ kind: "answer", model: { facts: { counted_lessons: 18, absent_lessons: 4 } } });
  try {
    for (const total of [20, 21]) {
      await clearHistory(db, scope.userId);
      const rate = (1600 / total).toFixed(1) + "%";
      const model = script({ content: null, toolCalls: [call("query_data", { dataset: "attendance" })] },
        { content: null, toolCalls: [call("calculate", { operation: "divide", values: [16, total] })] },
        say("Projected attendance is " + rate + "."), say("I need to recheck the register."));
      const answer = await runTurn(ctx(model), "If I attend two more classes, what would my attendance be?");
      if (total === 20) expect(answer.text).toContain(rate);
      else expect(answer.text).not.toContain(rate);
    }
  } finally { mock.mockRestore(); }
});

it("keeps the checked shortfall and drops a conflicting opening verdict", async () => {
  await clearHistory(db, scope.userId);
  const model = script({ content: null, toolCalls: [call("sample_balance")] },
    { content: null, toolCalls: [call("calculate", { operation: "difference", values: [7800, 7200] })] },
    say("Yes. Three instalments total ₹7,200. Shortfall is ₹600."));
  const answer = await runTurn(ctx(model), "Will three payments of 2400 be enough?");
  expect(answer.text).toBe("Three instalments total ₹7,200. Shortfall is ₹600.");
});

it("retains the difference from a verified product and only the labelled balance", async () => {
  await clearHistory(db, scope.userId);
  const model = script({ content: null, toolCalls: [call("sample_balance")] },
    { content: null, toolCalls: [call("calculate", { operation: "product", values: [2300, 3] })] },
    say("No. Total is ₹6,900. Shortfall is ₹900."), say("I could not confirm the difference."));
  const answer = await runTurn(ctx(model), "Will three payments of 2300 be enough?");
  expect(answer.text).toBe("No. Total is ₹6,900. Shortfall is ₹900.");
});
