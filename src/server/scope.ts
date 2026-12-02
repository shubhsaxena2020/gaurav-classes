import { inArray, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { AuthzError } from "@/lib/errors";
import type { Role } from "@/lib/permissions";

/**
 * Every data-access function takes a Scope instead of reading the session itself. It is the
 * single place that decides which branches a caller may touch: super admins see all branches,
 * everyone else only the branches they are attached to.
 */
export type Scope = { userId: string; userName: string; role: Role; branchIds: string[]; all: boolean };

export function makeScope(u: { id: string; name: string; role: Role; branchIds: string[] }): Scope {
  return { userId: u.id, userName: u.name, role: u.role, branchIds: u.role === "super_admin" ? [] : [...u.branchIds], all: u.role === "super_admin" };
}

export const inScope = (s: Scope, branchId: string | null | undefined) => s.all || (!!branchId && s.branchIds.includes(branchId));

export function assertBranch(s: Scope, branchId: string | null | undefined): asserts branchId is string {
  if (!inScope(s, branchId)) throw new AuthzError("That branch is outside your access.");
}

/** SQL condition restricting `col` to the caller's branches (undefined = no restriction). */
export function branchCond(s: Scope, col: AnyColumn): SQL | undefined {
  if (s.all) return undefined;
  return s.branchIds.length ? inArray(col, s.branchIds) : sql`false`;
}

/** Narrow a scope to the branch picked in the header switcher, if the caller may see it. */
export function narrow(s: Scope, selectedBranchId: string | null | undefined): Scope {
  if (!selectedBranchId || !inScope(s, selectedBranchId)) return s;
  return { ...s, branchIds: [selectedBranchId], all: false };
}
