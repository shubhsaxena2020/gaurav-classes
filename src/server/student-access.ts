import { and, eq, ilike, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batchTeachers, enrolments, students } from "@/db/schema";
import { isUuid } from "./access";
import { likePattern, searchText } from "./paging";
import { branchCond, type Scope } from "./scope";

export type StaffStudent = { id: string; name: string; branchId: string; className: string };

/**
 * A student a staff member may look at: admins any student of their branches; a teacher only a student actively enrolled in a batch they teach.
 * Null (never the row) otherwise, so a guessed id leaks nothing. Students and parents never pass this gate (they use viewerContext).
 */
export async function staffStudent(db: DB, scope: Scope, studentId: string): Promise<StaffStudent | null> {
  if (!isUuid(studentId) || !["super_admin", "branch_admin", "teacher"].includes(scope.role)) return null;
  const [s] = await db
    .select({ id: students.id, name: students.name, branchId: students.branchId, className: students.className })
    .from(students)
    .where(
      and(
        eq(students.id, studentId),
        isNull(students.deletedAt),
        branchCond(scope, students.branchId),
        scope.role === "teacher"
          ? sql`exists (select 1 from ${enrolments} e join ${batchTeachers} bt on bt.batch_id = e.batch_id where e.student_id = ${students.id} and e.status = 'active' and bt.teacher_id = ${scope.userId})`
          : undefined,
      ),
    );
  return s ?? null;
}

/** Up to `limit` students a staff member may look at, by name search: admins in their branches, a teacher those in their own batches. */
export async function searchStaffStudents(db: DB, scope: Scope, q: string, limit = 20): Promise<StaffStudent[]> {
  if (!["super_admin", "branch_admin", "teacher"].includes(scope.role)) return [];
  const { q: text } = searchText(q);
  if (!text) return [];
  return db
    .select({ id: students.id, name: students.name, branchId: students.branchId, className: students.className })
    .from(students)
    .where(
      and(
        isNull(students.deletedAt),
        eq(students.active, true),
        branchCond(scope, students.branchId),
        ilike(students.name, likePattern(text)),
        scope.role === "teacher"
          ? sql`exists (select 1 from ${enrolments} e join ${batchTeachers} bt on bt.batch_id = e.batch_id where e.student_id = ${students.id} and e.status = 'active' and bt.teacher_id = ${scope.userId})`
          : undefined,
      ),
    )
    .orderBy(students.name)
    .limit(Math.min(limit, 50));
}
