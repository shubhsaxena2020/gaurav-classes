import { and, desc, eq, or, sql, type SQL } from "drizzle-orm";
import type { DB } from "@/db";
import { auditLog } from "@/db/schema";
import { branchCond, inScope, type Scope } from "./scope";

/**
 * Audit rows the caller may see. Super admin: everything (including global rows with no branch).
 * Branch admin: only rows tagged with one of their own branches.
 */
export async function listAudit(db: DB, scope: Scope, opts: { branchId?: string; limit?: number } = {}) {
  // R9: audit rows keep the branch they were written under. The R7 merge moved the working rows and the admins into the one centre, so a branch admin keeps
  // seeing the rows of every branch that was merged into it (their own original records) as well as the centre's.
  const merged = sql`${auditLog.branchId} in (select b.id from branches b where not b.active and exists (select 1 from audit_log m where m.action = 'centre.merge' and m.entity_id = b.id::text))`;
  const conds: (SQL | undefined)[] = [scope.all ? undefined : or(branchCond(scope, auditLog.branchId), scope.branchIds.length ? merged : undefined)];
  if (opts.branchId) {
    if (!inScope(scope, opts.branchId)) return [];
    conds.push(eq(auditLog.branchId, opts.branchId));
  }
  return db
    .select()
    .from(auditLog)
    .where(and(...conds))
    .orderBy(desc(auditLog.createdAt))
    .limit(Math.min(opts.limit ?? 100, 500));
}
