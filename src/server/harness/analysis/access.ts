/**
 * Role scoping for metrics (H-03). One function decides what a caller may see; every metric query then carries the resulting
 * predicates on EVERY relation it touches (enrolment branch and batch, never only the outer query).
 *  - super_admin / branch_admin: their branches, every metric category.
 *  - teacher: only batches they are assigned to (batch_teachers), attendance / tests / batch-fill only, NEVER fee data.
 *  - student, parent, inactive or unknown role: denied.
 * A teacher who asks for a batch that is not theirs gets `denied`, not an empty result.
 */
import { sql, type SQL } from "drizzle-orm";
import type { DB } from "@/db";
import { authorizePerm } from "../core/contract";
import { rowsOf } from "@/server/rows";

export type Principal = { userId: string; role: string; active: boolean; branchIds: string[]; all: boolean };
export type Category = "fees" | "attendance" | "tests" | "batches";
/** The existing permission each category needs; the role must hold it (unknown permissions are denied by authorizePerm). */
export const CATEGORY_PERM: Record<Category, string> = { fees: "fees.view", attendance: "attendance.mark", tests: "tests.manage", batches: "timetable.view" };

export type Audience = { branchIds: string[] | "all"; /** null = every batch in the branches; an array (possibly empty) = only these batches. */ batchIds: string[] | null };
export type AccessResult = { ok: true; audience: Audience } | { ok: false; reason: string };

const uuidList = (ids: string[]): SQL => sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `);

export async function resolveAudience(db: DB, p: Principal, category: Category, batchId?: string): Promise<AccessResult> {
  if (!p.active) return { ok: false, reason: "This account is not active." };
  if (!authorizePerm(p.role, CATEGORY_PERM[category])) return { ok: false, reason: `Your role cannot see ${category} metrics.` };
  const branchIds: string[] | "all" = p.all ? "all" : p.branchIds;
  if (branchIds !== "all" && branchIds.length === 0) return { ok: true, audience: { branchIds, batchIds: [] } };
  const branchCond = branchIds === "all" ? sql`true` : sql`b.branch_id in (${uuidList(branchIds)})`;
  if (p.role === "teacher") {
    const rows = rowsOf<{ id: string }>(
      await db.execute(sql`select b.id from batch_teachers bt join batches b on b.id = bt.batch_id where bt.teacher_id = ${p.userId}::uuid and b.deleted_at is null and b.active and ${branchCond} order by b.id`),
    );
    const own = rows.map((r) => r.id);
    if (batchId && !own.includes(batchId)) return { ok: false, reason: "That batch is not one of yours." };
    return { ok: true, audience: { branchIds, batchIds: batchId ? [batchId] : own } };
  }
  if (batchId) {
    const rows = rowsOf<{ id: string }>(await db.execute(sql`select b.id from batches b where b.id = ${batchId}::uuid and b.deleted_at is null and ${branchCond}`));
    if (!rows.length) return { ok: false, reason: "That batch is outside your access." };
    return { ok: true, audience: { branchIds, batchIds: [batchId] } };
  }
  return { ok: true, audience: { branchIds, batchIds: null } };
}

/** SQL predicate for a relation exposing branch and batch columns (e.g. enrolments). `batchCol` null when the relation has no batch. */
export function audienceCond(a: Audience, branchCol: string, batchCol: string | null): SQL {
  const parts: SQL[] = [];
  if (a.branchIds !== "all") parts.push(a.branchIds.length ? sql`${sql.raw(branchCol)} in (${uuidList(a.branchIds)})` : sql`false`);
  if (a.batchIds !== null && batchCol) parts.push(a.batchIds.length ? sql`${sql.raw(batchCol)} in (${uuidList(a.batchIds)})` : sql`false`);
  return parts.length ? sql.join(parts, sql` and `) : sql`true`;
}
