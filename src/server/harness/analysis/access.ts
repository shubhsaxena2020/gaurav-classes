/**
 * Role scoping for metrics (H-03). One function decides what a caller may see; every metric query then carries the resulting
 * predicates on EVERY relation it touches, INSIDE the same SQL statement (H5-03, H5-04):
 *  - the branch must be live (active, not deleted);
 *  - a teacher's assignment is re-checked in SQL (`exists batch_teachers`), not trusted from an earlier lookup.
 * Roles: super_admin / branch_admin = their branches, every category; teacher = only batches they teach, never fee data;
 * student, parent, inactive or unknown role = denied.
 */
import { sql, type SQL } from "drizzle-orm";
import type { DB } from "@/db";
import { authorizePerm } from "../core/contract";
import { rowsOf } from "@/server/rows";

export type Principal = { userId: string; role: string; active: boolean; branchIds: string[]; all: boolean };
export type Category = "fees" | "attendance" | "tests" | "batches";
/** The existing permission each category needs; the role must hold it (unknown permissions are denied by authorizePerm). */
export const CATEGORY_PERM: Record<Category, string> = { fees: "fees.view", attendance: "attendance.mark", tests: "tests.manage", batches: "timetable.view" };

export type Audience = {
  branchIds: string[] | "all";
  /** A single batch the caller asked for (already authorised), or null for every batch the caller may see. */
  batchIds: string[] | null;
  /** Set for teachers: every query re-checks `batch_teachers` for this user inside its own SQL. */
  teacherId?: string;
};
export type AccessResult = { ok: true; audience: Audience } | { ok: false; reason: string };

export const uuidList = (ids: string[]): SQL => sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `);
const LIVE_BRANCH = sql`(select b0.id from branches b0 where b0.active and b0.deleted_at is null)`;

export async function resolveAudience(db: DB, p: Principal, category: Category, batchId?: string): Promise<AccessResult> {
  if (!p.active) return { ok: false, reason: "This account is not active." };
  if (!authorizePerm(p.role, CATEGORY_PERM[category])) return { ok: false, reason: `Your role cannot see ${category} metrics.` };
  const branchIds: string[] | "all" = p.all ? "all" : p.branchIds;
  const audience: Audience = { branchIds, batchIds: batchId ? [batchId] : null, ...(p.role === "teacher" ? { teacherId: p.userId } : {}) };
  if (branchIds !== "all" && branchIds.length === 0) return { ok: true, audience };
  if (!batchId) return { ok: true, audience };
  // A named batch must be visible to this caller right now (live branch, in scope, and for a teacher assigned to them).
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`select b.id from batches b where b.id = ${batchId}::uuid and b.deleted_at is null and ${audienceCond(audience, "b.branch_id", "b.id")}`),
  );
  if (!rows.length) return { ok: false, reason: p.role === "teacher" ? "That batch is not one of yours." : "That batch is outside your access." };
  return { ok: true, audience };
}

/**
 * SQL predicate for a relation exposing branch and batch columns (e.g. enrolments). `batchCol` null when the relation has no batch.
 * Always includes the live-branch rule; for teachers (when a batch column exists) the live assignment rule.
 */
export function audienceCond(a: Audience, branchCol: string, batchCol: string | null): SQL {
  const parts: SQL[] = [sql`${sql.raw(branchCol)} in ${LIVE_BRANCH}`];
  if (a.branchIds !== "all") parts.push(a.branchIds.length ? sql`${sql.raw(branchCol)} in (${uuidList(a.branchIds)})` : sql`false`);
  if (batchCol) {
    if (a.batchIds !== null) parts.push(a.batchIds.length ? sql`${sql.raw(batchCol)} in (${uuidList(a.batchIds)})` : sql`false`);
    if (a.teacherId) parts.push(sql`exists (select 1 from batch_teachers bt0 where bt0.batch_id = ${sql.raw(batchCol)} and bt0.teacher_id = ${a.teacherId}::uuid)`);
  }
  return sql.join(parts, sql` and `);
}
