import { and, asc, desc, eq, inArray, isNull, lte, sql, ilike } from "drizzle-orm";
import type { DB } from "@/db";
import { branches, aiQuestionMeta, attemptAnswers, attempts, batches, enrolments, programmes, questions, students, subjects, testQuestions, tests } from "@/db/schema";
import { noNul } from "@/lib/utils";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { batchSelect, workableBatchFilter, isUuid, workableBatch, workableBatches, type StudentContext } from "./access";
import { assertLiveBranch } from "./live-branch";
import { assertBranch, branchCond, type Scope } from "./scope";
import { rowsOf } from "./rows";
import { bumpTestStats } from "./summaries";
import { needsReview, reviewDigest } from "./review-digest";
import {
  MAX_OPTIONS,
  MIN_OPTIONS,
  QUESTION_TYPES,
  cleanResponse,
  parseQuestionCsv,
  rankScores,
  scoreAttempt,
  topicAnalysis,
  type CsvIssue,
  type Difficulty,
  type GradableQuestion,
  type ParsedQuestion,
  type QuestionType,
  type StoredAnswer,
  type Verdict,
} from "./tests-core";

const STAFF = ["super_admin", "branch_admin", "teacher"];
function requireStaff(scope: Scope) {
  if (!STAFF.includes(scope.role)) throw new AuthzError();
}

export const MAX_CSV_BYTES = 200 * 1024;
export const MAX_TEST_QUESTIONS = 100;

// ---------------------------------------------------------------------------------------------
// Question bank
// ---------------------------------------------------------------------------------------------
export async function listBankSubjects(db: DB) {
  return db
    .select({ id: subjects.id, name: subjects.name, programmeName: programmes.name })
    .from(subjects)
    .innerJoin(programmes, eq(programmes.id, subjects.programmeId))
    .where(and(isNull(subjects.deletedAt), isNull(programmes.deletedAt)))
    .orderBy(asc(programmes.name), asc(subjects.name));
}

export type QuestionRow = {
  id: string;
  branchId: string;
  subjectId: string;
  subjectName: string;
  chapter: string;
  type: QuestionType;
  body: string;
  options: string[];
  answer: StoredAnswer;
  explanation: string;
  difficulty: Difficulty;
};

export async function listQuestions(db: DB, scope: Scope, f: { branchId?: string; subjectId?: string; chapter?: string; difficulty?: string; q?: string; limit?: number } = {}): Promise<QuestionRow[]> {
  requireStaff(scope);
  const rows = await db
    .select({ q: questions, subjectName: subjects.name })
    .from(questions)
    .innerJoin(subjects, eq(subjects.id, questions.subjectId))
    .where(
      and(
        isNull(questions.deletedAt),
        branchCond(scope, questions.branchId),
        f.branchId && isUuid(f.branchId) ? eq(questions.branchId, f.branchId) : undefined,
        f.subjectId && isUuid(f.subjectId) ? eq(questions.subjectId, f.subjectId) : undefined,
        f.chapter ? eq(questions.chapter, noNul(f.chapter)) : undefined,
        f.difficulty && ["easy", "medium", "hard"].includes(f.difficulty) ? eq(questions.difficulty, f.difficulty as Difficulty) : undefined,
        f.q && noNul(f.q) ? ilike(questions.body, `%${noNul(f.q).replace(/[%_\\]/g, "\\$&")}%`) : undefined,
      ),
    )
    .orderBy(asc(subjects.name), asc(questions.chapter), desc(questions.createdAt))
    .limit(Math.min(f.limit ?? 300, 1000));
  return rows.map((r) => ({
    id: r.q.id,
    branchId: r.q.branchId,
    subjectId: r.q.subjectId,
    subjectName: r.subjectName,
    chapter: r.q.chapter,
    type: r.q.type,
    body: r.q.body,
    options: r.q.options as string[],
    answer: r.q.answer as StoredAnswer,
    explanation: r.q.explanation,
    difficulty: r.q.difficulty,
  }));
}

export type QuestionInput = { branchId: string; subjectId: string; chapter: string; type: QuestionType; body: string; options: string[]; answer: StoredAnswer; explanation: string; difficulty: Difficulty };

/** Checks one question end to end; throws a message a teacher can act on. */
export function validateQuestion(i: Pick<QuestionInput, "type" | "body" | "options" | "answer">) {
  if (!QUESTION_TYPES.includes(i.type)) throw new UserError("Pick a question type.");
  if (i.body.trim().length < 3) throw new UserError("Write the question.");
  if (i.type === "numeric") {
    const a = i.answer as { value?: unknown; tolerance?: unknown };
    if (typeof a.value !== "number" || !Number.isFinite(a.value)) throw new UserError("Enter the numeric answer.");
    if (typeof a.tolerance !== "number" || a.tolerance < 0) throw new UserError("Tolerance must be zero or more.");
    return;
  }
  if (i.options.length < MIN_OPTIONS || i.options.length > MAX_OPTIONS) throw new UserError(`Give between ${MIN_OPTIONS} and ${MAX_OPTIONS} options.`);
  if (i.options.some((o) => !o.trim())) throw new UserError("Options cannot be blank.");
  const idx = (i.answer as { options?: number[] }).options ?? [];
  if (!idx.length || idx.some((k) => !Number.isInteger(k) || k < 0 || k >= i.options.length)) throw new UserError("Mark the correct option.");
  if (i.type === "mcq_single" && idx.length !== 1) throw new UserError("A single-correct question has exactly one right option.");
}

async function subjectExists(db: DB, subjectId: string) {
  if (!isUuid(subjectId)) return false;
  const [s] = await db.select({ id: subjects.id }).from(subjects).where(and(eq(subjects.id, subjectId), isNull(subjects.deletedAt)));
  return !!s;
}

