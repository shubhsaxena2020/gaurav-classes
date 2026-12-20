/**
 * What a person must still do before a generated paper can be released. Counts only: no question text, no key. The decision itself stays in the
 * core `setTestPublished` (same lock, same review digest), so the studio can report status but never bypass the gate.
 */
import type { DB } from "@/db";
import type { Scope } from "@/server/scope";
import { getReviewTest } from "@/server/ai/testgen/review";

export type ReleaseStatus = { testId: string; status: string; questions: number; flagged: number; unreviewed: number; releasable: boolean; reasons: string[] };

export async function paperReleaseStatus(db: DB, scope: Scope, testId: string): Promise<ReleaseStatus> {
  const t = await getReviewTest(db, scope, testId);
  const flagged = t.rows.filter((r) => r.flagged).length;
  const unreviewed = t.flagged;
  const reasons: string[] = [];
  if (t.test.status !== "draft") reasons.push(`The test is already ${t.test.status}.`);
  if (unreviewed > 0) reasons.push(`${unreviewed} flagged question(s) still need a person to fix or approve them.`);
  if (t.rows.length === 0) reasons.push("The test has no questions.");
  return { testId: t.test.id, status: String(t.test.status), questions: t.rows.length, flagged, unreviewed, releasable: reasons.length === 0, reasons };
}
