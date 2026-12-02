import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { DB } from "@/db";
import { aiQuestionDrafts, batches, students, subjects } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { isUuid, workableBatch, workableBatches } from "../access";
import { createQuestion, validateQuestion } from "../tests";
import type { Difficulty, QuestionType, StoredAnswer } from "../tests-core";
import type { Scope } from "../scope";
import { Pseudonymiser } from "./pseudonym";
import type { AiProvider } from "./provider";
import { markCallUnusable, runAi } from "./service";

export const MIN_NOTES_CHARS = 200;
export const MAX_NOTES_CHARS = 8000;
export const MAX_DRAFTS_PER_RUN = 10;

const SYSTEM = "You are a careful exam-question writer for school and competitive-exam coaching in India. You only use facts stated in the notes you are given.";

type Parsed = { type: QuestionType; body: string; options: string[]; answer: StoredAnswer; explanation: string; difficulty: Difficulty };

/** Reads the model's answer: a JSON array, possibly wrapped in prose or a code fence. Invalid items are dropped, never repaired. */
export function parseDrafts(raw: string, fallbackDifficulty: Difficulty): Parsed[] {
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const out: Parsed[] = [];
  for (const it of data as Record<string, unknown>[]) {
    if (!it || typeof it !== "object") continue;
    const type: QuestionType = it.type === "mcq_multi" ? "mcq_multi" : "mcq_single";
    const options = Array.isArray(it.options) ? it.options.filter((o): o is string => typeof o === "string") : [];
    const answerIdx = Array.isArray(it.answer) ? it.answer.filter((n): n is number => Number.isInteger(n)) : typeof it.answer === "number" ? [it.answer] : [];
    const difficulty: Difficulty = it.difficulty === "easy" || it.difficulty === "hard" || it.difficulty === "medium" ? it.difficulty : fallbackDifficulty;
    const q: Parsed = { type, body: typeof it.body === "string" ? it.body.trim().slice(0, 2000) : "", options: options.map((o) => o.trim().slice(0, 500)), answer: { options: answerIdx }, explanation: typeof it.explanation === "string" ? it.explanation.slice(0, 2000) : "", difficulty };
    try {
      validateQuestion(q);
    } catch {
      continue;
    }
    out.push(q);
  }
  return out;
}

export type GenerateInput = { batchId: string; subjectId: string; chapter: string; notes: string; count: number; difficulty: Difficulty; provider?: AiProvider; ip?: string };

/**
 * Asks the model for draft questions from a chapter's notes. They are stored as drafts only; the question bank, and so
 * any test, never sees them until a teacher approves each one.
 */
export async function generateMcqDrafts(db: DB, scope: Scope, input: GenerateInput) {
  const batch = await workableBatch(db, scope, input.batchId);
  if (!batch) throw new AuthzError("You can only generate questions for batches you teach or manage.");
  if (!isUuid(input.subjectId)) throw new UserError("Pick a subject.");
  const [subj] = await db.select({ id: subjects.id }).from(subjects).where(and(eq(subjects.id, input.subjectId), isNull(subjects.deletedAt)));
  if (!subj) throw new UserError("Pick a subject.");
  const notes = input.notes.trim();
  if (notes.length < MIN_NOTES_CHARS) throw new UserError(`Paste at least ${MIN_NOTES_CHARS} characters of the chapter's notes.`);
  if (notes.length > MAX_NOTES_CHARS) throw new UserError(`Paste at most ${MAX_NOTES_CHARS} characters at a time.`);
  const count = Math.min(Math.max(Math.floor(input.count) || 5, 1), MAX_DRAFTS_PER_RUN);
  const chapter = input.chapter.trim().slice(0, 120);

  // Anything in the notes that looks like a student's name or contact detail is removed before the notes leave the server.
  const roster = await db
    .select({ name: students.name })
    .from(students)
    .where(and(eq(students.branchId, batch.branchId), isNull(students.deletedAt)));
  const pseudo = new Pseudonymiser(roster.map((r) => r.name));
  const cleanNotes = pseudo.scrub(notes);
  const prompt = [
    `Write ${count} multiple-choice questions (${input.difficulty} difficulty) from the chapter notes below.`,
    "Each question has 4 options and exactly one correct option. Use only facts in the notes.",
    'Reply with a JSON array only, each item: {"type":"mcq_single","body":"...","options":["...","...","...","..."],"answer":[index of the correct option, starting at 0],"explanation":"one sentence","difficulty":"easy|medium|hard"}.',
    "",
    "NOTES:",
    cleanNotes,
  ].join("\n");
  const run = await runAi(db, scope, { branchId: batch.branchId, feature: "mcq_generator", system: SYSTEM, prompt, payload: { notes: cleanNotes, count, difficulty: input.difficulty }, provider: input.provider });
  const parsed = parseDrafts(run.text, input.difficulty).slice(0, count);
  if (!parsed.length) {
    await markCallUnusable(db, run.callId, "answer could not be read");
    throw new UserError("The AI answered, but its questions could not be read, so none were saved. Please try again.");
  }
  const rows = await db
    .insert(aiQuestionDrafts)
    .values(parsed.map((q) => ({ branchId: batch.branchId, batchId: batch.id, subjectId: input.subjectId, chapter, type: q.type, body: q.body, options: q.options, answer: q.answer, explanation: q.explanation, difficulty: q.difficulty, status: "draft" as const, aiCallId: run.callId, createdBy: scope.userId })))
    .returning();
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: "ai.mcq_generate", entity: "ai_call", entityId: run.callId, details: { batchId: batch.id, drafts: rows.length }, ip: input.ip });
  return { drafts: rows, provider: run.provider };
}

