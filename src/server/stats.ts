import { and, eq, exists, inArray, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { userBranches, users } from "@/db/schema";
import type { Role } from "@/lib/permissions";
import type { Scope } from "./scope";

const NO_BRANCH = "00000000-0000-0000-0000-000000000000";

/** Head-counts of people per role, restricted to the caller scope. */
export async function countByRole(db: DB, scope: Scope): Promise<Record<Role, number>> {
  const member = scope.all
    ? undefined
    : exists(
        db
          .select({ x: sql`1` })
          .from(userBranches)
          .where(and(eq(userBranches.userId, users.id), inArray(userBranches.branchId, scope.branchIds.length ? scope.branchIds : [NO_BRANCH]))),
      );
  const rows = await db
    .select({ role: users.role, n: sql<number>`count(*)::int` })
    .from(users)
    .where(and(isNull(users.deletedAt), eq(users.active, true), member))
    .groupBy(users.role);
  const out: Record<Role, number> = { super_admin: 0, branch_admin: 0, teacher: 0, student: 0, parent: 0 };
  for (const r of rows) out[r.role] = r.n;
  return out;
}
