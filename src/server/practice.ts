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

export async function startPractice(db: DB, ctx: StudentContext, testId: string, now = new Date(), mistakes = false) {
  return db.transaction(async tx => {
    const x = tx as unknown as DB;
    const { t, official } = await released(x, ctx, testId, now, true);
    await closeExpired(x, official.id, now);
    const [active] = await x.select().from(practiceRuns).where(and(eq(practiceRuns.attemptId, official.id), isNull(practiceRuns.submittedAt)));
    if (active) return active.id;
    const questionIds = mistakes ? (await readHistory(x, official, now)).schedule.due : null;
    if (questionIds && !questionIds.length) throw new UserError("No mistakes are due for review yet.");
    const [run] = await x.insert(practiceRuns).values({
      attemptId: official.id, branchId: t.branchId, questionIds, startedAt: now, deadlineAt: new Date(+now + t.durationMin * 60000),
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
    test: { id: t.id, title: (run.questionIds ? "Mistakes · " : "Practice · ") + t.title }, questions, attemptId: run.id, deadlineAt: run.deadlineAt,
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

function summary(a: Pick<Run, "id" | "elapsedMs" | "startedAt" | "submittedAt">, qs: Question[], responses: Map<string, unknown>, targeted: boolean) {
  const result = reviewAnswers(qs, responses);
  const answered = result.correct + result.wrong;
  const penalties = result.review.filter(q => q.delta < 0);
  return {
    ...result, id: a.id, targeted, submittedAt: a.submittedAt!, accuracy: answered ? Math.round(100 * result.correct / answered) : null,
    seconds: Math.round((+a.submittedAt! - +a.startedAt) / 1000 / qs.length),
    lost: penalties.reduce((sum, q) => sum - q.delta, 0),
    shouldSkip: penalties.map(q => q.ord),
    weak: result.topics.filter(t => t.wrong || t.skipped),
    questions: qs.map((q, i) => ({ id: q.id, ord: q.ord, ms: a.elapsedMs[q.id], verdict: result.review[i].verdict })),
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

/** Derive the queue from finished runs, so reloads and duplicate submits cannot advance it. */
export function mistakeSchedule(history: Pick<AttemptSummary, "questions" | "submittedAt" | "targeted">[], now: Date) {
  const pending = new Map<string, { next: number; streak: number; round: number }>();
  for (const run of history) {
    for (const q of run.questions) {
      const prior = pending.get(q.id);
      const correct = q.verdict === "correct";
      if (correct && !prior) continue;
      if (correct && prior?.streak) {
        pending.delete(q.id);
        continue;
      }
      // A new miss on a full paper is available immediately. A timed review starts the intervals.
      const round = run.targeted ? (prior?.round ?? 0) + 1 : correct ? (prior?.round || 1) : 0;
      const days = [0, 1, 3, 7][Math.min(round, 3)];
      pending.set(q.id, { next: +run.submittedAt + days * 86400000, streak: correct ? 1 : 0, round });
    }
  }
  const due: string[] = [];
  let next: Date | null = null;
  for (const [id, item] of pending) {
    if (item.next <= +now) due.push(id);
    else if (!next || +next > item.next) next = new Date(item.next);
  }
  return { due, next, remaining: pending.size, once: [...pending.values()].filter(item => item.streak).length };
}

async function readHistory(db: DB, official: typeof attempts.$inferSelect, now: Date) {
  const qs = await questionsFor(db, official.testId);
  const runs = await db.select().from(practiceRuns).where(eq(practiceRuns.attemptId, official.id)).orderBy(asc(practiceRuns.startedAt));
  const first = summary(official, qs, await loadResponses(db, official.id), false);
  const history = [first];
  for (const run of runs) {
    if (run.submittedAt) history.push(summary(run, subset(qs, run), new Map(Object.entries(run.responses)), !!run.questionIds));
  }
  return { history, active: runs.some(r => !r.submittedAt), schedule: mistakeSchedule(history, now) };
}

export async function practiceHistory(db: DB, ctx: StudentContext, testId: string, now = new Date()) {
  const { t, official } = await released(db, ctx, testId, now);
  await closeExpired(db, official.id, now);
  const data = await readHistory(db, official, now);
  const rows = await db.select({ times: attempts.elapsedMs }).from(attempts)
    .where(and(eq(attempts.testId, t.id), eq(attempts.branchId, ctx.branchId), isNotNull(attempts.submittedAt)));
  const averages: Record<string, number> = {};
  for (const q of data.history[0].questions) {
    const measured = rows.flatMap(r => r.times[q.id] === undefined ? [] : [r.times[q.id]]);
    if (measured.length) averages[q.id] = Math.round(measured.reduce((a, b) => a + b, 0) / measured.length);
  }
  return { ...data, averages };
}

/** No question text, grading or peer data before release. */
export async function submittedPace(db: DB, ctx: StudentContext, testId: string, now = new Date()) {
  const t = await visibleTest(db, ctx, testId);
  if (!t || t.branchId !== ctx.branchId) return [];
  const [a] = await db.select().from(attempts).where(and(eq(attempts.testId, t.id), eq(attempts.studentId, ctx.studentId)));
  if (!a || (!a.submittedAt && now < a.deadlineAt)) return [];
  const qs = await db.select({ id: testQuestions.id, ord: testQuestions.ord }).from(testQuestions)
    .where(eq(testQuestions.testId, t.id)).orderBy(asc(testQuestions.ord));
  return qs.map(q => ({ ord: q.ord, ms: a.elapsedMs[q.id] }));
}
