import { and, asc, eq, exists, inArray, isNull, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import type { DB } from "@/db";
import { branches, userBranches, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { clearAccountThrottle } from "./auth-core";
import { AuthzError, UserError } from "@/lib/errors";
import { normalizePhone } from "@/lib/phone";
import { MIN_PASSWORD_LENGTH } from "@/lib/security";
import type { Role } from "@/lib/permissions";
import { assertLiveBranches } from "./live-branch";
import { inScope, type Scope } from "./scope";

export type StaffRow = {
  id: string;
  name: string;
  role: Role;
  phone: string;
  email: string | null;
  active: boolean;
  locked: boolean;
  createdAt: Date;
  /** Only the branches the caller is allowed to see. */
  branches: { id: string; name: string }[];
};

const STAFF_ROLES: Role[] = ["branch_admin", "teacher"];
const NO_BRANCH = "00000000-0000-0000-0000-000000000000";

/** Staff (branch admins and teachers) visible to the caller. */
export async function listStaff(db: DB, scope: Scope, opts: { branchId?: string } = {}): Promise<StaffRow[]> {
  const visibleBranch = (b: string) => scope.all || scope.branchIds.includes(b);
  if (opts.branchId && !visibleBranch(opts.branchId)) return [];
  const memberIn = (ids: string[]) =>
    exists(db.select({ x: sql`1` }).from(userBranches).where(and(eq(userBranches.userId, users.id), inArray(userBranches.branchId, ids))));
  const cond = opts.branchId ? memberIn([opts.branchId]) : scope.all ? undefined : memberIn(scope.branchIds.length ? scope.branchIds : [NO_BRANCH]);
  const rows = await db
    .select()
    .from(users)
    .where(and(isNull(users.deletedAt), inArray(users.role, STAFF_ROLES), cond))
    .orderBy(asc(users.name));
  if (!rows.length) return [];
  const mem = await db
    .select({ userId: userBranches.userId, id: branches.id, name: branches.name })
    .from(userBranches)
    .innerJoin(branches, eq(branches.id, userBranches.branchId))
    .where(inArray(userBranches.userId, rows.map((r) => r.id)));
  return rows.map((u) => ({
    id: u.id,
    name: u.name,
    role: u.role,
    phone: u.phone,
    email: u.email,
    active: u.active,
    locked: !!u.lockedUntil && u.lockedUntil.getTime() > Date.now(),
    createdAt: u.createdAt,
    branches: mem.filter((m) => m.userId === u.id && visibleBranch(m.id)).map((m) => ({ id: m.id, name: m.name })),
  }));
}

/** One staff member, or null when they are outside the caller scope. */
export async function getStaff(db: DB, scope: Scope, id: string) {
  const all = await listStaff(db, scope);
  return all.find((s) => s.id === id) ?? null;
}

export type StaffInput = { name: string; role: Role; phone: string; email: string; branchIds: string[]; password?: string };

function validate(scope: Scope, input: StaffInput) {
  if (!STAFF_ROLES.includes(input.role)) throw new UserError("Pick a staff role.");
  if (!scope.all && input.role !== "teacher") throw new AuthzError("Branch admins can only manage teachers.");
  if (!input.branchIds.length) throw new UserError("Pick at least one branch.");
  for (const b of input.branchIds) if (!inScope(scope, b)) throw new AuthzError("That branch is outside your access.");
}

async function assertContactFree(db: DB, phone: string, email: string | null, exceptId?: string) {
  const rows = await db.select({ id: users.id, phone: users.phone, email: users.email }).from(users).where(isNull(users.deletedAt));
  for (const r of rows) {
    if (r.id === exceptId) continue;
    if (r.phone === phone) throw new UserError("That phone number is already registered.");
    if (email && r.email === email) throw new UserError("That email is already registered.");
  }
}

function checkPassword(pw: string) {
  if (pw.length < MIN_PASSWORD_LENGTH) throw new UserError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
}

export async function createStaff(db: DB, scope: Scope, input: StaffInput, ip = "") {
  validate(scope, input);
  await assertLiveBranches(db, scope, input.branchIds);
  const phone = normalizePhone(input.phone);
  if (!phone) throw new UserError("Enter a valid 10-digit mobile number.");
  const email = input.email.trim().toLowerCase() || null;
  checkPassword(input.password ?? "");
  await assertContactFree(db, phone, email);
  const passwordHash = await bcrypt.hash(input.password!, 10);
  const [u] = await db.insert(users).values({ role: input.role, name: input.name.trim(), phone, email, passwordHash }).returning();
  await db.insert(userBranches).values(input.branchIds.map((branchId) => ({ userId: u.id, branchId })));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: input.branchIds[0], action: "staff.create", entity: "user", entityId: u.id, details: { role: input.role }, ip });
  return u;
}