export async function createQuestion(db: DB, scope: Scope, input: QuestionInput, ip = "") {
  requireStaff(scope);
  await assertLiveBranch(db, scope, input.branchId);
  if (!(await subjectExists(db, input.subjectId))) throw new UserError("Pick a subject.");
  validateQuestion(input);
  const [row] = await db
    .insert(questions)
    .values({ ...input, chapter: input.chapter.trim().slice(0, 120), body: input.body.trim().slice(0, 2000), explanation: input.explanation.trim().slice(0, 2000), options: input.type === "numeric" ? [] : input.options.map((o) => o.trim().slice(0, 500)), createdBy: scope.userId })
    .returning();
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: row.branchId, action: "question.create", entity: "question", entityId: row.id, details: { type: input.type }, ip });
  return row;
}

/** Edits a bank question in place. Tests already built keep their own copy, so past and scheduled tests never change. */
export async function updateQuestion(db: DB, scope: Scope, id: string, input: Omit<QuestionInput, "branchId">, ip = "") {
  requireStaff(scope);
  if (!isUuid(id)) throw new UserError("Question not found.");
  const [q] = await db.select().from(questions).where(and(eq(questions.id, id), isNull(questions.deletedAt)));
  if (!q) throw new UserError("Question not found.");
  assertBranch(scope, q.branchId);
  if (!(await subjectExists(db, input.subjectId))) throw new UserError("Pick a subject.");
  validateQuestion(input);
  await db
    .update(questions)
    .set({
      subjectId: input.subjectId,
      chapter: input.chapter.trim().slice(0, 120),
      type: input.type,
      body: input.body.trim().slice(0, 2000),
      options: input.type === "numeric" ? [] : input.options.map((o) => o.trim().slice(0, 500)),
      answer: input.answer,
      explanation: input.explanation.trim().slice(0, 2000),
      difficulty: input.difficulty,
      updatedAt: new Date(),
    })
    .where(eq(questions.id, id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: q.branchId, action: "question.update", entity: "question", entityId: id, details: { type: input.type }, ip });
}

export async function removeQuestion(db: DB, scope: Scope, id: string, ip = "") {
  requireStaff(scope);
  if (!isUuid(id)) throw new UserError("Question not found.");
  const [q] = await db.select().from(questions).where(and(eq(questions.id, id), isNull(questions.deletedAt)));
  if (!q) throw new UserError("Question not found.");
  assertBranch(scope, q.branchId);
  await db.update(questions).set({ deletedAt: new Date() }).where(eq(questions.id, id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: q.branchId, action: "question.remove", entity: "question", entityId: id, ip });
}

/** All-or-nothing: any bad row means nothing is imported and every problem is reported with its line number. */
export async function importQuestions(db: DB, scope: Scope, input: { branchId: string; subjectId: string; csv: string }, ip = ""): Promise<{ imported: number; issues: CsvIssue[] }> {
  requireStaff(scope);
  await assertLiveBranch(db, scope, input.branchId);
  if (!(await subjectExists(db, input.subjectId))) throw new UserError("Pick a subject.");
  if (Buffer.byteLength(input.csv) > MAX_CSV_BYTES) throw new UserError(`The file is larger than ${MAX_CSV_BYTES / 1024} KB.`);
  const { rows, issues } = parseQuestionCsv(input.csv);
  if (issues.length) return { imported: 0, issues };
  if (rows.length > 500) throw new UserError("Import at most 500 questions at a time.");
  for (const [i, r] of rows.entries()) {
    try {
      validateQuestion(r);
    } catch (e) {
      return { imported: 0, issues: [{ line: i + 2, message: (e as Error).message }] };
    }
  }
  await db.insert(questions).values(rows.map((r: ParsedQuestion) => ({ branchId: input.branchId, subjectId: input.subjectId, createdBy: scope.userId, ...r })));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: input.branchId, action: "question.import", entity: "question", details: { count: rows.length }, ip });
  return { imported: rows.length, issues: [] };
}

// ---------------------------------------------------------------------------------------------
// Test builder (staff)
// ---------------------------------------------------------------------------------------------
export type TestInput = {
  batchId: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  durationMin: number;
  /** Default marks and negative marking in hundredths; each picked question may override them. */
  marks: number;
  negative: number;
  picks: { questionId: string; marks?: number; negative?: number }[];
  /** Fixed ids for seeded demo data only, so links work on every serverless instance. */
  fixedIds?: { test: string; questions: string[] };
};

/** The schedule rules of a test, shared by the builder and the generator (which checks them before any paid work). */
export function assertTestWindow(startsAt: Date, endsAt: Date, durationMin: number) {
  if ([startsAt, endsAt].some((d) => Number.isNaN(d.getTime()))) throw new UserError("Pick the start and end of the test window.");
  if (endsAt.getTime() <= startsAt.getTime()) throw new UserError("The window must end after it starts.");
  if (!Number.isInteger(durationMin) || durationMin < 1 || durationMin > 300) throw new UserError("Duration must be between 1 and 300 minutes.");
  if (durationMin * 60_000 > endsAt.getTime() - startsAt.getTime()) throw new UserError("The window is shorter than the duration. Widen the window.");
}

/** Checks a test definition and loads the bank questions it uses (they must come from the batch's own branch). */
async function prepareTest(db: DB, scope: Scope, input: TestInput) {
  requireStaff(scope);
  const batch = await workableBatch(db, scope, input.batchId);
  if (!batch) throw new AuthzError("You can only build tests for batches you teach.");
  const title = input.title.trim();
  if (title.length < 2) throw new UserError("Enter the test title.");
  assertTestWindow(input.startsAt, input.endsAt, input.durationMin);
  if (!(input.marks > 0)) throw new UserError("Marks per question must be more than zero.");
  if (input.negative < 0) throw new UserError("Negative marking cannot be below zero.");
  const picks = [...new Map(input.picks.filter((p) => isUuid(p.questionId)).map((p) => [p.questionId, p])).values()];
  if (!picks.length) throw new UserError("Pick at least one question.");
  if (picks.length > MAX_TEST_QUESTIONS) throw new UserError(`A test can have at most ${MAX_TEST_QUESTIONS} questions.`);
  // Questions must come from the test's own branch, so a bank question can never leak across branches.
  const found = await db
    .select({ q: questions, subjectName: subjects.name })
    .from(questions)
    .innerJoin(subjects, eq(subjects.id, questions.subjectId))
    .where(and(inArray(questions.id, picks.map((p) => p.questionId)), eq(questions.branchId, batch.branchId), isNull(questions.deletedAt)));
  if (found.length !== picks.length) throw new UserError("Some picked questions are not available in this batch's branch.");
  const meta = await db.select().from(aiQuestionMeta).where(inArray(aiQuestionMeta.questionId, picks.map((p) => p.questionId)));
  return { batch, title, picks, byId: new Map(found.map((f) => [f.q.id, f])), meta: new Map(meta.map((m) => [m.questionId, m])) };
}

