import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, batchTeachers, branches, enrolments, storeBills, parentLinks, programmes, students } from "@/db/schema";
import { branchCond, type Scope } from "./scope";

export const isUuid = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

export type BatchLite = { id: string; branchId: string; branchName: string; name: string; programmeName: string; active: boolean };

const STAFF = ["super_admin", "branch_admin", "teacher"];

const batchSelect = {
  id: batches.id,
  branchId: batches.branchId,
  branchName: branches.name,
  name: batches.name,
  programmeName: programmes.name,
  active: batches.active,
};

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
      and(
        isNull(batches.deletedAt),
        onlyId ? eq(batches.id, onlyId) : undefined,
        branchCond(scope, batches.branchId),
        scope.role === "teacher" ? sql`exists (select 1 from ${batchTeachers} bt where bt.batch_id = ${batches.id} and bt.teacher_id = ${scope.userId})` : undefined,
      ),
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
    .select({ id: students.id, branchId: students.branchId, name: students.name, phone: students.phone })
    .from(students)
    .where(and(studentWhere, eq(students.active, true), isNull(students.deletedAt)));
  if (!s) return null;
  const rows = await db
    .select({ batchId: enrolments.batchId })
    .from(enrolments)
    .innerJoin(batches, eq(batches.id, enrolments.batchId))
    .where(and(eq(enrolments.studentId, s.id), eq(enrolments.status, "active"), isNull(batches.deletedAt)));
  const sold = await db.select({ lines: storeBills.lines }).from(storeBills).where(and(
    eq(storeBills.studentId, s.id), eq(storeBills.branchId, s.branchId), isNull(storeBills.reversedOn), eq(storeBills.paid, storeBills.total),
  ));
  const courses = new Set(rows.map((r) => r.batchId));
  const series = new Set<string>();
  for (const { lines } of sold) for (const l of lines) {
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

/** The context of a student by id. Only for callers that already proved access some other way (staffStudent for staff); family logins use viewerContext. */
export async function studentContextById(db: DB, studentId: string): Promise<StudentContext | null> {
  return isUuid(studentId) ? contextOf(db, eq(students.id, studentId)) : null;
}