export type DraftRow = { id: string; batchId: string; batchName: string; subjectName: string; chapter: string; type: QuestionType; body: string; options: string[]; answer: StoredAnswer; explanation: string; difficulty: Difficulty; status: "draft" | "approved" | "rejected"; createdAt: Date };

/** Drafts for the batches the caller works with. */
export async function listDrafts(db: DB, scope: Scope, opts: { status?: "draft" | "approved" | "rejected"; limit?: number } = {}): Promise<DraftRow[]> {
  const mine = (await workableBatches(db, scope)).map((b) => b.id);
  if (!mine.length) return [];
  const rows = await db
    .select({ d: aiQuestionDrafts, batchName: batches.name, subjectName: subjects.name })
    .from(aiQuestionDrafts)
    .innerJoin(batches, eq(batches.id, aiQuestionDrafts.batchId))
    .innerJoin(subjects, eq(subjects.id, aiQuestionDrafts.subjectId))
    .where(and(inArray(aiQuestionDrafts.batchId, mine), opts.status ? eq(aiQuestionDrafts.status, opts.status) : undefined))
    .orderBy(desc(aiQuestionDrafts.createdAt))
    .limit(opts.limit ?? 60);
  return rows.map((r) => ({ id: r.d.id, batchId: r.d.batchId, batchName: r.batchName, subjectName: r.subjectName, chapter: r.d.chapter, type: r.d.type, body: r.d.body, options: r.d.options as string[], answer: r.d.answer as StoredAnswer, explanation: r.d.explanation, difficulty: r.d.difficulty, status: r.d.status, createdAt: r.d.createdAt }));
}

async function ownDraft(db: DB, scope: Scope, id: string) {
  if (!isUuid(id)) throw new UserError("Draft not found.");
  const [d] = await db.select().from(aiQuestionDrafts).where(eq(aiQuestionDrafts.id, id));
  if (!d || !(await workableBatch(db, scope, d.batchId))) throw new UserError("Draft not found.");
  return d;
}

/** Approving copies the draft into the question bank (where tests can pick it). Only a draft can be approved, once. */
export async function approveDraft(db: DB, scope: Scope, id: string, ip = "") {
  const d = await ownDraft(db, scope, id);
  const claimed = await db.update(aiQuestionDrafts).set({ status: "approved", reviewedBy: scope.userId, updatedAt: new Date() }).where(and(eq(aiQuestionDrafts.id, d.id), eq(aiQuestionDrafts.status, "draft"))).returning({ id: aiQuestionDrafts.id });
  if (!claimed.length) throw new UserError("This draft was already handled.");
  try {
    const q = await createQuestion(db, scope, { branchId: d.branchId, subjectId: d.subjectId, chapter: d.chapter, type: d.type, body: d.body, options: d.options as string[], answer: d.answer as StoredAnswer, explanation: d.explanation, difficulty: d.difficulty }, ip);
    await db.update(aiQuestionDrafts).set({ questionId: q.id }).where(eq(aiQuestionDrafts.id, d.id));
    await audit(db, { userId: scope.userId, userName: scope.userName, branchId: d.branchId, action: "ai.draft.approve", entity: "ai_question_draft", entityId: d.id, details: { questionId: q.id }, ip });
    return q;
  } catch (e) {
    await db.update(aiQuestionDrafts).set({ status: "draft", reviewedBy: null }).where(eq(aiQuestionDrafts.id, d.id));
    throw e;
  }
}

export async function rejectDraft(db: DB, scope: Scope, id: string, ip = "") {
  const d = await ownDraft(db, scope, id);
  const done = await db.update(aiQuestionDrafts).set({ status: "rejected", reviewedBy: scope.userId, updatedAt: new Date() }).where(and(eq(aiQuestionDrafts.id, d.id), eq(aiQuestionDrafts.status, "draft"))).returning({ id: aiQuestionDrafts.id });
  if (!done.length) throw new UserError("This draft was already handled.");
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: d.branchId, action: "ai.draft.reject", entity: "ai_question_draft", entityId: d.id, ip });
}