type Prepared = Awaited<ReturnType<typeof prepareTest>>;

function questionRows(testId: string, p: Prepared, input: TestInput) {
  return p.picks.map((pick, i) => {
    const f = p.byId.get(pick.questionId)!;
    // R9: the AI review state belongs to this snapshot. It is flagged when the generator ever doubted the question, and is approved only if
    // a person already approved exactly this content (same type, text, options, answer and explanation).
    const m = p.meta.get(f.q.id);
    const aiFlagged = !!m && (m.flagged || ((m.flagReasons as unknown[]) ?? []).length > 0);
    const digest = reviewDigest(f.q);
    const reviewedDigest = aiFlagged && m?.reviewedDigest === digest ? digest : null;
    return { aiFlagged, reviewedDigest, ...(input.fixedIds?.questions[i] ? { id: input.fixedIds.questions[i] } : {}), testId, branchId: p.batch.branchId, ord: i + 1, questionId: f.q.id, subjectName: f.subjectName, chapter: f.q.chapter, type: f.q.type, body: f.q.body, options: f.q.options, answer: f.q.answer, explanation: f.q.explanation, marks: pick.marks ?? input.marks, negative: pick.negative ?? input.negative };
  });
}

export async function createTest(db: DB, scope: Scope, input: TestInput, ip = "") {
  const p = await prepareTest(db, scope, input);
  return db.transaction(async (tx) => {
    const t = tx as unknown as DB;
    const [test] = await t
      .insert(tests)
      .values({ ...(input.fixedIds ? { id: input.fixedIds.test } : {}), branchId: p.batch.branchId, batchId: p.batch.id, title: p.title.slice(0, 160), startsAt: input.startsAt, endsAt: input.endsAt, durationMin: input.durationMin, createdBy: scope.userId })
      .returning();
    await t.insert(testQuestions).values(questionRows(test.id, p, input));
    await audit(t, { userId: scope.userId, userName: scope.userName, branchId: p.batch.branchId, action: "test.create", entity: "test", entityId: test.id, details: { batchId: p.batch.id, questions: p.picks.length }, ip });
    return test;
  });
}

/** Edits a test that is still a draft with no attempts: settings and the question list are replaced together. */
export async function updateTest(db: DB, scope: Scope, testId: string, input: TestInput, ip = "") {
  const { t } = await staffTest(db, scope, testId);
  const p = await prepareTest(db, scope, input);
  return db.transaction(async (tx) => {
    const x = tx as unknown as DB;
    // Lock the test row so a publish or a first attempt cannot slip in while the questions are replaced.
    const [cur] = await tx.select().from(tests).where(eq(tests.id, t.id)).for("update");
    if (!cur || cur.deletedAt) throw new UserError("Test not found.");
    if (cur.status !== "draft") throw new UserError("Only a draft test can be edited. Hide it from students first.");
    if ((await attemptCount(x, t.id)) > 0) throw new UserError("Students have attempted this test, so it cannot be edited.");
    await x.update(tests).set({ branchId: p.batch.branchId, batchId: p.batch.id, title: p.title.slice(0, 160), startsAt: input.startsAt, endsAt: input.endsAt, durationMin: input.durationMin, updatedAt: new Date() }).where(eq(tests.id, t.id));
    await x.delete(testQuestions).where(eq(testQuestions.testId, t.id));
    await x.insert(testQuestions).values(questionRows(t.id, p, input));
    await audit(x, { userId: scope.userId, userName: scope.userName, branchId: p.batch.branchId, action: "test.update", entity: "test", entityId: t.id, details: { batchId: p.batch.id, questions: p.picks.length }, ip });
    return { id: t.id };
  });
}

async function staffTest(db: DB, scope: Scope, testId: string) {
  requireStaff(scope);
  if (!isUuid(testId)) throw new UserError("Test not found.");
  const [t] = await db.select().from(tests).where(and(eq(tests.id, testId), isNull(tests.deletedAt)));
  if (!t) throw new UserError("Test not found.");
  const batch = await workableBatch(db, scope, t.batchId);
  if (!batch) throw new AuthzError("You can only manage tests of batches you teach.");
  return { t, batch };
}

async function attemptCount(db: DB, testId: string) {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(attempts).where(eq(attempts.testId, testId));
  return n;
}

/** Locks the test row (draft edits, review, publish/hide and the first attempt all serialise on it) and returns it. */
export async function lockTest(tx: DB, testId: string, mode: "update" | "share" = "update") {
  const [cur] = await tx.select().from(tests).where(eq(tests.id, testId)).for(mode);
  if (!cur || cur.deletedAt) throw new UserError("Test not found.");
  return cur;
}

/** How many of a test's AI-flagged question snapshots have no approval for their current content. Reads the given handle (pass the transaction holding the test lock). */
export async function unreviewedCount(db: DB, testId: string): Promise<number> {
  const qs = await db.select().from(testQuestions).where(eq(testQuestions.testId, testId));
  return qs.filter((q) => needsReview(q)).length;
}

