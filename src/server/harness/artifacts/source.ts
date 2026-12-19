/**
 * Server-owned source projections. For papers and keys the document body is built HERE from the database rows, never supplied by a
 * model or caller, so the source that was authorised and the bytes that are rendered cannot diverge. The digest of the projection is
 * stored on the manifest and recomputed at delivery: any revision, withdrawal or re-assignment of the test denies the old file.
 */
import { createHash } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { DB } from "@/db";
import { testQuestions, tests } from "@/db/schema";
import type { DocSpec } from "./docspec";

const clean = (s: string, n: number) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, n);
const MAX_QUESTIONS = 300;

export type TestProjection = { testId: string; batchId: string; spec: DocSpec };

export async function loadTestProjection(db: DB, testId: string): Promise<TestProjection | null> {
  const [t] = await db.select().from(tests).where(and(eq(tests.id, testId), isNull(tests.deletedAt)));
  if (!t) return null;
  const qs = await db.select().from(testQuestions).where(eq(testQuestions.testId, t.id)).orderBy(asc(testQuestions.ord)).limit(MAX_QUESTIONS + 1);
  if (qs.length === 0 || qs.length > MAX_QUESTIONS) return null;
  const spec: DocSpec = {
    v: 1,
    title: clean(t.title, 300) || "Test",
    blocks: qs.map((q) => {
      const options = Array.isArray(q.options) ? (q.options as unknown[]).map((o) => clean(String(o), 300)).slice(0, 8) : [];
      const ans = Array.isArray(q.answer) ? (q.answer as unknown[]).join(", ") : String(q.answer ?? "");
      return {
        type: "question" as const,
        kind: q.type === "numeric" ? ("numeric" as const) : ("mcq" as const),
        text: clean(q.body, 8000),
        options,
        key: clean(ans, 300),
        ...(q.explanation ? { solution: clean(q.explanation, 8000) } : {}),
        marks: Math.min(Math.max(q.marks, 0), 1000),
      };
    }),
  };
  return { testId: t.id, batchId: t.batchId, spec };
}

export const projectionDigest = (spec: DocSpec): string => createHash("sha256").update(JSON.stringify(spec)).digest("hex");
