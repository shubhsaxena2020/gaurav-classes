import { and, asc, eq, isNull } from "drizzle-orm";
import bcrypt from "bcryptjs";
import type { DB } from "@/db";
import { parentLinks, students, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { normalizePhone } from "@/lib/phone";
import { MIN_PASSWORD_LENGTH } from "@/lib/security";
import { isUuid } from "./access";
import { branchCond, type Scope } from "./scope";

export type LinkedParent = { userId: string; name: string; phone: string };

async function visibleStudent(db: DB, scope: Scope, studentId: string) {
  if (!isUuid(studentId)) throw new UserError("Student not found.");
  const [s] = await db.select({ id: students.id, branchId: students.branchId }).from(students).where(and(eq(students.id, studentId), isNull(students.deletedAt), branchCond(scope, students.branchId)));
  if (!s) throw new UserError("Student not found.");
  return s;
}

/** Parent logins linked to a student the caller can see (admins only). */
export async function listParents(db: DB, scope: Scope, studentId: string): Promise<LinkedParent[]> {
  if (scope.role !== "super_admin" && scope.role !== "branch_admin") throw new AuthzError();
  await visibleStudent(db, scope, studentId);
  return db
    .select({ userId: users.id, name: users.name, phone: users.phone })
    .from(parentLinks)
    .innerJoin(users, eq(users.id, parentLinks.parentUserId))
    .where(and(eq(parentLinks.studentId, studentId), isNull(users.deletedAt)))
    .orderBy(asc(users.name));
}

/**
 * Links a parent login to a student. A new parent account is created when the number is unused; an existing parent
 * account (same number) is simply linked too, which is how one parent gets several children. The number of an account
 * of any other kind is refused.
 */
export async function linkParent(db: DB, scope: Scope, studentId: string, input: { name: string; phone: string; password: string }, ip = "") {
  if (scope.role !== "super_admin" && scope.role !== "branch_admin") throw new AuthzError();
  const st = await visibleStudent(db, scope, studentId);
  const phone = normalizePhone(input.phone);
  if (!phone) throw new UserError("Enter a valid 10-digit mobile number.");
  const [existing] = await db.select().from(users).where(and(eq(users.phone, phone), isNull(users.deletedAt)));
  let parentId: string;
  if (existing) {
    if (existing.role !== "parent") throw new UserError("That mobile number already belongs to another kind of account.");
    parentId = existing.id;
  } else {
    const name = input.name.trim();
    if (name.length < 2) throw new UserError("Enter the parent's name.");
    if (input.password.length < MIN_PASSWORD_LENGTH) throw new UserError(`The first password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    const [u] = await db.insert(users).values({ role: "parent", name: name.slice(0, 120), phone, passwordHash: bcrypt.hashSync(input.password, 10), locale: "hi" }).returning({ id: users.id });
    parentId = u.id;
  }
  const [row] = await db.insert(parentLinks).values({ parentUserId: parentId, studentId: st.id, branchId: st.branchId }).onConflictDoNothing().returning();
  if (!row) throw new UserError("That parent is already linked to this student.");
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: st.branchId, action: "parent.link", entity: "student", entityId: st.id, details: { parentUserId: parentId, created: !existing }, ip });
  return { parentId, created: !existing };
}

export async function unlinkParent(db: DB, scope: Scope, studentId: string, parentUserId: string, ip = "") {
  if (scope.role !== "super_admin" && scope.role !== "branch_admin") throw new AuthzError();
  const st = await visibleStudent(db, scope, studentId);
  if (!isUuid(parentUserId)) throw new UserError("Parent not found.");
  await db.delete(parentLinks).where(and(eq(parentLinks.studentId, st.id), eq(parentLinks.parentUserId, parentUserId)));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: st.branchId, action: "parent.unlink", entity: "student", entityId: st.id, details: { parentUserId }, ip });
}
