import { beforeAll, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { createTestDb, type DB } from "@/db";
import { aiChatMessages } from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { checkNumbers, splitAnswer } from "@/server/ai/agent/answer";
import { runTurn, chatHistory, clearHistory } from "@/server/ai/agent/loop";
import { recall, recentMessages } from "@/server/ai/agent/memory";
import type { AgentEvent } from "@/server/ai/agent/events";
import type { ChatLlm, ChatResult } from "@/server/ai/agent/llm";
import { defineTool, registerTool } from "@/server/ai/agent/tools";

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
      return { kind: "answer", summary: "One result", model: { ref: result.ref } };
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
  expect(events.at(-2)).toMatchObject({ type: "suggestions", items: ["Look up my classes"] });
});

it("requests one correction and removes an unsupported sentence even after correction", async () => {
  const model = script(say("There are 801. You supplied 150."), say("There are 802. You supplied 150."));
  const result = await runTurn(ctx(model), "Check 150");
  expect(result.text).toBe("You supplied 150.");
  expect(model.chat).toHaveBeenCalledTimes(2);
  expect(vi.mocked(model.chat).mock.calls[1][0].at(-1)?.content).toContain("801");
});

it("completes other calls before a clarification and a preview, then summarises without tools", async () => {
  const model = script({ content: null, toolCalls: [
    call("ask_user", { question: "Which batch?" }), call("list_batches"),
    call("post_notice", { title: "Office hours", body: "The desk opens early today.", target: "batch", batch: "Class 10 Morning" }),
  ] }, say("I found the classes and drafted the notice. Which batch needs homework?"));
  const r = await runTurn(ctx(model), "List classes and draft the notice for Class 10 Morning and set homework");
  expect(r.cards.map(c => c.type)).toEqual(expect.arrayContaining(["choices", "result", "preview"]));
  expect(r.text).toContain("drafted the notice");
  expect(r.text).toContain("press Confirm");
  expect(vi.mocked(model.chat).mock.calls[1][1]?.tools).toBeUndefined();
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
