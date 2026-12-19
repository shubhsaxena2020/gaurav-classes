import { and, eq, isNull, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import type { DB } from "@/db";
import { students, userBranches, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { clearAccountThrottle } from "./auth-core";
import { AuthzError, UserError } from "@/lib/errors";
import { MIN_PASSWORD_LENGTH } from "@/lib/security";
import { isUuid } from "./access";
import { branchCond, type Scope } from "./scope";

function adminOnly(scope: Scope) {
  if (scope.role !== "super_admin" && scope.role !== "branch_admin") throw new AuthzError();
}

async function visibleStudent(db: DB, scope: Scope, studentId: string) {
  if (!isUuid(studentId)) throw new UserError("Student not found.");
  const [s] = await db
    .select({ id: students.id, branchId: students.branchId, phone: students.phone, name: students.name, userId: students.userId, active: students.active })
    .from(students)
    .where(and(eq(students.id, studentId), isNull(students.deletedAt), branchCond(scope, students.branchId)));
  if (!s) throw new UserError("Student not found.");
  return s;
}

export type StudentLoginInfo = { hasLogin: boolean; phone: string; active: boolean; locked: boolean };

/** Whether the student has a login (admins only). The sign-in mobile number is always the student's own number. */
export async function getStudentLogin(db: DB, scope: Scope, studentId: string): Promise<StudentLoginInfo> {
  adminOnly(scope);
  const s = await visibleStudent(db, scope, studentId);
  if (!s.userId) return { hasLogin: false, phone: s.phone, active: false, locked: false };
  const [u] = await db.select({ phone: users.phone, active: users.active, lockedUntil: users.lockedUntil }).from(users).where(and(eq(users.id, s.userId), isNull(users.deletedAt)));
  if (!u) return { hasLogin: false, phone: s.phone, active: false, locked: false };
  return { hasLogin: true, phone: u.phone, active: u.active, locked: !!u.lockedUntil && u.lockedUntil.getTime() > Date.now() };
}

function checkPassword(pw: string) {
  if (pw.length < MIN_PASSWORD_LENGTH) throw new UserError(`The password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
}

/** Creates the student's sign-in (mobile number = the student's number). Refused if the number is used by any other account. */
export async function issueStudentLogin(db: DB, scope: Scope, studentId: string, password: string, ip = "") {
  adminOnly(scope);
  checkPassword(password);
  const passwordHash = await bcrypt.hash(password, 10);
  return db.transaction(async (tx) => {
    const t = tx as unknown as DB;
    const [s] = await tx
      .select({ id: students.id, branchId: students.branchId, phone: students.phone, name: students.name, userId: students.userId })
      .from(students)
      .where(and(eq(students.id, studentId), isNull(students.deletedAt), branchCond(scope, students.branchId)))
      .for("update");
    if (!s) throw new UserError("Student not found.");
    if (s.userId) throw new UserError("This student already has a login. Use reset password instead.");
    const [clash] = await tx.select({ id: users.id }).from(users).where(and(eq(users.phone, s.phone), isNull(users.deletedAt)));
    if (clash) throw new UserError("That mobile number already belongs to another account, so a student login cannot use it.");
    const [u] = await tx.insert(users).values({ role: "student", name: s.name, phone: s.phone, passwordHash }).returning({ id: users.id });
    await tx.insert(userBranches).values({ userId: u.id, branchId: s.branchId });
    await tx.update(students).set({ userId: u.id, updatedAt: new Date() }).where(eq(students.id, s.id));
    await audit(t, { userId: scope.userId, userName: scope.userName, branchId: s.branchId, action: "student.login_issue", entity: "student", entityId: s.id, details: { userId: u.id }, ip });
    return { userId: u.id, phone: s.phone };
  });
}

/** New password for the student's login: clears any lockout and signs the student out everywhere. */
export async function resetStudentPassword(db: DB, scope: Scope, studentId: string, password: string, ip = "") {
  adminOnly(scope);
  const s = await visibleStudent(db, scope, studentId);
  if (!s.userId) throw new UserError("This student has no login yet.");
  checkPassword(password);
  const passwordHash = await bcrypt.hash(password, 10);
  await db
    .update(users)
    .set({ passwordHash, failedLogins: 0, lockedUntil: null, sessionVersion: sql`${users.sessionVersion} + 1`, updatedAt: new Date() })
    .where(eq(users.id, s.userId));
  await clearAccountThrottle(db, s.userId);
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: s.branchId, action: "student.password_reset", entity: "student", entityId: s.id, ip });
}
