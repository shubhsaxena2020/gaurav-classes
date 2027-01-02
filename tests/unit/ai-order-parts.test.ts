import { beforeAll, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS as ids } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { createTest } from "@/server/tests";
import { setSwitch } from "@/server/ai/service";
import { runTurn } from "@/server/ai/agent/loop";
import type { ChatLlm, ChatResult } from "@/server/ai/agent/llm";
import { toolByName, type ToolCtx } from "@/server/ai/agent/tools";

let db: DB, teacher: ToolCtx;
beforeAll(async () => {
  db = await createTestDb("multi");
  teacher = { db, scope: makeScope((await loadAuthedUser(db, ids.teacherMath))!), now: new Date(), ip: "" };
  const owner = makeScope((await loadAuthedUser(db, ids.owner))!);
  for (const b of [ids.geeta, ids.kalyanpur, ids.kakadeo]) await setSwitch(db, owner, b, "assistant", true);
});

const call = (name: string, args: object) => ({ id: crypto.randomUUID(), type: "function" as const, function: { name, arguments: JSON.stringify(args) } });
const parts = (a: object, b: object) => call("order_parts", { parts: [{ part: "Explain the ratio", done: false, ...a }, { part: "Check the answers", done: false, ...b }] });
function model(replies: ChatResult[]) {
  const seen: string[] = [];
  const llm: ChatLlm = { name: "demo", model: "demo", async chat(messages) {
    seen.push(String(messages.at(-1)!.content));
    return replies[Math.min(seen.length, replies.length) - 1];
  } };
  return { llm, seen };
}

it("sends an answer back while a listed part is open, and names what was not done", async () => {
  const { llm, seen } = model([
    { content: null, toolCalls: [parts({}, {})] },
    { content: "A ratio compares two amounts.", toolCalls: [] },
    { content: "A ratio compares two amounts.", toolCalls: [parts({ done: true }, { reason: "There is no paper to check." })] },
  ]);
  const result = await runTurn({ ...teacher, llm }, "Explain a ratio and check my answers");
  expect(seen[2]).toMatch(/not settled[\s\S]*Explain the ratio[\s\S]*Check the answers/);
  expect(seen).toHaveLength(3);
  expect(result.text).toBe("A ratio compares two amounts.\n\nNot done:\n- Check the answers — There is no paper to check.");
});

it("says so when the model never settles a part", async () => {
  const { llm, seen } = model([{ content: null, toolCalls: [parts({ done: true }, {})] }, { content: "Ratios compare amounts.", toolCalls: [] }]);
  const result = await runTurn({ ...teacher, llm }, "Explain a ratio and check my answers");
  expect(seen).toHaveLength(4);
  expect(result.text).toMatch(/Not done:\n- Check the answers\nI did not get to these/);
});

it("reads a hidden draft and corrects a wrong key", async () => {
  const [q] = await db.select().from(s.questions).where(and(eq(s.questions.type, "mcq_single")));
  const [link] = await db.select().from(s.batchTeachers).where(eq(s.batchTeachers.teacherId, ids.teacherMath));
  const draft = await createTest(db, teacher.scope, { batchId: link.batchId, title: "Keys to check", startsAt: new Date(Date.now() + 86400000),
    endsAt: new Date(Date.now() + 90000000), durationMin: 30, marks: 100, negative: 0, picks: [{ questionId: q.id }] });
  const tool = toolByName("check_draft")!;
  const first = await tool.prepare(teacher, tool.schema.parse({}));
  if (first.kind !== "answer") throw Error("no draft");
  const read = first.model as { questions: { key: string }[] };
  const other = read.questions[0].key === "A" ? "B" : "A";
  const second = await tool.prepare(teacher, tool.schema.parse({ paper: "keys to", fixes: [{ question: 1, correct: other }, { question: 9, correct: "A" }] }));
  expect(second).toMatchObject({ kind: "answer", card: { type: "paper", testId: draft.id }, model: { changed: [1], failed: [expect.stringContaining("9")], questions: [{ key: other }] } });
});
