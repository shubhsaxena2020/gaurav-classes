import { beforeAll, beforeEach, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS as ids } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { continueTurn, runTurn } from "@/server/ai/agent/loop";
import { jobsInThread, readJob, stopJob } from "@/server/ai/agent/job";
import { callTimeout } from "@/server/ai/testgen/generate";
import { hideRefs } from "@/server/ai/agent/display-text";
import type { ChatLlm, ChatMessage, ChatResult } from "@/server/ai/agent/llm";
import type { ToolCtx } from "@/server/ai/agent/tools";

let db: DB, teacher: Omit<ToolCtx, "now">, batch: string;
beforeAll(async () => {
  db = await createTestDb("multi");
  teacher = { db, scope: makeScope((await loadAuthedUser(db, ids.teacherMath))!), ip: "" };
  const owner = makeScope((await loadAuthedUser(db, ids.owner))!);
  for (const feature of ["assistant", "test_generator"] as const) for (const b of [ids.geeta, ids.kalyanpur, ids.kakadeo]) await setSwitch(db, owner, b, feature, true);
  const [link] = await db.select().from(s.batchTeachers).where(eq(s.batchTeachers.teacherId, ids.teacherMath));
  batch = (await db.select().from(s.batches).where(eq(s.batches.id, link.batchId)))[0].name;
}, 120_000);
// The tests share one teacher, whose hourly caps they would otherwise use up.
beforeEach(async () => { await db.delete(s.aiJobs); await db.delete(s.aiCalls); });

const words = ["mango", "river", "ledger", "planet", "bicycle", "window", "engine", "garden", "bridge", "candle", "pillow", "rocket", "saddle", "tunnel", "violin", "walnut", "anchor", "basket", "copper", "dragon"];
const call = (name: string, args: object) => ({ id: crypto.randomUUID(), type: "function" as const, function: { name, arguments: JSON.stringify(args) } });
const say = (content: string, ...toolCalls: ChatResult["toolCalls"]) => ({ content, toolCalls });

/** Writes only `allowed` questions until told otherwise. The solver disagrees with the key of every question about a dragon. */
function model(title: string, count: number) {
  const state = { allowed: count, written: 0, planned: 0, answers: 0, writing: 0, gate: undefined as Promise<void> | undefined };
  const llm: ChatLlm = { name: "demo", model: "demo", async chat(messages: ChatMessage[]) {
    const system = String(messages[0].content), last = String(messages.at(-1)!.content);
    if (system.startsWith("TASK:GENERATE")) {
      state.writing++;
      await state.gate;
      const ask = Number(/COUNT: (\d+)/.exec(last)![1]);
      const n = Math.min(ask, state.allowed - state.written);
      const items = Array.from({ length: Math.max(0, n) }, () => {
        const i = state.written++, w = words[i % words.length];
        return { type: "mcq_single", body: `${title} ${w} ${title}${i} ${w}${title} ${title}${w} ${i}${w} ${w}${i} letters?`, options: ["one " + w, "two " + w, "three " + w, "four " + w], answer: 0, explanation: "Count the letters.", topic: "Counting", difficulty: "easy", difficulty_reason: "One step." };
      });
      return say(JSON.stringify(items));
    }
    if (system.startsWith("TASK:SOLVE")) {
      const asked = JSON.parse(last.slice(last.indexOf("["), last.lastIndexOf("]") + 1)) as { id: string; question: string }[];
      return say(JSON.stringify(asked.map(q => ({ id: q.id, choice: q.question.includes("dragon") ? 1 : 0, value: null, ambiguous: false, multiple_correct: false, working: "Counted again by hand." }))));
    }
    if (!state.planned++) {
      await new Promise(done => setTimeout(done, 3200));
      return say("", call("order_parts", { parts: [{ part: "Write the paper", done: false, questions: count }] }),
        call("create_paper", { batch, count }));
    }
    state.answers++;
    return say("The paper is ready.", call("order_parts", { parts: [{ part: "Write the paper", done: true, questions: count }] }));
  } };
  return { llm, state };
}
const drafts = async () => db.select().from(s.tests).where(and(eq(s.tests.createdBy, ids.teacherMath), eq(s.tests.status, "draft")));
const replies = async (thread: string) => db.select().from(s.aiChatMessages).where(and(eq(s.aiChatMessages.userId, ids.teacherMath), eq(s.aiChatMessages.role, "assistant"))).then(rows => rows.filter(r => r.content.includes(thread)));

