import { and, eq, inArray } from "drizzle-orm";
import type { DB } from "@/db";
import { aiGenerationRuns, aiQuestionMeta, questions, testQuestions } from "@/db/schema";
import { audit } from "@/lib/audit";
import { UserError } from "@/lib/errors";
import { isUuid } from "../../access";
import type { Scope } from "../../scope";
import { getTestForStaff, validateQuestion } from "../../tests";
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
    return { id: q.id, ord: q.ord, type: q.type, body: q.body, options: q.options as string[], answer: q.answer as StoredAnswer, explanation: q.explanation, chapter: q.chapter, marks: q.marks, negative: q.negative, aiGenerated: !!m?.aiGenerated, flagged: !!m?.flagged, flagReasons: (m?.flagReasons as string[]) ?? [], difficultyNote: m?.difficultyNote ?? "", sources: (m?.sources as ReviewQuestion["sources"]) ?? [] };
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

/** A person confirms the flagged question is right as it stands. */
export async function markReviewed(db: DB, scope: Scope, testId: string, testQuestionId: string, ip = "") {
  const { t, q } = await ownQuestion(db, scope, testId, testQuestionId);
  if (!q.questionId) throw new UserError("Question not found.");
  await db.update(aiQuestionMeta).set({ flagged: false }).where(eq(aiQuestionMeta.questionId, q.questionId));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: t.test.branchId, action: "ai.question_reviewed", entity: "test_question", entityId: q.id, ip });
}

export type EditInput = { body: string; options: string[]; answer: StoredAnswer; explanation: string; type: QuestionType };

/** Edits a question of a draft test: both the test's copy and the bank question change, and the flag is cleared (a person has looked). */
export async function editQuestion(db: DB, scope: Scope, testId: string, testQuestionId: string, input: EditInput, ip = "") {
  const { t, q } = await ownQuestion(db, scope, testId, testQuestionId);
  validateQuestion(input);
  const options = input.type === "numeric" ? [] : input.options.map((o) => o.trim().slice(0, 500));
  const set = { body: input.body.trim().slice(0, 2000), options, answer: input.answer, explanation: input.explanation.trim().slice(0, 2000) };
  await db.transaction(async (tx) => {
    const x = tx as unknown as DB;
    await x.update(testQuestions).set(set).where(eq(testQuestions.id, q.id));
    if (q.questionId) {
      await x.update(questions).set({ ...set, updatedAt: new Date() }).where(eq(questions.id, q.questionId));
      await x.update(aiQuestionMeta).set({ flagged: false }).where(eq(aiQuestionMeta.questionId, q.questionId));
    }
  });
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: t.test.branchId, action: "ai.question_edit", entity: "test_question", entityId: q.id, ip });
}

