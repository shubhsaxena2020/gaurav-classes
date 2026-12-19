import { and, eq, inArray, isNull } from "drizzle-orm";
import type { DB } from "@/db";
import { branches } from "@/db/schema";
import { UserError } from "@/lib/errors";
import { assertBranch, type Scope } from "./scope";

/**
 * Write paths take the branch id from the request. After the single-centre merge (R7) the merged branches are kept as inactive rows for history, and the
 * owner's scope still covers them, so a stale tab or an old id would otherwise pass the foreign key and put new rows back outside the centre. Use this
 * instead of assertBranch wherever a request names the branch a NEW or CHANGED row belongs to: the caller must be allowed it AND it must be a live branch.
 */
export async function assertLiveBranch(db: DB, scope: Scope, branchId: string | null | undefined): Promise<void> {
  assertBranch(scope, branchId);
  const [b] = await db.select({ id: branches.id }).from(branches).where(and(eq(branches.id, branchId), eq(branches.active, true), isNull(branches.deletedAt)));
  if (!b) throw new UserError("That branch is no longer in use. Reload the page and use the centre.");
}

/** Same for a list of ids (staff memberships). */
export async function assertLiveBranches(db: DB, scope: Scope, ids: string[]): Promise<void> {
  for (const id of ids) assertBranch(scope, id);
  if (!ids.length) return;
  const uniq = [...new Set(ids)];
  const live = await db.select({ id: branches.id }).from(branches).where(and(inArray(branches.id, uniq), eq(branches.active, true), isNull(branches.deletedAt)));
  if (live.length !== uniq.length) throw new UserError("One of those branches is no longer in use. Reload the page and use the centre.");
}