it("carries a paper over requests until the ordered count is saved, once", async () => {
  const { llm, state } = model("First", 12);
  state.allowed = 5;
  const clientId = crypto.randomUUID(), before = (await drafts()).length;
  // The time given to one request: a little more than the reserve it keeps for saving.
  const ctx = { ...teacher, llm, turnMs: 38_000 };
  let result = await runTurn({ ...ctx, clientId }, "Make a 12 question paper");
  expect(result.job).toMatchObject({ status: "waiting", auto: true, parts: [{ done: false, detail: "5 of 12 questions" }] });
  expect(result.text).toContain("not finished yet");
  state.allowed = 12;

  // Only the first request is cut short: later ones have the usual time.
  const later = { ...teacher, llm };
  const both = await Promise.allSettled([continueTurn(later, clientId), continueTurn(later, clientId)]);
  expect(both.filter(r => r.status === "fulfilled")).toHaveLength(1);
  result = (both.find(r => r.status === "fulfilled") as PromiseFulfilledResult<typeof result>).value;
  for (let i = 0; i < 3 && result.job?.status === "waiting"; i++) result = await continueTurn(later, clientId);

  expect(result.job).toMatchObject({ status: "done", parts: [{ done: true, detail: "12 of 12 questions" }] });
  const made = await drafts();
  expect(made).toHaveLength(before + 1);
  const held = await db.select().from(s.testQuestions).where(eq(s.testQuestions.testId, made.at(-1)!.id));
  expect(held).toHaveLength(12);
  expect(new Set(held.map(q => q.body)).size).toBe(12);
  expect(result.cards.filter(c => c.type === "paper")).toHaveLength(1);
  expect(result.text).toContain("12 of 12 questions");
  expect(await replies("12 of 12 questions")).toHaveLength(1);
  await expect(continueTurn(later, clientId)).rejects.toThrow(/already finished/);
}, 180_000);

it("reports a key changed by two blind solves and never marks a short paper done", async () => {
  const { llm, state } = model("Second", 20);
  state.allowed = 20;
  const result = await runTurn({ ...teacher, llm, clientId: crypto.randomUUID() }, "Make a 20 question paper");
  expect(result.job?.status).toBe("done");
  expect(result.text).toMatch(/Corrected: question \d+, key A changed to B/);

  const short = model("Third", 10);
  short.state.allowed = 0;
  const none = await runTurn({ ...teacher, llm: short.llm, clientId: crypto.randomUUID() }, "Make a 10 question paper");
  expect(none.job?.parts[0].done).toBe(false);
}, 180_000);

it("keeps the draft when stopped, and goes on from Continue", async () => {
  const { llm, state } = model("Fourth", 10);
  state.allowed = 5;
  const clientId = crypto.randomUUID(), ctx = { ...teacher, llm, turnMs: 38_000 };
  await runTurn({ ...ctx, clientId }, "Make a 10 question paper");
  await stopJob(db, ids.teacherMath, clientId);
  expect((await readJob(db, ids.teacherMath, clientId))?.status).toBe("stopped");
  expect(await jobsInThread(db, ids.teacherMath, "")).toEqual(expect.arrayContaining([expect.objectContaining({ id: clientId })]));
  const before = (await drafts()).length;
  state.allowed = 10;
  const later = { ...teacher, llm };
  let result = await continueTurn(later, clientId);
  for (let i = 0; i < 3 && result.job?.status === "waiting"; i++) result = await continueTurn(later, clientId);
  expect(result.job).toMatchObject({ status: "done", parts: [{ done: true, detail: "10 of 10 questions" }] });
  expect(await drafts()).toHaveLength(before);
}, 180_000);

it("waits for the stopped attempt when Continue is pressed at once", async () => {
  const { llm, state } = model("Fifth", 10);
  state.allowed = 5;
  const clientId = crypto.randomUUID(), ctx = { ...teacher, llm };
  await runTurn({ ...ctx, turnMs: 38_000, clientId }, "Make a 10 question paper");
  // The stopped attempt still uses up what it asked for, so there is room for both.
  state.allowed = 40;
  let open!: () => void;
  state.gate = new Promise(done => { open = done; });
  const seen = state.writing;
  const first = continueTurn(ctx, clientId).catch(() => undefined);
  while (state.writing === seen) await new Promise(done => setTimeout(done, 100));
  const [held] = await db.select().from(s.aiJobs).where(eq(s.aiJobs.status, "running"));
  await stopJob(db, ids.teacherMath, clientId);
  open();
  await first;
  // The stopped attempt is still on record as writing for a few seconds, as when its last call is slow to return.
  await db.update(s.aiJobs).set({ status: "running" }).where(eq(s.aiJobs.id, held.id));
  const ends = setTimeout(() => { void db.update(s.aiJobs).set({ status: "failed" }).where(eq(s.aiJobs.id, held.id)).then(() => undefined); }, 6000);
  let result = await continueTurn(ctx, clientId);
  clearTimeout(ends);
  for (let i = 0; i < 3 && result.job?.status === "waiting"; i++) result = await continueTurn(ctx, clientId);
  expect(result.job).toMatchObject({ status: "done", parts: [{ done: true, detail: "10 of 10 questions" }] });
  expect(result.text).not.toContain("already being generated");
}, 180_000);

it("takes result labels out of what a person reads", () => {
  expect(hideRefs("Algebra is weakest (R1), then ratios [R2, R3].")).toBe("Algebra is weakest, then ratios.");
  expect(hideRefs("Room (R1) is free.", "Is room (R1) free?")).toBe("Room (R1) is free.");
});

it("gives a model call a whole number of milliseconds", () => {
  const ms = callTimeout(0, 1, 156_779 * 0.75);
  expect(Number.isInteger(ms)).toBe(true);
  expect(() => AbortSignal.timeout(ms)).not.toThrow();
});