export async function setTestPublished(db: DB, scope: Scope, testId: string, publish: boolean, ip = "") {
  const { t, batch } = await staffTest(db, scope, testId);
  await db.transaction(async (tx) => {
    const x = tx as unknown as DB;
    // One lock protocol: while this runs, no first attempt starts and no draft edit or review lands, so what is checked is what is published.
    const cur = await lockTest(x, t.id);
    if (!publish && (await attemptCount(x, t.id)) > 0) throw new UserError("Students have already started this test, so it cannot be hidden.");
    if (publish) {
      if (cur.endsAt.getTime() <= Date.now()) throw new UserError("The test window is already over.");
      // AI-generated questions whose independent check disagreed stay unpublished until a person has approved each one's current content.
      const n = await unreviewedCount(x, t.id);
      if (n > 0) throw new UserError(`${n} AI-flagged question(s) in this test have not been reviewed. Open each flagged question, fix it or mark it reviewed, then publish.`);
    }
    await x.update(tests).set({ status: publish ? "published" : "draft", updatedAt: new Date() }).where(eq(tests.id, t.id));
  });
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: publish ? "test.publish" : "test.unpublish", entity: "test", entityId: t.id, ip });
}

export async function removeTest(db: DB, scope: Scope, testId: string, ip = "") {
  const { t, batch } = await staffTest(db, scope, testId);
  if ((await attemptCount(db, t.id)) > 0) throw new UserError("Students have attempted this test, so it cannot be deleted.");
  await db.update(tests).set({ deletedAt: new Date() }).where(eq(tests.id, t.id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: "test.remove", entity: "test", entityId: t.id, ip });
}

export type TestPhase = "draft" | "upcoming" | "open" | "closed";
export const phaseOf = (t: { status: string; startsAt: Date; endsAt: Date }, now = new Date()): TestPhase =>
  t.status !== "published" ? "draft" : now < t.startsAt ? "upcoming" : now < t.endsAt ? "open" : "closed";

export type TestListRow = { id: string; title: string; batchId: string; batchName: string; branchName: string; startsAt: Date; endsAt: Date; durationMin: number; phase: TestPhase; resultsPublished: boolean; questions: number; submitted: number; inProgress: number };

export async function listTests(db: DB, scope: Scope, now = new Date(), page?: number): Promise<TestListRow[]> {
  requireStaff(scope);
  const list = await workableBatches(db, scope);
  if (!list.length) return [];
  const bmap = new Map(list.map((b) => [b.id, b]));
  const counts = db.select({testId:attempts.testId,
    submitted:sql<number>`count(*) filter(where ${attempts.submittedAt} is not null)::int`.as("submitted"),
    running:sql<number>`count(*) filter(where ${attempts.submittedAt} is null)::int`.as("running"),
  }).from(attempts).where(inArray(attempts.batchId,[...bmap.keys()])).groupBy(attempts.testId).as("counts");
  const query = db
    .select({
      t: tests,
      questions: sql<number>`(select count(*)::int from ${testQuestions} q where q.test_id = tests.id)`,
      submitted: sql<number>`coalesce(${counts.submitted},0)`,
      inProgress: sql<number>`coalesce(${counts.running},0)`,
    })
    .from(tests).leftJoin(counts,eq(counts.testId,tests.id))
    .where(and(isNull(tests.deletedAt), inArray(tests.batchId, [...bmap.keys()])))
    .orderBy(desc(tests.startsAt), desc(tests.id));
  const rows = await (page ? query.limit(26).offset((page - 1) * 25) : query);
  return rows.map((r) => ({
    id: r.t.id,
    title: r.t.title,
    batchId: r.t.batchId,
    batchName: bmap.get(r.t.batchId)!.name,
    branchName: bmap.get(r.t.batchId)!.branchName,
    startsAt: r.t.startsAt,
    endsAt: r.t.endsAt,
    durationMin: r.t.durationMin,
    phase: phaseOf(r.t, now),
    resultsPublished: !!r.t.resultsPublishedAt,
    questions: r.questions,
    submitted: r.submitted,
    inProgress: r.inProgress,
  }));
}

export async function getTestForStaff(db: DB, scope: Scope, testId: string, now = new Date()) {
  const { t, batch } = await staffTest(db, scope, testId);
  const qs = await db.select().from(testQuestions).where(eq(testQuestions.testId, t.id)).orderBy(asc(testQuestions.ord));
  const attemptsN = await attemptCount(db, t.id);
  return { test: t, batch, phase: phaseOf(t, now), questions: qs, attempts: attemptsN };
}

// ---------------------------------------------------------------------------------------------
// Scoring an attempt (shared by submit, auto-submit and the results pages)
// ---------------------------------------------------------------------------------------------
type TQ = typeof testQuestions.$inferSelect;
const gradable = (q: TQ): GradableQuestion => ({ id: q.id, type: q.type, options: q.options, answer: q.answer, marks: q.marks, negative: q.negative });

export async function loadResponses(db: DB, attemptId: string) {
  const rows = await db.select().from(attemptAnswers).where(eq(attemptAnswers.attemptId, attemptId));
  return new Map(rows.map((r) => [r.testQuestionId, r.response as unknown]));
}

type AttemptRow = typeof attempts.$inferSelect;

/** Locks one attempt row. Autosave, final submit and auto-submit all serialise on this lock, so a score is always computed from the answers it is stored with. */
async function lockAttempt(x: DB, attemptId: string): Promise<AttemptRow | undefined> {
  const [a] = await x.select().from(attempts).where(eq(attempts.id, attemptId)).for("update");
  return a;
}

/**
 * Scores the saved answers and closes the attempt. The caller holds the attempt row lock inside a transaction, so no answer can change
 * between reading the responses and storing the score, and the test's summary row is counted in the same transaction.
 */
async function finalizeLocked(x: DB, a: AttemptRow, opts: { auto: boolean; at: Date }): Promise<{ row: AttemptRow; closed: boolean }> {
  if (a.submittedAt) return { row: a, closed: false };
  const qs = await x.select().from(testQuestions).where(eq(testQuestions.testId, a.testId));
  const res = scoreAttempt(qs.map(gradable), await loadResponses(x, a.id));
  const [row] = await x
    .update(attempts)
    .set({ submittedAt: opts.at, autoSubmitted: opts.auto, scoreHundredths: res.score, correct: res.correct, wrong: res.wrong, skipped: res.skipped })
    .where(and(eq(attempts.id, a.id), isNull(attempts.submittedAt)))
    .returning();
  if (!row) return { row: a, closed: false };
  await bumpTestStats(x, { testId: a.testId, branchId: a.branchId, batchId: a.batchId, score: res.score, maxMarks: maxMarks(qs) });
  return { row, closed: true };
}

