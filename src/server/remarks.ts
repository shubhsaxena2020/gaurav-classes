import { and, desc, eq, ilike, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { students, teacherRemarks } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { noNul } from "@/lib/utils";
import { isUuid, type StudentContext } from "./access";
import { afterCursor, decodeCursor, finishPage, likePattern, MAX_EXPORT_PAGE, searchText, type Page } from "./paging";
import { branchCond, type Scope } from "./scope";
import { staffStudent } from "./student-access";

export type Remark = { id: string; studentId: string; studentName: string; teacherName: string; mine: boolean; body: string; createdAt: Date; editedAt: Date | null };

/** A teacher adds a short remark about a student of one of their batches. Admins read remarks; they do not write them in the teacher's name. */
export async function addRemark(db: DB, scope: Scope, input: { studentId: string; body: string }, ip = "") {
  if (scope.role !== "teacher") throw new AuthzError("Only teachers add remarks.");
  const body = noNul(input.body).trim();
  if (body.length < 3) throw new UserError("Write a short remark.");
  if (body.length > 500) throw new UserError("Keep the remark under 500 characters.");
  const s = await staffStudent(db, scope, input.studentId);
  if (!s) throw new AuthzError("You can add remarks only for students of your batches.");
  const [row] = await db.insert(teacherRemarks).values({ branchId: s.branchId, studentId: s.id, teacherId: scope.userId, teacherName: scope.userName, body }).returning({ id: teacherRemarks.id });
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: s.branchId, action: "remark.add", entity: "teacher_remark", entityId: row.id, details: { studentId: s.id, length: body.length }, ip });
  return row;
}

/**
 * The author edits their own remark (nobody else: an admin may read and remove a remark but never rewrites a teacher's words). The remark keeps its place
 * in the timeline and shows "edited"; the audit log records who edited it and when, with the length before and after, never the text.
 */
export async function editRemark(db: DB, scope: Scope, input: { id: string; body: string }, ip = "") {
  if (scope.role !== "teacher") throw new AuthzError("Only the teacher who wrote a remark can edit it.");
  if (!isUuid(input.id)) throw new UserError("Remark not found.");
  const body = noNul(input.body).trim();
  if (body.length < 3) throw new UserError("Write a short remark.");
  if (body.length > 500) throw new UserError("Keep the remark under 500 characters.");
  const [r] = await db.select().from(teacherRemarks).where(and(eq(teacherRemarks.id, input.id), isNull(teacherRemarks.deletedAt), branchCond(scope, teacherRemarks.branchId)));
  if (!r) throw new UserError("Remark not found.");
  if (r.teacherId !== scope.userId) throw new AuthzError("You can edit only your own remarks.");
  // The teacher must still teach the student (a batch change since writing it takes the student out of reach).
  if (!(await staffStudent(db, scope, r.studentId))) throw new AuthzError("You can edit remarks only for students of your batches.");
  if (body === r.body) return { changed: false };
  await db.update(teacherRemarks).set({ body, editedAt: new Date() }).where(eq(teacherRemarks.id, r.id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: r.branchId, action: "remark.edit", entity: "teacher_remark", entityId: r.id, details: { studentId: r.studentId, lengthBefore: r.body.length, lengthAfter: body.length }, ip });
  return { changed: true };
}

/** The author removes their own remark; a branch admin can remove any remark of their branch. */
export async function removeRemark(db: DB, scope: Scope, id: string, ip = "") {
  if (!isUuid(id)) throw new UserError("Remark not found.");
  const [r] = await db.select().from(teacherRemarks).where(and(eq(teacherRemarks.id, id), isNull(teacherRemarks.deletedAt), branchCond(scope, teacherRemarks.branchId)));
  if (!r) throw new UserError("Remark not found.");
  const ok = scope.role === "super_admin" || scope.role === "branch_admin" || (scope.role === "teacher" && r.teacherId === scope.userId);
  if (!ok) throw new AuthzError("You can remove only your own remarks.");
  await db.update(teacherRemarks).set({ deletedAt: new Date() }).where(eq(teacherRemarks.id, id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: r.branchId, action: "remark.remove", entity: "teacher_remark", entityId: id, ip });
}

const rowOf = (scope: Scope) => (r: { r: typeof teacherRemarks.$inferSelect; studentName: string }): Remark => ({ id: r.r.id, studentId: r.r.studentId, studentName: r.studentName, teacherName: r.r.teacherName, mine: r.r.teacherId === scope.userId, body: r.r.body, createdAt: r.r.createdAt, editedAt: r.r.editedAt });

/**
 * Remarks staff may read. A teacher: only the ones they wrote. Admins: every remark of their branches. Newest first, keyset-paged, with a student-name search.
 * Pass `studentId` to see one student's timeline (the student must pass staffStudent).
 */
export async function listRemarks(db: DB, scope: Scope, opts: { studentId?: string; q?: string; cursor?: string | null; size?: number } = {}): Promise<Page<Remark>> {
  const size = Math.max(1, Math.min(MAX_EXPORT_PAGE, opts.size ?? 25));
  if (opts.studentId && !(await staffStudent(db, scope, opts.studentId))) return { rows: [], next: null, size };
  const { q } = searchText(opts.q);
  const t = teacherRemarks;
  const rows = await db
    .select({ r: t, studentName: students.name })
    .from(t)
    .innerJoin(students, eq(students.id, t.studentId))
    .where(
      and(
        isNull(t.deletedAt),
        branchCond(scope, t.branchId),
        scope.role === "teacher" ? eq(t.teacherId, scope.userId) : undefined,
        scope.role === "student" || scope.role === "parent" ? sql`false` : undefined,
        opts.studentId ? eq(t.studentId, opts.studentId) : undefined,
        q ? ilike(students.name, likePattern(q)) : undefined,
        afterCursor([sql`${t.createdAt}`, sql`${t.id}`], decodeCursor(opts.cursor, 2), "desc", ["timestamptz", "uuid"]),
      ),
    )
    .orderBy(desc(t.createdAt), desc(t.id))
    .limit(size + 1);
  const page = finishPage(rows, size, (x) => [x.r.createdAt.toISOString(), x.r.id]);
  return { ...page, rows: page.rows.map(rowOf(scope)) };
}

/** What a parent sees about their child: every remark from every teacher. A student login gets nothing (remarks are not shown to the student). */
export async function familyRemarks(db: DB, ctx: StudentContext, role: "student" | "parent", limit: number | "all" = 30): Promise<Remark[]> {
  if (role !== "parent") return [];
  const rows = await db
    .select({ r: teacherRemarks, studentName: students.name })
    .from(teacherRemarks)
    .innerJoin(students, eq(students.id, teacherRemarks.studentId))
    .where(and(eq(teacherRemarks.studentId, ctx.studentId), isNull(teacherRemarks.deletedAt)))
    .orderBy(desc(teacherRemarks.createdAt), desc(teacherRemarks.id))
    .limit(limit === "all" ? 2147483647 : Math.min(limit, 50));
  return rows.map((x) => ({ id: x.r.id, studentId: x.r.studentId, studentName: x.studentName, teacherName: x.r.teacherName, mine: false, body: x.r.body, createdAt: x.r.createdAt, editedAt: x.r.editedAt }));
}
