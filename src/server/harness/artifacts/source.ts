/**
 * Server-owned source projection. A paper or answer key is built HERE from the test's own database rows; no model or caller ever supplies
 * the body, so the source that was authorised and the bytes that are rendered cannot diverge. The digest of the projection (questions AND
 * the test's publication state) is stored on the manifest and recomputed at save and at every download: any revision, withdrawal, status
 * change or re-assignment of the test denies the old file.
 * Stored values are decoded exactly as the print page decodes them: answers are `{options:[i,...]}` or `{value,tolerance}`, marks are
 * integer hundredths (400 = 4 marks).
 */
import { createHash } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { DB } from "@/db";
import { testQuestions, tests } from "@/db/schema";
import { fmtMarks, MAX_OPTIONS, MIN_OPTIONS, type McqAnswer, type NumericAnswer } from "@/server/tests-core";
import type { DocSpec } from "./docspec";

const clean = (s: string, n: number) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, n);
const MAX_QUESTIONS = 300;
const MAX_HUNDREDTHS = 1000 * 100;
const letter = (i: number) => "ABCDEF"[i] ?? "?";

export type TestProjection = { testId: string; batchId: string; spec: DocSpec; state: { status: string; resultsPublishedAt: string | null } };

const deepFreeze = <T>(o: T): T => {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as object)) deepFreeze(v);
  }
  return o;
};

/** The answer as the print page shows it ("B" or "B, D" or the number), or null when the stored value is not a valid answer for the type. */
export function answerText(type: string, answer: unknown, optionCount: number): string | null {
  if (type === "numeric") {
    const a = answer as Partial<NumericAnswer> | null;
    return a && typeof a.value === "number" && Number.isFinite(a.value) ? String(a.value) : null;
  }
  const o = (answer as Partial<McqAnswer> | null)?.options;
  if (!Array.isArray(o) || o.length === 0 || !o.every((x) => Number.isInteger(x) && x >= 0 && x < optionCount)) return null;
  if (type === "mcq_single" && o.length !== 1) return null;
  return [...new Set(o as number[])].sort((a, b) => a - b).map(letter).join(", ");
}

/** Null when the test is missing, deleted, empty, too long or holds a question that cannot be decoded (never a half-readable document). */
export async function loadTestProjection(db: DB, testId: string): Promise<TestProjection | null> {
  const [t] = await db.select().from(tests).where(and(eq(tests.id, testId), isNull(tests.deletedAt)));
  if (!t) return null;
  const qs = await db.select().from(testQuestions).where(eq(testQuestions.testId, t.id)).orderBy(asc(testQuestions.ord)).limit(MAX_QUESTIONS + 1);
  if (qs.length === 0 || qs.length > MAX_QUESTIONS) return null;
  const blocks: DocSpec["blocks"] = [];
  for (const q of qs) {
    const numeric = q.type === "numeric";
    const options = Array.isArray(q.options) ? (q.options as unknown[]).filter((o): o is string => typeof o === "string").map((o) => clean(o, 300)) : [];
    if (!numeric && (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS)) return null;
    const key = answerText(q.type, q.answer, numeric ? 0 : options.length);
    if (key === null) return null;
    if (!Number.isInteger(q.marks) || q.marks < 0 || q.marks > MAX_HUNDREDTHS) return null;
    blocks.push({
      type: "question",
      kind: numeric ? "numeric" : "mcq",
      text: clean(q.body, 8000),
      options: numeric ? [] : options,
      key,
      ...(q.explanation ? { solution: clean(q.explanation, 8000) } : {}),
      marks: Number(fmtMarks(q.marks)),
    });
  }
  const spec: DocSpec = { v: 1, title: clean(t.title, 300) || "Test", blocks };
  return deepFreeze({ testId: t.id, batchId: t.batchId, spec, state: { status: t.status, resultsPublishedAt: t.resultsPublishedAt ? t.resultsPublishedAt.toISOString() : null } });
}

export const projectionDigest = (p: Pick<TestProjection, "spec" | "state">): string => createHash("sha256").update(JSON.stringify({ spec: p.spec, state: p.state })).digest("hex");