async function auditSubmit(db: DB, a: AttemptRow, auto: boolean) {
  await audit(db, { userId: null, branchId: a.branchId, action: "attempt.submit", entity: "attempt", entityId: a.id, details: { auto, testId: a.testId } });
}

async function finalize(db: DB, attemptId: string, opts: { auto: boolean; at: Date }) {
  const out = await db.transaction(async (tx) => {
    const x = tx as unknown as DB;
    const a = await lockAttempt(x, attemptId);
    if (!a) throw new UserError("Attempt not found.");
    return finalizeLocked(x, a, opts);
  });
  if (out.closed) await auditSubmit(db, out.row, opts.auto);
  return out.row;
}

/** Closes every attempt of a test whose time has run out, using the answers saved so far. */
export async function finalizeExpired(db: DB, testId: string, now = new Date()) {
  const open = await db.select({ id: attempts.id, deadlineAt: attempts.deadlineAt }).from(attempts).where(and(eq(attempts.testId, testId), isNull(attempts.submittedAt), lte(attempts.deadlineAt, now)));
  for (const o of open) await finalize(db, o.id, { auto: true, at: o.deadlineAt });
  return open.length;
}

// ---------------------------------------------------------------------------------------------
// Results (staff view, student view, parent view all derive from the same rows)
// ---------------------------------------------------------------------------------------------
async function resultRows(db: DB, testId: string, studentId?: string) {
  // Return one answer object per submitted attempt. A family review needs only its own answers.
  const [qs, done] = await Promise.all([
    db.select().from(testQuestions).where(eq(testQuestions.testId, testId)).orderBy(asc(testQuestions.ord)),
    db.select({
      a: { id: attempts.id, studentId: attempts.studentId, scoreHundredths: attempts.scoreHundredths,
        correct: attempts.correct, wrong: attempts.wrong, skipped: attempts.skipped, autoSubmitted: attempts.autoSubmitted },
      name: students.name,
      answers: sql<Record<string, unknown> | null>`(select json_object_agg(x.test_question_id, x.response)
        from ${attemptAnswers} x where x.attempt_id=${attempts.id} and x.branch_id=${attempts.branchId}
        ${studentId ? sql`and ${attempts.studentId}=${studentId}::uuid` : sql``})`,
    }).from(attempts).innerJoin(students, eq(students.id, attempts.studentId))
      .where(and(eq(attempts.testId, testId), sql`${attempts.submittedAt} is not null`)),
  ]);
  const byAttempt = new Map(done.map(d => [d.a.id, new Map(Object.entries(d.answers ?? {}))]));
  const ranked = rankScores(done.map((d) => ({ studentId: d.a.studentId, name: d.name, attemptId: d.a.id, score: d.a.scoreHundredths ?? 0, correct: d.a.correct ?? 0, wrong: d.a.wrong ?? 0, skipped: d.a.skipped ?? 0, auto: d.a.autoSubmitted })));
  return { qs, ranked, byAttempt };
}

const maxMarks = (qs: TQ[]) => qs.reduce((s, q) => s + q.marks, 0);

/** Staff: scores, ranks, per-topic and per-question analysis for a test, whether or not results are published. */
export async function testResults(db: DB, scope: Scope, testId: string, now = new Date()) {
  requireStaff(scope);
  if (!isUuid(testId)) throw new UserError("Test not found.");
  const [paper] = await db.select({
    t: tests, batch: batchSelect,
    enrolled: sql<number>`(select count(*)::int from ${enrolments} e where e.batch_id=${batches.id} and e.status='active')`,
    expired: sql<boolean>`exists (select from ${attempts} a where a.test_id=${tests.id}
      and a.submitted_at is null and a.deadline_at<=${now.toISOString()})`,
  }).from(tests).innerJoin(batches, eq(tests.batchId, batches.id))
    .innerJoin(branches, eq(branches.id, batches.branchId)).innerJoin(programmes, eq(programmes.id, batches.programmeId))
    .where(and(eq(tests.id, testId), isNull(tests.deletedAt), eq(tests.branchId, batches.branchId), workableBatchFilter(scope)));
  if (!paper) throw new AuthzError("You can only manage tests of batches you teach.");
  const { t, batch, enrolled } = paper;
  if (paper.expired) await finalizeExpired(db, t.id, now);
  const { qs, ranked, byAttempt } = await resultRows(db, t.id);
  const grading = qs.map(gradable);
  const topicRows: Parameters<typeof topicAnalysis>[0] = [];
  const perQ = qs.map((q) => ({ q, correct: 0, wrong: 0, skipped: 0 }));
  for (const r of ranked) {
    const resp = byAttempt.get(r.attemptId) ?? new Map();
    const scored = scoreAttempt(grading, resp);
    scored.per.forEach((p, i) => {
      topicRows.push({ subject: qs[i].subjectName, chapter: qs[i].chapter || "General", verdict: p.verdict, delta: p.delta, marks: qs[i].marks });
      perQ[i][p.verdict]++;
    });
  }
  return {
    test: t,
    batch,
    max: maxMarks(qs),
    rows: ranked,
    enrolled,
    notAttempted: Math.max(0, enrolled - ranked.length),
    average: ranked.length ? Math.round(ranked.reduce((s, r) => s + r.score, 0) / ranked.length) : 0,
    topics: topicAnalysis(topicRows),
    questions: perQ.map((p) => ({ id: p.q.id, ord: p.q.ord, body: p.q.body, chapter: p.q.chapter, correct: p.correct, wrong: p.wrong, skipped: p.skipped })),
  };
}

