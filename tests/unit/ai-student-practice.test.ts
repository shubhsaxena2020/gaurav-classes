import { beforeAll, expect, it } from "vitest";
import { and, eq, isNotNull, lte } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { DEMO_IDS as ids } from "@/db/seed";
import { studentContextById } from "@/server/access";
import { studentTests } from "@/server/tests";
import { loadPaper } from "@/server/ai/agent/documents/paper";
import type { ToolCtx } from "@/server/ai/agent/tools";

let db: DB, ctx: ToolCtx, released: string[];
beforeAll(async () => {
  db = await createTestDb("multi");
  const owner = makeScope((await loadAuthedUser(db, ids.owner))!);
  for (const b of [ids.geeta, ids.kalyanpur, ids.kakadeo]) await setSwitch(db, owner, b, "assistant", true);
  // A signed-in student who has at least one released result.
  for (const a of await db.select().from(s.attempts).where(isNotNull(s.attempts.submittedAt))) {
    const [row] = await db.select().from(s.students).where(eq(s.students.id, a.studentId));
    const user = row.userId && await loadAuthedUser(db, row.userId);
    if (!user) continue;
    const student = (await studentContextById(db, row.id))!;
    const done = (await studentTests(db, student)).filter(t => t.state === "results");
    if (!done.length) continue;
    ctx = { db, scope: makeScope(user)!, ip: "", now: new Date() };
    released = (await db.select().from(s.testQuestions)).filter(q => done.some(t => t.id === q.testId)).map(q => q.body);
    return;
  }
  throw new Error("No student with a released result in the seed");
}, 120_000);

const written = (n: number) => Array.from({ length: n }, (_, i) => ({ question: `New practice question ${i}: what is ${i} + 1?`, options: ["1", "2", "3", "4"], answer: "A" as const, explanation: "Add one." }));

it("gives a student only questions released to them and new ones, never the bank or an open test", async () => {
  const open = (await db.select().from(s.questions)).map(q => q.body).filter(b => !released.includes(b));
  expect(open.length).toBeGreaterThan(0);
  const paper = await loadPaper(ctx, { type: "questions", bank: { batch: "any", count: released.length + 2, bilingual: false }, new_questions: written(2) });
  expect(paper.practice).toBe(true);
  expect(paper.questions).toHaveLength(released.length + 2);
  const stems = paper.questions.map(q => q.stem).join("\n");
  for (const body of open) expect(stems).not.toContain(body);
  expect(paper.questions.every(q => q.answer === undefined)).toBe(true);
});

it("says how many are missing instead of filling from the bank", async () => {
  await expect(loadPaper(ctx, { type: "questions", bank: { batch: "any", count: released.length + 5, bilingual: false } }))
    .rejects.toThrow(/Write the other 5 in new_questions/);
});

it("makes one PDF with the answers on a separate page, whatever key options were asked for", async () => {
  const { makeFile } = await import("@/server/ai/agent/make-file");
  const { fileSpec } = await import("@/server/ai/agent/documents/spec");
  const spec = fileSpec.parse({ format: "pdf", title: "Practice", blocks: [{ type: "questions", with_answers: true, bank: { batch: "any", count: 10 }, new_questions: written(10) }] });
  const card = await makeFile({ ...ctx, results: { all: () => [], get: () => undefined } as never, emit: () => {} }, spec);
  expect(card.format).toBe("pdf");
  expect(card).not.toHaveProperty("answerKey");
  expect(card.parts).toBeGreaterThan(1);
});
