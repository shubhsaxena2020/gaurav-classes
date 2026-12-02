import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { DB } from "@/db";
import { userBranches, users } from "@/db/schema";
import type { Scope } from "./scope";

/** Active teachers attached to any of `branchIds` (restricted to the caller's branches), with the branches they work in. */
export async function loadTeachers(db: DB, scope: Scope, branchIds: string[]) {
  const allowed = branchIds.filter((b) => scope.all || scope.branchIds.includes(b));
  if (!allowed.length) return [];
  const rows = await db
    .select({ id: users.id, name: users.name, branchId: userBranches.branchId })
    .from(users)
    .innerJoin(userBranches, eq(userBranches.userId, users.id))
    .where(and(eq(users.role, "teacher"), eq(users.active, true), isNull(users.deletedAt), inArray(userBranches.branchId, allowed)))
    .orderBy(asc(users.name));
  const byId = new Map<string, { id: string; name: string; branchIds: string[] }>();
  for (const r of rows) {
    const t = byId.get(r.id) ?? { id: r.id, name: r.name, branchIds: [] };
    t.branchIds.push(r.branchId);
    byId.set(r.id, t);
  }
  return [...byId.values()];
}