export async function publishResults(db: DB, scope: Scope, testId: string, publish: boolean, now = new Date(), ip = "") {
  const { t, batch } = await staffTest(db, scope, testId);
  if (publish) {
    if (t.status !== "published") throw new UserError("Publish the test before its results.");
    if (now.getTime() < t.endsAt.getTime()) throw new UserError("Results can be published only after the test window closes, so nobody sees answers while others are still writing.");
    await finalizeExpired(db, t.id, now);
  }
  await db.update(tests).set({ resultsPublishedAt: publish ? now : null, updatedAt: new Date() }).where(eq(tests.id, t.id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: publish ? "test.results_publish" : "test.results_hide", entity: "test", entityId: t.id, ip });
}

// ---------------------------------------------------------------------------------------------
// Student side. Every function takes the StudentContext resolved by viewerContext, so a student only ever reaches
// tests of batches they are actively enrolled in, and a parent only their linked child's.
// ---------------------------------------------------------------------------------------------
export type StudentTestState = "upcoming" | "open" | "in_progress" | "submitted" | "missed" | "results";
export type StudentTestRow = { id: string; title: string; batchId: string; batchName: string; startsAt: Date; endsAt: Date; durationMin: number; questions: number; state: StudentTestState; attemptId: string | null };

export async function visibleTest(db: DB, ctx: Pick<StudentContext, "batchIds" | "testBatchIds">, testId: string) {
  const ids = [...ctx.batchIds, ...(ctx.testBatchIds ?? [])];
  if (!isUuid(testId) || !ids.length) return null;
  const [t] = await db.select().from(tests).where(and(eq(tests.id, testId), eq(tests.status, "published"), isNull(tests.deletedAt), inArray(tests.batchId, ids)));
  return t ?? null;
}

export async function studentTests(db: DB, ctx: StudentContext, now = new Date()): Promise<StudentTestRow[]> {
  const ids = [...ctx.batchIds, ...(ctx.testBatchIds ?? [])];
  if (!ids.length) return [];
  const rows = await db
    .select({
      t: tests,
      batchName: batches.name,
      questions: sql<number>`(select count(*)::int from ${testQuestions} q where q.test_id = tests.id)`,
      attemptId: attempts.id,
      submittedAt: attempts.submittedAt,
      deadlineAt: attempts.deadlineAt,
    })
    .from(tests)
    .innerJoin(batches, eq(batches.id, tests.batchId))
    .leftJoin(attempts, and(eq(attempts.testId, tests.id), eq(attempts.studentId, ctx.studentId)))
    .where(and(eq(tests.status, "published"), isNull(tests.deletedAt), inArray(tests.batchId, ids)))
    .orderBy(desc(tests.startsAt));
  // Keep the latest released rehearsal on the list. Older results remain accessible by ID.
  const released = new Set<string>();
  return rows.filter(({ t }) => {
    if (!t.rehearsalOf || !t.resultsPublishedAt) return true;
    if (released.has(t.rehearsalOf)) return false;
    released.add(t.rehearsalOf);
    return true;
  }).map((r): StudentTestRow => {
    const over = r.deadlineAt && r.deadlineAt <= now;
    let state: StudentTestState;
    if (r.attemptId && (r.submittedAt || over)) state = r.t.resultsPublishedAt && r.t.resultsPublishedAt <= now && r.t.endsAt <= now ? "results" : "submitted";
    else if (r.attemptId) state = "in_progress";
    else if (now < r.t.startsAt) state = "upcoming";
    else if (now < r.t.endsAt) state = "open";
    else state = "missed";
    return { id: r.t.id, title: r.t.title, batchId: r.t.batchId, batchName: r.batchName, startsAt: r.t.startsAt, endsAt: r.t.endsAt, durationMin: r.t.durationMin, questions: r.questions, state, attemptId: r.attemptId };
  });
}

/** Starts the one attempt a student gets. Calling it again returns the same attempt; it never makes a second one. */
export async function startAttempt(db: DB, ctx: StudentContext, testId: string, now = new Date()) {
  const t = await visibleTest(db, ctx, testId);
  if (!t) throw new AuthzError("This test is not available to you.");
  const [existing] = await db.select().from(attempts).where(and(eq(attempts.testId, t.id), eq(attempts.studentId, ctx.studentId)));
  if (existing) return existing;
  if (now < t.startsAt) throw new UserError("This test has not started yet.");
  if (now >= t.endsAt) throw new UserError("The window for this test is over.");
  const deadline = new Date(Math.min(now.getTime() + t.durationMin * 60_000, t.endsAt.getTime()));
  // The first attempt shares the test-row lock protocol: publish/hide, draft edits and review take it exclusively, so an attempt can only start
  // on a test that is still published at that moment, and a test that has an attempt can no longer be hidden or edited.
  const row = await db.transaction(async (tx) => {
    const x = tx as unknown as DB;
    const cur = await lockTest(x, t.id, "share").catch(() => null);
    if (!cur || cur.status !== "published") throw new AuthzError("This test is not available to you.");
    const [r] = await x.insert(attempts).values({ testId: t.id, studentId: ctx.studentId, batchId: t.batchId, branchId: t.branchId, startedAt: now, deadlineAt: deadline }).onConflictDoNothing().returning();
    return r;
  });
  if (row) {
    await audit(db, { branchId: t.branchId, action: "attempt.start", entity: "attempt", entityId: row.id, details: { testId: t.id } });
    return row;
  }
  const [again] = await db.select().from(attempts).where(and(eq(attempts.testId, t.id), eq(attempts.studentId, ctx.studentId)));
  return again;
}

async function ownAttempt(db: DB, ctx: StudentContext, attemptId: string) {
  if (!isUuid(attemptId)) throw new AuthzError();
  const [a] = await db.select().from(attempts).where(and(eq(attempts.id, attemptId), eq(attempts.studentId, ctx.studentId)));
  if (!a || a.branchId !== ctx.branchId || !(await visibleTest(db, ctx, a.testId))) throw new AuthzError();
  return a;
}

