import { and, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { aiGenerationRuns, aiQuestionMeta, attempts, questions, testQuestions } from "@/db/schema";
import { audit } from "@/lib/audit";
import { UserError } from "@/lib/errors";
import { isUuid } from "../../access";
import type { Scope } from "../../scope";
import { reviewDigest, needsReview } from "../../review-digest";
import { getTestForStaff, lockTest, validateQuestion } from "../../tests";
import type { QuestionType, StoredAnswer } from "../../tests-core";

export type ReviewQuestion = {
  id: string;
  ord: number;
  type: QuestionType;
  body: string;
  options: string[];
  answer: StoredAnswer;
  explanation: string;
  chapter: string;
  marks: number;
  negative: number;
  aiGenerated: boolean;
  flagged: boolean;
  flagReasons: string[];
  difficultyNote: string;
  sources: { label: string; title: string; year: number | null; page: number | null; url: string }[];
};

/** A generated (or any) test with each question's provenance and review state. Scoped like the normal test page. */
export async function getReviewTest(db: DB, scope: Scope, testId: string) {
  const t = await getTestForStaff(db, scope, testId);
  const ids = t.questions.map((q) => q.questionId).filter((x): x is string => !!x);
  const meta = ids.length ? await db.select().from(aiQuestionMeta).where(inArray(aiQuestionMeta.questionId, ids)) : [];
  const byQ = new Map(meta.map((m) => [m.questionId, m]));
  const [run] = await db.select().from(aiGenerationRuns).where(eq(aiGenerationRuns.testId, t.test.id));
  const rows: ReviewQuestion[] = t.questions.map((q) => {
    const m = q.questionId ? byQ.get(q.questionId) : undefined;
    return { id: q.id, ord: q.ord, type: q.type, body: q.body, options: q.options as string[], answer: q.answer as StoredAnswer, explanation: q.explanation, chapter: q.chapter, marks: q.marks, negative: q.negative, aiGenerated: !!m?.aiGenerated, flagged: needsReview(q), flagReasons: (m?.flagReasons as string[]) ?? [], difficultyNote: m?.difficultyNote ?? "", sources: (m?.sources as ReviewQuestion["sources"]) ?? [] };
  });
  return { ...t, rows, run: run ?? null, flagged: rows.filter((r) => r.flagged).length };
}

async function ownQuestion(db: DB, scope: Scope, testId: string, testQuestionId: string) {
  const t = await getTestForStaff(db, scope, testId);
  if (t.test.status !== "draft") throw new UserError("Only a draft test can be reviewed or edited. Hide it from students first.");
  if (t.attempts > 0) throw new UserError("Students have attempted this test, so it cannot be edited.");
  if (!isUuid(testQuestionId)) throw new UserError("Question not found.");
  const q = t.questions.find((x) => x.id === testQuestionId);
  if (!q) throw new UserError("Question not found.");
  return { t, q };
}

/**
 * Re-checks, under the test-row lock that publish, hide and the first attempt also take, that the test is still an editable draft, and returns the
 * snapshot row as it is now. Review and edits must never land on a test that is being published or has been started.
 */
async function lockedDraftQuestion(x: DB, testId: string, testQuestionId: string) {
  const cur = await lockTest(x, testId);
  if (cur.status !== "draft") throw new UserError("Only a draft test can be reviewed or edited. Hide it from students first.");
  const [{ n }] = await x.select({ n: sql<number>`count(*)::int` }).from(attempts).where(eq(attempts.testId, testId));
  if (n > 0) throw new UserError("Students have attempted this test, so it cannot be edited.");
  const [q] = await x.select().from(testQuestions).where(and(eq(testQuestions.id, testQuestionId), eq(testQuestions.testId, testId)));
  if (!q) throw new UserError("Question not found.");
  return q;
}

/**
 * A person confirms the flagged question is right as it stands. The approval is stored on THIS test's snapshot, against the digest of the exact
 * content approved, so another test's copy of the same bank question is not approved by it. It is also offered to future snapshots, but only
 * while the bank question still has byte-identical content.
 */
export async function markReviewed(db: DB, scope: Scope, testId: string, testQuestionId: string, ip = "") {
  const { t, q } = await ownQuestion(db, scope, testId, testQuestionId);
  await db.transaction(async (tx) => {
    const x = tx as unknown as DB;
    const cur = await lockedDraftQuestion(x, t.test.id, q.id);
    const digest = reviewDigest(cur);
    await x.update(testQuestions).set({ reviewedDigest: digest }).where(eq(testQuestions.id, cur.id));
    if (cur.questionId) {
      const [bank] = await x.select().from(questions).where(eq(questions.id, cur.questionId));
      if (bank && reviewDigest(bank) === digest) await x.update(aiQuestionMeta).set({ reviewedDigest: digest }).where(eq(aiQuestionMeta.questionId, cur.questionId));
    }
  });
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: t.test.branchId, action: "ai.question_reviewed", entity: "test_question", entityId: q.id, ip });
}

export type EditInput = { body: string; options: string[]; answer: StoredAnswer; explanation: string; type: QuestionType };

/**
 * Edits one question of a draft test. The question's type is the stored one: a different submitted type is refused (changing the type is a new
 * question, not a review edit). The edit creates a new revision, which this snapshot's approval is bound to; the bank question follows only
 * while its own stored type agrees, and another test's copy is never touched.
 */
export async function editQuestion(db: DB, scope: Scope, testId: string, testQuestionId: string, input: EditInput, ip = "") {
  const { t, q } = await ownQuestion(db, scope, testId, testQuestionId);
  if (input.type !== q.type) throw new UserError("The question type cannot be changed here. Create a new question instead.");
  validateQuestion({ ...input, type: q.type });
  const options = q.type === "numeric" ? [] : input.options.map((o) => o.trim().slice(0, 500));
  const set = { body: input.body.trim().slice(0, 2000), options, answer: input.answer, explanation: input.explanation.trim().slice(0, 2000) };
  await db.transaction(async (tx) => {
    const x = tx as unknown as DB;
    const cur = await lockedDraftQuestion(x, t.test.id, q.id);
    if (cur.type !== q.type) throw new UserError("The question type cannot be changed here. Create a new question instead.");
    const digest = reviewDigest({ type: cur.type, ...set });
    await x.update(testQuestions).set({ ...set, reviewedDigest: digest }).where(eq(testQuestions.id, cur.id));
    if (cur.questionId) {
      const [bank] = await x.select().from(questions).where(eq(questions.id, cur.questionId));
      if (bank && bank.type === cur.type) {
        await x.update(questions).set({ ...set, updatedAt: new Date() }).where(eq(questions.id, bank.id));
        await x.update(aiQuestionMeta).set({ reviewedDigest: digest }).where(eq(aiQuestionMeta.questionId, bank.id));
      }
    }
  });
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: t.test.branchId, action: "ai.question_edit", entity: "test_question", entityId: q.id, ip });
}
