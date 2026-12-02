import bcrypt from "bcryptjs";
import type { DB } from "./index";
import { auditLog, branches, userBranches, users } from "./schema";

/** Fictional demo data only. Fixed ids so every serverless instance seeds an identical world. */
export const DEMO_PASSWORD = "Demo@1234";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const DEMO_IDS = {
  geeta: id(101),
  kalyanpur: id(102),
  kakadeo: id(103),
  owner: id(1),
  adminGeeta: id(2),
  adminKalyanpur: id(3),
  teacherMath: id(11),
  teacherPhysics: id(12),
  teacherCommerce: id(13),
  teacherEnglish: id(14),
  student: id(21),
  student2: id(22),
  parent: id(31),
} as const;

export const DEMO_LOGINS = [
  { role: "Super admin", phone: "9000000001", email: "owner@demo.gauravclasses.test", name: "Demo Owner" },
  { role: "Branch admin (Geeta Nagar)", phone: "9000000002", email: "admin.geeta@demo.gauravclasses.test", name: "Demo Admin Geeta" },
  { role: "Branch admin (Kalyanpur)", phone: "9000000003", email: "admin.kalyanpur@demo.gauravclasses.test", name: "Demo Admin Kalyanpur" },
  { role: "Teacher (Geeta Nagar)", phone: "9000000011", email: "teacher.math@demo.gauravclasses.test", name: "Demo Teacher Maths" },
  { role: "Student (Geeta Nagar)", phone: "9000000021", email: "student@demo.gauravclasses.test", name: "Demo Student" },
  { role: "Parent", phone: "9000000031", email: "parent@demo.gauravclasses.test", name: "Demo Parent" },
] as const;

export async function seed(db: DB) {
  const hash = bcrypt.hashSync(DEMO_PASSWORD, 10);
  await db.insert(branches).values([
    { id: DEMO_IDS.geeta, name: "Geeta Nagar", code: "GN", address: "Demo address, Geeta Nagar, Kanpur", phone: "9000000100", receiptPrefix: "GN" },
    { id: DEMO_IDS.kalyanpur, name: "Kalyanpur", code: "KP", address: "Demo address, Kalyanpur, Kanpur", phone: "9000000101", receiptPrefix: "KP" },
    { id: DEMO_IDS.kakadeo, name: "Kakadeo", code: "KD", address: "Demo address, Kakadeo, Kanpur", phone: "9000000102", receiptPrefix: "KD" },
  ]);
  const u = (idv: string, role: typeof users.$inferInsert.role, name: string, phone: string, email: string, locale = "en") => ({
    id: idv, role, name, phone, email, passwordHash: hash, locale,
  });
  await db.insert(users).values([
    u(DEMO_IDS.owner, "super_admin", "Demo Owner", "9000000001", "owner@demo.gauravclasses.test"),
    u(DEMO_IDS.adminGeeta, "branch_admin", "Demo Admin Geeta", "9000000002", "admin.geeta@demo.gauravclasses.test"),
    u(DEMO_IDS.adminKalyanpur, "branch_admin", "Demo Admin Kalyanpur", "9000000003", "admin.kalyanpur@demo.gauravclasses.test"),
    u(DEMO_IDS.teacherMath, "teacher", "Demo Teacher Maths", "9000000011", "teacher.math@demo.gauravclasses.test"),
    u(DEMO_IDS.teacherPhysics, "teacher", "Demo Teacher Physics", "9000000012", "teacher.physics@demo.gauravclasses.test"),
    u(DEMO_IDS.teacherCommerce, "teacher", "Demo Teacher Commerce", "9000000013", "teacher.commerce@demo.gauravclasses.test"),
    u(DEMO_IDS.teacherEnglish, "teacher", "Demo Teacher English", "9000000014", "teacher.english@demo.gauravclasses.test"),
    u(DEMO_IDS.student, "student", "Demo Student", "9000000021", "student@demo.gauravclasses.test", "hi"),
    u(DEMO_IDS.student2, "student", "Demo Student Two", "9000000022", "student2@demo.gauravclasses.test", "hi"),
    u(DEMO_IDS.parent, "parent", "Demo Parent", "9000000031", "parent@demo.gauravclasses.test", "hi"),
  ]);
  const ub = (userId: string, branchId: string) => ({ userId, branchId });
  await db.insert(userBranches).values([
    ub(DEMO_IDS.adminGeeta, DEMO_IDS.geeta),
    ub(DEMO_IDS.adminKalyanpur, DEMO_IDS.kalyanpur),
    ub(DEMO_IDS.teacherMath, DEMO_IDS.geeta),
    ub(DEMO_IDS.teacherPhysics, DEMO_IDS.geeta),
    ub(DEMO_IDS.teacherPhysics, DEMO_IDS.kakadeo),
    ub(DEMO_IDS.teacherCommerce, DEMO_IDS.kalyanpur),
    ub(DEMO_IDS.teacherEnglish, DEMO_IDS.kakadeo),
    ub(DEMO_IDS.student, DEMO_IDS.geeta),
    ub(DEMO_IDS.student2, DEMO_IDS.kalyanpur),
  ]);
  const now = Date.now();
  const ev = (mins: number, userId: string, userName: string, branchId: string | null, action: string, entity: string, entityId: string) => ({
    userId, userName, branchId, action, entity, entityId, details: {}, createdAt: new Date(now - mins * 60_000),
  });
  await db.insert(auditLog).values([
    ev(300, DEMO_IDS.owner, "Demo Owner", DEMO_IDS.geeta, "branch.create", "branch", DEMO_IDS.geeta),
    ev(290, DEMO_IDS.owner, "Demo Owner", DEMO_IDS.kalyanpur, "branch.create", "branch", DEMO_IDS.kalyanpur),
    ev(280, DEMO_IDS.owner, "Demo Owner", DEMO_IDS.kakadeo, "branch.create", "branch", DEMO_IDS.kakadeo),
    ev(240, DEMO_IDS.owner, "Demo Owner", DEMO_IDS.geeta, "staff.create", "user", DEMO_IDS.adminGeeta),
    ev(235, DEMO_IDS.owner, "Demo Owner", DEMO_IDS.kalyanpur, "staff.create", "user", DEMO_IDS.adminKalyanpur),
    ev(120, DEMO_IDS.adminGeeta, "Demo Admin Geeta", DEMO_IDS.geeta, "staff.create", "user", DEMO_IDS.teacherMath),
    ev(110, DEMO_IDS.adminKalyanpur, "Demo Admin Kalyanpur", DEMO_IDS.kalyanpur, "staff.create", "user", DEMO_IDS.teacherCommerce),
  ]);
}