/** Marks for a right and a wrong answer (of the first question), shown on the instructions screen. No question text. */
export async function markingOf(db: DB, ctx: StudentContext, testId: string) {
  const t = await visibleTest(db, ctx, testId);
  if (!t) return null;
  const [q] = await db.select({ marks: testQuestions.marks, negative: testQuestions.negative }).from(testQuestions).where(eq(testQuestions.testId, t.id)).orderBy(asc(testQuestions.ord)).limit(1);
  return q ?? null;
}

export function paperQuestion(q: TQ) {
  return { id: q.id, ord: q.ord, section: q.subjectName, type: q.type, body: q.body, options: q.options as string[], marks: q.marks, negative: q.negative };
}
export type PaperQuestion = ReturnType<typeof paperQuestion>;

// Dwell time is only a study aid. Never use it to determine the deadline or score.
export function boundedTimes(times: Record<string, number>, ids: string[], budget: number) {
  const out: Record<string, number> = {};
  for (const id of ids) {
    if (!Number.isSafeInteger(times[id]) || times[id] < 0) continue;
    out[id] = Math.min(times[id], Math.max(0, budget));
    budget -= out[id];
  }
  return out;
}

async function recordTimes(db: DB, a: AttemptRow, times: Record<string, number> | undefined, now: Date) {
  if (!times) return;
  const qs = await db.select({ id: testQuestions.id }).from(testQuestions).where(eq(testQuestions.testId, a.testId));
  const elapsedMs = boundedTimes(times, qs.map(q => q.id), +now - +a.startedAt);
  await db.update(attempts).set({ elapsedMs }).where(eq(attempts.id, a.id));
}

/**
 * What the student sees while writing: the questions without answers or explanations, their saved responses and the
 * server's deadline. Null once the attempt is over (an expired one is closed here), so a finished test is never reopened.
 */
export async function attemptPaper(db: DB, ctx: StudentContext, testId: string, now = new Date()) {
  const t = await visibleTest(db, ctx, testId);
  if (!t) return null;
  const [a] = await db.select().from(attempts).where(and(eq(attempts.testId, t.id), eq(attempts.studentId, ctx.studentId)));
  if (!a) return null;
  if (!a.submittedAt && a.deadlineAt <= now) await finalize(db, a.id, { auto: true, at: a.deadlineAt });
  const [fresh] = await db.select().from(attempts).where(eq(attempts.id, a.id));
  if (fresh.submittedAt) return null;
  const qs = await db.select().from(testQuestions).where(eq(testQuestions.testId, t.id)).orderBy(asc(testQuestions.ord));
  const saved = await loadResponses(db, a.id);
  return {
    test: { id: t.id, title: t.title, durationMin: t.durationMin },
    attemptId: a.id,
    deadlineAt: a.deadlineAt,
    serverNow: now,
    questions: qs.map(paperQuestion),
    elapsedMs: a.elapsedMs,
    saved: Object.fromEntries(saved) as Record<string, unknown>,
  };
}

/** Writes one answer. The caller holds the attempt row lock; a closed or late attempt changes nothing. */
async function writeAnswerLocked(x: DB, a: AttemptRow, testQuestionId: string, raw: unknown, now: Date) {
  if (a.submittedAt || now >= a.deadlineAt) throw new UserError("This attempt is closed. Your earlier saved answers were kept.");
  const [q] = isUuid(testQuestionId) ? await x.select().from(testQuestions).where(and(eq(testQuestions.id, testQuestionId), eq(testQuestions.testId, a.testId))) : [];
  if (!q) throw new UserError("Question not found.");
  const clean = cleanResponse(q.type, (q.options as unknown[]).length, raw);
  if (!clean) {
    await x.delete(attemptAnswers).where(and(eq(attemptAnswers.attemptId, a.id), eq(attemptAnswers.testQuestionId, q.id)));
    return;
  }
  await x
    .insert(attemptAnswers)
    .values({ attemptId: a.id, testQuestionId: q.id, branchId: a.branchId, response: clean })
    .onConflictDoUpdate({ target: [attemptAnswers.attemptId, attemptAnswers.testQuestionId], set: { response: clean, updatedAt: now } });
}

/** Autosave of one answer, under the attempt lock. Refused once the attempt is submitted or its deadline has passed. */
export async function saveAnswer(db: DB, ctx: StudentContext, attemptId: string, testQuestionId: string, raw: unknown, now = new Date()) {
  return saveProgress(db, ctx, attemptId, { [testQuestionId]: raw }, now);
}

/** Apply a reconnect batch atomically. A stale device cannot overwrite unrelated answers. */
export async function saveProgress(db: DB, ctx: StudentContext, attemptId: string, answers: Record<string, unknown>, now = new Date(), times?: Record<string, number>) {
  await ownAttempt(db, ctx, attemptId);
  await db.transaction(async (tx) => {
    const x = tx as unknown as DB;
    const a = await lockAttempt(x, attemptId);
    if (!a || a.studentId !== ctx.studentId) throw new AuthzError();
    if (a.submittedAt || now >= a.deadlineAt) throw new UserError("This attempt is closed.");
    for (const [qid, raw] of Object.entries(answers)) await writeAnswerLocked(x, a, qid, raw, now);
    await recordTimes(x, a, times, now);
  });
}

/**
 * Final submit, in ONE transaction under the attempt lock: eligibility and deadline are checked, the answers sent with it are written
 * (all or none) and the score is computed from exactly those rows and stored. After the deadline the request is rejected and nothing it
 * carries is used; the attempt is closed from the answers autosaved before the deadline. Submitting twice returns the same stored result.
 */
