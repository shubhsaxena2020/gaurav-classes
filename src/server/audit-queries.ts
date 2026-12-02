import { and, desc, eq, type SQL } from "drizzle-orm";
import type { DB } from "@/db";
import { auditLog } from "@/db/schema";
import { branchCond, inScope, type Scope } from "./scope";

/**
 * Audit rows the caller may see. Super admin: everything (including global rows with no branch).
 * Branch admin: only rows tagged with one of their own branches.
 */
export async function listAudit(db: DB, scope: Scope, opts: { branchId?: string; limit?: number } = {}) {
  const conds: (SQL | undefined)[] = [branchCond(scope, auditLog.branchId)];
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
