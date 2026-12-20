import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { branches, userBranches, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { AI_SWITCH_LOCK } from "./ai/switch-lock";
import { branchCond, type Scope } from "./scope";

export type BranchInput = { name: string; code: string; address: string; phone: string; receiptPrefix: string; upiVpa?: string; upiName?: string };

const VPA = /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9]{2,32}$/;
function checkUpi(input: BranchInput) {
  if (input.upiVpa && !VPA.test(input.upiVpa)) throw new UserError("Enter a valid UPI address like name@bank.");
}
export type BranchRow = typeof branches.$inferSelect & { staffCount: number };

/** Branches the caller may see (super admin: all; others: only their own), with a staff headcount. */
export async function listBranches(db: DB, scope: Scope, opts: { includeInactive?: boolean } = {}): Promise<BranchRow[]> {
  const rows = await db
    .select({
      b: branches,
      staffCount: sql<number>`(select count(*)::int from ${userBranches} ub join ${users} u on u.id = ub.user_id where ub.branch_id = "branches"."id" and u.deleted_at is null and u.role in ('branch_admin','teacher'))`,
    })
    .from(branches)
    .where(and(isNull(branches.deletedAt), branchCond(scope, branches.id), opts.includeInactive ? undefined : eq(branches.active, true)))
    .orderBy(asc(branches.name));
  return rows.map((r) => ({ ...r.b, staffCount: r.staffCount }));
}

/** Returns null (never the row) when the branch is outside the caller scope. */
export async function getBranch(db: DB, scope: Scope, id: string) {
  const [row] = await db
    .select()
    .from(branches)
    .where(and(eq(branches.id, id), isNull(branches.deletedAt), branchCond(scope, branches.id)))
    .limit(1);
  return row ?? null;
}

function requireSuper(scope: Scope) {
  if (!scope.all) throw new AuthzError("Only the super admin can change branches.");
}

async function assertUnique(db: DB, code: string, exceptId?: string) {
  const dup = await db.select({ id: branches.id }).from(branches).where(and(eq(branches.code, code), isNull(branches.deletedAt)));
  if (dup.some((d) => d.id !== exceptId)) throw new UserError(`A branch with code "${code}" already exists.`);
}

export async function createBranch(db: DB, scope: Scope, input: BranchInput, ip = "") {
  requireSuper(scope);
  checkUpi(input);
  await assertUnique(db, input.code);
  const [row] = await db.insert(branches).values(input).returning();
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: row.id, action: "branch.create", entity: "branch", entityId: row.id, ip });
  return row;
}

export async function updateBranch(db: DB, scope: Scope, id: string, input: BranchInput, ip = "") {
  requireSuper(scope);
  checkUpi(input);
  const existing = await getBranch(db, scope, id);
  if (!existing) throw new UserError("Branch not found.");
  await assertUnique(db, input.code, id);
  const [row] = await db.update(branches).set({ ...input, updatedAt: new Date() }).where(eq(branches.id, id)).returning();
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: id, action: "branch.update", entity: "branch", entityId: id, ip });
  return row;
}

export async function setBranchActive(db: DB, scope: Scope, id: string, active: boolean, ip = "") {
  requireSuper(scope);
  const existing = await getBranch(db, scope, id);
  if (!existing) throw new UserError("Branch not found.");
  await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    // Ordered against the switch check of an assistant confirmation (see AI_SWITCH_LOCK): a branch deactivated here stops a confirmation that has not yet checked.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${AI_SWITCH_LOCK}))`);
    await tx.update(branches).set({ active, updatedAt: new Date() }).where(eq(branches.id, id));
    await audit(tx, { userId: scope.userId, userName: scope.userName, branchId: id, action: active ? "branch.activate" : "branch.deactivate", entity: "branch", entityId: id, ip });
  });
}
