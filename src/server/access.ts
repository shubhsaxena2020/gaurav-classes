import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, batchTeachers, branches, enrolments, storeBills, parentLinks, programmes, students } from "@/db/schema";
import { branchCond, type Scope } from "./scope";

export const isUuid = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

export type BatchLite = { id: string; branchId: string; branchName: string; name: string; programmeName: string; active: boolean };

const STAFF = ["super_admin", "branch_admin", "teacher"];

export const batchSelect = {
  id: batches.id,
  branchId: batches.branchId,
  branchName: branches.name,
  name: batches.name,
  programmeName: programmes.name,
  active: batches.active,
};

export function workableBatchFilter(scope: Scope) {
  if (!STAFF.includes(scope.role)) return sql`false`;
  return and(
    isNull(batches.deletedAt),
    branchCond(scope, batches.branchId),
    scope.role === "teacher" ? sql`exists (select 1 from ${batchTeachers} bt where bt.batch_id = ${batches.id} and bt.teacher_id = ${scope.userId})` : undefined,
  );
}

/**
 * Batches the caller may work with. Admins: every batch in their branches. Teachers: only batches they are
 * assigned to (batch_teachers), which is stricter than the branch scope. Students and parents: none.
 */
export async function workableBatches(db: DB, scope: Scope, onlyId?: string): Promise<BatchLite[]> {
  if (!STAFF.includes(scope.role)) return [];
  return db
    .select(batchSelect)
    .from(batches)
    .innerJoin(branches, eq(branches.id, batches.branchId))
    .innerJoin(programmes, eq(programmes.id, batches.programmeId))
    .where(
      and(workableBatchFilter(scope), onlyId ? eq(batches.id, onlyId) : undefined),
    )
    .orderBy(asc(branches.name), asc(batches.name));
}

/** Null (never the row) when the batch is outside the caller's reach. */
export async function workableBatch(db: DB, scope: Scope, batchId: string): Promise<BatchLite | null> {
  if (!isUuid(batchId)) return null;
  return (await workableBatches(db, scope, batchId))[0] ?? null;
}

export type StudentContext = { studentId: string; branchId: string; name: string; phone: string; batchIds: string[]; testBatchIds?: string[] };

async function contextOf(db: DB, studentWhere: ReturnType<typeof and>): Promise<StudentContext | null> {
  const [s] = await db
    .select({
      id: students.id, branchId: students.branchId, name: students.name, phone: students.phone,
      enrolled: sql<string[]>`array(select e.batch_id from ${enrolments} e join ${batches} b on b.id=e.batch_id
        where e.student_id=${students.id} and e.status='active' and b.deleted_at is null)`,
      sold: sql<(typeof storeBills.$inferSelect.lines)[]>`coalesce((select json_agg(b.lines) from ${storeBills} b
        where b.student_id=${students.id} and b.branch_id=${students.branchId} and b.reversed_on is null and b.paid=b.total), '[]')`,
    })
    .from(students)
    .where(and(studentWhere, eq(students.active, true), isNull(students.deletedAt))).limit(1);
  if (!s) return null;
  const courses = new Set(s.enrolled);
  const series = new Set<string>();
  for (const lines of s.sold) for (const l of lines) {
    if (l.batchId) (l.testsOnly ? series : courses).add(l.batchId);
  }
  return { studentId: s.id, branchId: s.branchId, name: s.name, phone: s.phone, batchIds: [...courses], testBatchIds: [...series] };
}

/** The learner behind a student login, with the batches they are actively enrolled in. Null for any other role. */
export async function studentContext(db: DB, userId: string): Promise<StudentContext | null> {
  return contextOf(db, eq(students.userId, userId));
}

export type Child = { studentId: string; name: string; className: string; branchId: string; branchName: string };

/** The students a parent login is linked to (active ones only), oldest link first. */
export async function parentChildren(db: DB, parentUserId: string): Promise<Child[]> {
  return db
    .select({ studentId: students.id, name: students.name, className: students.className, branchId: students.branchId, branchName: branches.name })
    .from(parentLinks)
    .innerJoin(students, eq(students.id, parentLinks.studentId))
    .innerJoin(branches, eq(branches.id, students.branchId))
    .where(and(eq(parentLinks.parentUserId, parentUserId), eq(students.active, true), isNull(students.deletedAt)))
    .orderBy(asc(parentLinks.createdAt), asc(students.name));
}

/**
 * The single gate for the student and parent screens. A student always gets themselves; a parent gets the chosen child
 * only if that child is linked to them (the first linked child when none is chosen). Anything else is null.
 */
export async function viewerContext(db: DB, user: { id: string; role: string }, childId?: string | null): Promise<StudentContext | null> {
  if (user.role === "student") return studentContext(db, user.id);
  if (user.role !== "parent") return null;
  const kids = await parentChildren(db, user.id);
  const pick = childId && isUuid(childId) ? kids.find((k) => k.studentId === childId) : kids[0];
  return pick ? contextOf(db, eq(students.id, pick.studentId)) : null;
}

/** Resolve the switcher and its selected student together. Never trust a remembered child without a current link. */
export async function familyViewer(db: DB, user: { id: string; role: string }, remembered?: string) {
  const kids = user.role === "parent" ? await parentChildren(db, user.id) : [];
  if (user.role !== "parent") return { kids, ctx: await viewerContext(db, user) };
  const pick = kids.find(k => k.studentId === remembered) ?? kids[0];
  const ctx = pick ? await contextOf(db, and(eq(students.id, pick.studentId),
    sql`exists (select from ${parentLinks} p where p.parent_user_id=${user.id} and p.student_id=${students.id})`)) : null;
  return { kids, ctx };
}

/** The context of a student by id. Only for callers that already proved access some other way (staffStudent for staff); family logins use viewerContext. */
export async function studentContextById(db: DB, studentId: string): Promise<StudentContext | null> {
  return isUuid(studentId) ? contextOf(db, eq(students.id, studentId)) : null;
}