export async function updateStaff(db: DB, scope: Scope, id: string, input: StaffInput, ip = "") {
  const target = await getStaff(db, scope, id);
  if (!target) throw new UserError("Staff member not found.");
  if (!scope.all && target.role !== "teacher") throw new AuthzError("Branch admins can only manage teachers.");
  validate(scope, input);
  // A branch the person is not yet in must be a live one (a stale id of a merged branch is refused before anything is written).
  const held = new Set((await db.select({ b: userBranches.branchId }).from(userBranches).where(eq(userBranches.userId, id))).map((c) => c.b));
  await assertLiveBranches(db, scope, input.branchIds.filter((b) => !held.has(b)));
  const phone = normalizePhone(input.phone);
  if (!phone) throw new UserError("Enter a valid 10-digit mobile number.");
  const email = input.email.trim().toLowerCase() || null;
  await assertContactFree(db, phone, email, id);
  // One transaction: the user row stays locked until the memberships are written too, so a reader that locks the user row (an assistant Confirm checking
  // this person's access) sees the role and the branches from the same commit, never the new role with the old branches.
  await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.update(users).set({ name: input.name.trim(), phone, email, role: input.role, updatedAt: new Date() }).where(eq(users.id, id));
    // Replace memberships only inside the caller scope; memberships elsewhere are preserved.
    const current = await tx.select({ b: userBranches.branchId }).from(userBranches).where(eq(userBranches.userId, id));
    const managed = current.map((c) => c.b).filter((b) => inScope(scope, b));
    const toRemove = managed.filter((b) => !input.branchIds.includes(b));
    const toAdd = input.branchIds.filter((b) => !current.some((c) => c.b === b));
    if (toRemove.length) await tx.delete(userBranches).where(and(eq(userBranches.userId, id), inArray(userBranches.branchId, toRemove)));
    if (toAdd.length) await tx.insert(userBranches).values(toAdd.map((branchId) => ({ userId: id, branchId })));
    await audit(tx, { userId: scope.userId, userName: scope.userName, branchId: input.branchIds[0], action: "staff.update", entity: "user", entityId: id, ip });
  });
}

export async function setStaffActive(db: DB, scope: Scope, id: string, active: boolean, ip = "") {
  if (id === scope.userId) throw new UserError("You cannot deactivate your own account.");
  const target = await getStaff(db, scope, id);
  if (!target) throw new UserError("Staff member not found.");
  if (!scope.all && target.role !== "teacher") throw new AuthzError("Branch admins can only manage teachers.");
  await db
    .update(users)
    .set(active ? { active, updatedAt: new Date() } : { active, updatedAt: new Date(), sessionVersion: sql`${users.sessionVersion} + 1` })
    .where(eq(users.id, id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: target.branches[0]?.id ?? null, action: active ? "staff.activate" : "staff.deactivate", entity: "user", entityId: id, ip });
}

/** Sets a new password, clears any lockout and signs the person out everywhere. */
export async function resetStaffPassword(db: DB, scope: Scope, id: string, password: string, ip = "") {
  const target = await getStaff(db, scope, id);
  if (!target) throw new UserError("Staff member not found.");
  if (!scope.all && target.role !== "teacher") throw new AuthzError("Branch admins can only manage teachers.");
  checkPassword(password);
  const passwordHash = await bcrypt.hash(password, 10);
  await db
    .update(users)
    .set({ passwordHash, failedLogins: 0, lockedUntil: null, sessionVersion: sql`${users.sessionVersion} + 1`, updatedAt: new Date() })
    .where(eq(users.id, id));
  await clearAccountThrottle(db, id);
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: target.branches[0]?.id ?? null, action: "staff.password_reset", entity: "user", entityId: id, ip });
}