export async function submitAttempt(db: DB, ctx: StudentContext, attemptId: string, answers: Record<string, unknown> | undefined, now = new Date(), times?: Record<string, number>) {
  await ownAttempt(db, ctx, attemptId);
  const out = await db.transaction(async (tx) => {
    const x = tx as unknown as DB;
    const a = await lockAttempt(x, attemptId);
    if (!a || a.studentId !== ctx.studentId) throw new AuthzError();
    if (a.submittedAt) return { kind: "already" as const, attempt: a, closed: false };
    if (now >= a.deadlineAt) {
      const f = await finalizeLocked(x, a, { auto: true, at: a.deadlineAt });
      return { kind: "late" as const, attempt: f.row, closed: f.closed };
    }
    if (answers) for (const [qid, raw] of Object.entries(answers)) await writeAnswerLocked(x, a, qid, raw, now);
    await recordTimes(x, a, times, now);
    const f = await finalizeLocked(x, a, { auto: false, at: now });
    return { kind: "done" as const, attempt: f.row, closed: f.closed };
  });
  if (out.closed) await auditSubmit(db, out.attempt, out.kind === "late");
  if (out.kind === "late") throw new UserError("Time was over, so this submission was not accepted. The answers saved before time ran out have been submitted.");
  return { attempt: out.attempt, already: out.kind === "already" };
}

export type QuestionReview = { ord: number; body: string; options: string[]; type: QuestionType; chapter: string; verdict: Verdict; delta: number; marks: number; yourAnswer: string; correctAnswer: string; explanation: string };

const optLetter = (i: number) => String.fromCharCode(65 + i);
function describe(type: QuestionType, options: string[], v: unknown) {
  if (!v) return "";
  if (type === "numeric") return "value" in (v as object) ? String((v as { value: unknown }).value) : String((v as { value: number }).value);
  return ((v as { options: number[] }).options ?? []).map((i) => `${optLetter(i)}. ${options[i] ?? ""}`).join(", ");
}

export function reviewAnswers(qs: TQ[], resp: Map<string, unknown>) {
  const scored = scoreAttempt(qs.map(gradable), resp);
  const review: QuestionReview[] = qs.map((q, i) => {
    const cl = cleanResponse(q.type, (q.options as unknown[]).length, resp.get(q.id));
    return { ord: q.ord, body: q.body, options: q.options as string[], type: q.type, chapter: q.chapter, verdict: scored.per[i].verdict, delta: scored.per[i].delta, marks: q.marks, yourAnswer: describe(q.type, q.options as string[], cl), correctAnswer: describe(q.type, q.options as string[], q.type === "numeric" ? { value: (q.answer as { value: number }).value } : q.answer), explanation: q.explanation };
  });
  return {
    score: scored.score, correct: scored.correct, wrong: scored.wrong, skipped: scored.skipped, max: maxMarks(qs), review,
    topics: topicAnalysis(review.map((r, i) => ({ subject: qs[i].subjectName, chapter: r.chapter || "General", verdict: r.verdict, delta: r.delta, marks: r.marks }))),
  };
}

/** The student's own result. Null until the teacher publishes results, so answers and ranks never leak early. */
export async function studentResult(db: DB, ctx: StudentContext, testId: string, now = new Date()) {
  const t = await visibleTest(db, ctx, testId);
  if (!t || !t.resultsPublishedAt || t.resultsPublishedAt > now || t.endsAt > now) return null;
  await finalizeExpired(db, t.id, now);
  const { qs, ranked, byAttempt } = await resultRows(db, t.id, ctx.studentId);
  const mine = ranked.find((r) => r.studentId === ctx.studentId);
  if (!mine) return null;
  const [b] = await db.select({ name: batches.name }).from(batches).where(eq(batches.id, t.batchId));
  return {
    ...reviewAnswers(qs, byAttempt.get(mine.attemptId) ?? new Map()),
    test: { id: t.id, title: t.title, batchName: b?.name ?? "", endsAt: t.endsAt },
    score: mine.score,
    rank: mine.rank,
    participants: ranked.length,
    average: Math.round(ranked.reduce((s, r) => s + r.score, 0) / ranked.length),
  };
}

/** Published results of a student, newest first (also what a parent sees for their child). */
export async function resultsList(db: DB, ctx: StudentContext, now = new Date()) {
  const list = (await studentTests(db, ctx, now)).filter((t) => t.state === "results");
  return releasedScores(db, ctx, list, now);
}

/** Read ranks across all visible papers together. Preserve the caller's display order. */
export async function releasedScores(db: DB, ctx: StudentContext, done: StudentTestRow[], now: Date) {
  const uuids = (ids: string[]) => sql.join(ids.map(id => sql`${id}::uuid`), sql`, `);
  const batches = [...ctx.batchIds,...(ctx.testBatchIds ?? [])];
  if (!done.length || !batches.length) return [];
  // The list shows the released score and rank. Leave answer review to the result page.
  const rows = rowsOf<{id:string; score:number; max:number; rank:number; participants:number; expired:boolean}>(
    await db.execute(sql`
      with visible as (
        select id from tests where id in (${uuids(done.map(t=>t.id))}) and batch_id in (${uuids(batches)})
          and deleted_at is null and status='published' and results_published_at<=${now.toISOString()} and ends_at<=${now.toISOString()}
      ), ranked as (
        select test_id, student_id, coalesce(score_hundredths,0) score,
          rank() over (partition by test_id order by coalesce(score_hundredths,0) desc)::int rank,
          count(*) over (partition by test_id)::int participants
        from attempts where test_id in (select id from visible) and submitted_at is not null
      )
      select v.id,r.score,r.rank,r.participants,
        (select coalesce(sum(marks),0)::int from test_questions where test_id=v.id) max,
        exists(select from attempts where test_id=v.id and submitted_at is null and deadline_at<=${now.toISOString()}) expired
      from visible v left join ranked r on r.test_id=v.id and r.student_id=${ctx.studentId}::uuid`));
  const byId = new Map(rows.map(r => [r.id, r]));
  const out = await Promise.all(done.map(async t => {
    const row = byId.get(t.id);
    // Preserve the result page's automatic submission of expired attempts.
    return {t,r:row?.expired ? await studentResult(db,ctx,t.id,now) : row?.rank ? row : null};
  }));
  return out.flatMap(({ t, r }) => (r ? [{ testId: t.id, title: t.title, batchName: t.batchName, endsAt: t.endsAt, score: r.score, max: r.max, rank: r.rank, participants: r.participants }] : []));
}
