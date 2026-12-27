import { and, asc, eq, isNotNull, isNull, lte } from "drizzle-orm";
import type { DB } from "@/db";
import { attempts, practiceRuns, testQuestions } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { isUuid, type StudentContext } from "./access";
import { boundedTimes, loadResponses, paperQuestion, reviewAnswers, visibleTest } from "./tests";
import { cleanResponse } from "./tests-core";

type Run = typeof practiceRuns.$inferSelect;
type Question = typeof testQuestions.$inferSelect;

async function released(db: DB, ctx: StudentContext, testId: string, now: Date, lock = false) {
  const t = await visibleTest(db, ctx, testId);
  if (!t || t.branchId !== ctx.branchId || !t.resultsPublishedAt || t.resultsPublishedAt > now || t.endsAt > now) throw new AuthzError();
  const query = db.select().from(attempts).where(and(eq(attempts.studentId, ctx.studentId),
    eq(attempts.testId, t.id), eq(attempts.branchId, ctx.branchId), isNotNull(attempts.submittedAt)));
  const [official] = await (lock ? query.for("update") : query);
  if (!official) throw new AuthzError();
  return { t, official };
}

const questionsFor = (db: DB, testId: string) => db.select().from(testQuestions)
  .where(eq(testQuestions.testId, testId)).orderBy(asc(testQuestions.ord));

function subset(qs: Question[], run: Run) {
  return run.questionIds ? qs.filter(q => run.questionIds!.includes(q.id)) : qs;
}

async function closeExpired(db: DB, attemptId: string, now: Date) {
  const closed = await db.update(practiceRuns).set({ submittedAt: practiceRuns.deadlineAt })
    .where(and(eq(practiceRuns.attemptId, attemptId), isNull(practiceRuns.submittedAt), lte(practiceRuns.deadlineAt, now))).returning();
  for (const run of closed) await logRun(db, run, "submit", true);
}

function logRun(db: DB, run: Run, action: "start" | "submit", auto = false) {
  return audit(db, { branchId: run.branchId, action: "practice." + action, entity: "practice", entityId: run.id, details: { attemptId: run.attemptId, auto } });
}

export async function startPractice(db: DB, ctx: StudentContext, testId: string, now = new Date()) {
  return db.transaction(async tx => {
    const x = tx as unknown as DB;
    const { t, official } = await released(x, ctx, testId, now, true);
    await closeExpired(x, official.id, now);
    const [active] = await x.select().from(practiceRuns).where(and(eq(practiceRuns.attemptId, official.id), isNull(practiceRuns.submittedAt)));
    if (active) return active.id;
    const [run] = await x.insert(practiceRuns).values({
      attemptId: official.id, branchId: t.branchId, startedAt: now, deadlineAt: new Date(+now + t.durationMin * 60000),
    }).returning();
    await logRun(x, run, "start");
    return run.id;
  });
}

export async function practicePaper(db: DB, ctx: StudentContext, testId: string, now = new Date()) {
  const { t, official } = await released(db, ctx, testId, now);
  await closeExpired(db, official.id, now);
  const [run] = await db.select().from(practiceRuns).where(and(eq(practiceRuns.attemptId, official.id), isNull(practiceRuns.submittedAt)));
  if (!run) return null;
  const questions = subset(await questionsFor(db, t.id), run).map(paperQuestion);
  return {
    test: { id: t.id, title: "Practice · " + t.title }, questions, attemptId: run.id, deadlineAt: run.deadlineAt,
    serverNow: now, saved: run.responses, elapsedMs: run.elapsedMs,
  };
}

/** Only the server-selected questions are writable. A late packet closes the run without applying it. */
export async function writePractice(db: DB, ctx: StudentContext, runId: string, answers: Record<string, unknown>,
  times: Record<string, number>, submit: boolean, now = new Date()) {
  if (!isUuid(runId)) throw new AuthzError();
  const late = await db.transaction(async tx => {
    const x = tx as unknown as DB;
    const [owned] = await x.select({ testId: attempts.testId }).from(practiceRuns)
      .innerJoin(attempts, eq(practiceRuns.attemptId, attempts.id))
      .where(and(eq(practiceRuns.id, runId), eq(attempts.studentId, ctx.studentId), eq(practiceRuns.branchId, ctx.branchId)));
    if (!owned) throw new AuthzError();
    const { t, official } = await released(x, ctx, owned.testId, now);
    const [run] = await x.select().from(practiceRuns).where(and(eq(practiceRuns.id, runId), eq(practiceRuns.attemptId, official.id))).for("update");
    if (!run || run.submittedAt) {
      if (run && submit) return false;
      throw new UserError("Practice is closed.");
    }
    if (now >= run.deadlineAt) {
      await closeExpired(x, official.id, now);
      return true;
    }
    const qs = subset(await questionsFor(x, t.id), run);
    const responses = { ...run.responses };
    for (const [qid, raw] of Object.entries(answers)) {
      const q = qs.find(item => item.id === qid);
      if (!q) throw new UserError("Question not found.");
      responses[qid] = cleanResponse(q.type, (q.options as string[]).length, raw);
    }
    const elapsedMs = boundedTimes(times, qs.map(q => q.id), +now - +run.startedAt);
    await x.update(practiceRuns).set({ responses, elapsedMs, submittedAt: submit ? now : null }).where(eq(practiceRuns.id, run.id));
    if (submit) await logRun(x, run, "submit");
    return false;
  });
  if (late) throw new UserError("Time is up. Only answers saved before the deadline count.");
}

function summary(id: string, qs: Question[], responses: Map<string, unknown>, elapsedMs: Record<string, number>, duration: number) {
  const result = reviewAnswers(qs, responses);
  const answered = result.correct + result.wrong;
  return {
    ...result, id, accuracy: answered ? Math.round(100 * result.correct / answered) : null,
    seconds: Math.round(duration / 1000 / qs.length),
    questions: qs.map((q, i) => ({ id: q.id, ord: q.ord, ms: elapsedMs[q.id], verdict: result.review[i].verdict })),
  };
}

export type AttemptSummary = ReturnType<typeof summary>;

export function compareAttempts(before: AttemptSummary, after: AttemptSummary) {
  const prior = new Map(before.questions.map(q => [q.id, q.verdict]));
  return {
    repaired: after.questions.filter(q => prior.has(q.id) && prior.get(q.id) !== "correct" && q.verdict === "correct").map(q => q.ord),
    returned: after.questions.filter(q => prior.get(q.id) === "correct" && q.verdict !== "correct").map(q => q.ord),
    repeated: after.questions.filter(q => prior.has(q.id) && prior.get(q.id) !== "correct" && q.verdict !== "correct").map(q => q.ord),
  };
}

export async function practiceHistory(db: DB, ctx: StudentContext, testId: string, now = new Date()) {
  const { t, official } = await released(db, ctx, testId, now);
  await closeExpired(db, official.id, now);
  const qs = await questionsFor(db, t.id);
  const runs = await db.select().from(practiceRuns).where(eq(practiceRuns.attemptId, official.id)).orderBy(asc(practiceRuns.startedAt));
  const first = summary(official.id, qs, await loadResponses(db, official.id), official.elapsedMs, +official.submittedAt! - +official.startedAt);
  const history = [first];
  for (const run of runs) {
    if (run.submittedAt) history.push(summary(run.id, subset(qs, run), new Map(Object.entries(run.responses)), run.elapsedMs, +run.submittedAt - +run.startedAt));
  }
  return { history, active: runs.some(r => !r.submittedAt) };
}
