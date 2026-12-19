/** R9d real-Postgres races (TEST_PG_URL): attempt submit vs autosave, publish vs first attempt, parallel job reservations. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/db/schema";
import type { DB } from "@/db";
import { migrations } from "@/db/migrations.generated";
import { seed, DEMO_IDS } from "@/db/seed";
import { makeScope, type Scope } from "@/server/scope";
import { loadAuthedUser } from "@/server/auth-core";
import { studentContext, type StudentContext } from "@/server/access";
import { createTest, saveAnswer, setTestPublished, startAttempt, submitAttempt } from "@/server/tests";
import { JOB_LIMITS, reserveGenerationJob } from "@/server/ai/testgen/jobs";

const url = process.env.TEST_PG_URL;

describe.skipIf(!url)("R9d real Postgres", () => {
  let admin: ReturnType<typeof postgres>;
  let client: ReturnType<typeof postgres>;
  let dbName = "";
  let db: DB;
  let owner: Scope;
  let ctx: StudentContext;
  let qids: string[] = [];

  async function newTest(title: string, status: "draft" | "published") {
    const bank = await db.select().from(schema.questions).where(eq(schema.questions.branchId, ctx.branchId)).limit(3);
    const now = Date.now();
    const t = await createTest(db, owner, { batchId: ctx.batchIds[0], title, startsAt: new Date(now - 3600_000), endsAt: new Date(now + 36 * 3600_000), durationMin: 60, marks: 100, negative: 0, picks: bank.map((q) => ({ questionId: q.id })) });
    if (status === "published") await db.update(schema.tests).set({ status }).where(eq(schema.tests.id, t.id));
    qids = (await db.select().from(schema.testQuestions).where(eq(schema.testQuestions.testId, t.id))).map((q) => q.id);
    return t.id;
  }

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} });
    dbName = `gc_r9d_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    await admin.unsafe(`create database ${dbName}`);
    const u = new URL(url!);
    u.pathname = `/${dbName}`;
    client = postgres(u.toString(), { max: 16, prepare: false, onnotice: () => {} });
    for (const m of migrations) for (const stmt of m.statements) await client.unsafe(stmt);
    db = drizzle(client, { schema }) as unknown as DB;
    await seed(db, { multiBranch: true });
    owner = makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!);
    ctx = (await studentContext(db, DEMO_IDS.student2))!;
  }, 900_000);

  afterAll(async () => {
    await client?.end({ timeout: 5 });
    if (dbName) await admin.unsafe(`drop database if exists ${dbName} with (force)`);
    await admin?.end({ timeout: 5 });
  });

  it("final submit racing many autosaves: the stored score always matches the stored answers", async () => {
    for (let round = 0; round < 5; round++) {
      const testId = await newTest(`race ${round}`, "published");
      const a = await startAttempt(db, ctx, testId);
      const saves = Array.from({ length: 12 }, (_, i) => saveAnswer(db, ctx, a.id, qids[i % qids.length], { options: [i % 3] }).catch(() => undefined));
      const sub = submitAttempt(db, ctx, a.id, { [qids[0]]: { options: [0] } }).catch(() => undefined);
      await Promise.all([...saves, sub]);
      const [row] = await db.select().from(schema.attempts).where(eq(schema.attempts.id, a.id));
      expect(row.submittedAt).not.toBeNull();
      const stored = await db.select().from(schema.attemptAnswers).where(eq(schema.attemptAnswers.attemptId, a.id));
      expect(stored.length).toBeGreaterThan(0);
      expect(row.correct! + row.wrong! + row.skipped!).toBe(qids.length);
      // the answers did not change after the score was stored (a late autosave is refused)
      const before = JSON.stringify(stored.map((r) => [r.testQuestionId, r.response]).sort());
      await saveAnswer(db, ctx, a.id, qids[1], { options: [2] }).catch(() => undefined);
      const after = JSON.stringify((await db.select().from(schema.attemptAnswers).where(eq(schema.attemptAnswers.attemptId, a.id))).map((r) => [r.testQuestionId, r.response]).sort());
      expect(after).toBe(before);
    }
  });

  it("hiding a test racing its first attempt: either the hide wins and no attempt exists, or the attempt wins and the hide is refused", async () => {
    for (let round = 0; round < 6; round++) {
      const testId = await newTest(`hide ${round}`, "published");
      const [h, s] = await Promise.allSettled([setTestPublished(db, owner, testId, false), startAttempt(db, ctx, testId)]);
      const attempts = await db.select().from(schema.attempts).where(and(eq(schema.attempts.testId, testId)));
      const [t] = await db.select().from(schema.tests).where(eq(schema.tests.id, testId));
      if (h.status === "fulfilled") {
        expect(t.status).toBe("draft");
        expect(attempts.length).toBe(0);
        expect(s.status).toBe("rejected");
      } else {
        expect(t.status).toBe("published");
        expect(attempts.length).toBe(1);
      }
    }
  });

  it("parallel job reservations never exceed the centre's running cap", async () => {
    const res = await Promise.allSettled(Array.from({ length: 14 }, () => reserveGenerationJob(db, { branchId: DEMO_IDS.geeta, userId: DEMO_IDS.owner, useWeb: false })));
    expect(res.filter((r) => r.status === "fulfilled").length).toBe(JOB_LIMITS.centreRunning);
  });
});
