import { and, asc, between, desc, eq, isNull, lte, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { attendanceMarks, attendanceSessions, enrolments, students } from "@/db/schema";
import { audit } from "@/lib/audit";
import { LOW_ATTENDANCE_PERCENT } from "@/lib/attendance-rules";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, todayIST, isRealDate } from "@/lib/money";
import { studentContext, workableBatch, workableBatches, type BatchLite } from "./access";
import { attendanceBlock, completeOccurrences } from "./occurrences";
import type { Scope } from "./scope";

export type AttendanceStatus = "present" | "absent" | "late";
/** Below this monthly percentage a student is flagged (SPEC: drop below 75%). */
export { LOW_ATTENDANCE_PERCENT };
/** Teachers can correct a sheet for this many days back; admins have no limit. */
export const TEACHER_EDIT_DAYS = 7;

const isDate = isRealDate;
const isMonth = (s: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

/** Late counts as attended. Null when there were no classes to attend. */
export function attendancePercent(present: number, late: number, absent: number): number | null {
  const total = present + late + absent;
  if (!total) return null;
  return Math.round(((present + late) / total) * 1000) / 10;
}

export const monthOf = (isoDate: string) => isoDate.slice(0, 7);
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

async function requireBatch(db: DB, scope: Scope, batchId: string): Promise<BatchLite> {
  const b = await workableBatch(db, scope, batchId);
  if (!b) throw new AuthzError("You can only mark attendance for batches you teach.");
  return b;
}

export type SheetRow = { studentId: string; name: string; phone: string; status: AttendanceStatus };

async function roster(db: DB, batchId: string, date: string) {
  return db
    .select({ studentId: students.id, name: students.name, phone: students.phone })
    .from(enrolments)
    .innerJoin(students, eq(students.id, enrolments.studentId))
    .where(and(eq(enrolments.batchId, batchId), eq(enrolments.status, "active"), lte(enrolments.joinedOn, date), eq(students.active, true), isNull(students.deletedAt)))
    .orderBy(asc(students.name));
}

/** The marking sheet for a batch and date: everyone defaults to present, saved marks override. */
export async function getSheet(db: DB, scope: Scope, batchId: string, date: string) {
  const batch = await requireBatch(db, scope, batchId);
  if (!isDate(date)) throw new UserError("Pick a valid date.");
  const people = await roster(db, batchId, date);
  const [session] = await db.select().from(attendanceSessions).where(and(eq(attendanceSessions.batchId, batchId), eq(attendanceSessions.sessionDate, date)));
  const marks = session ? await db.select({ studentId: attendanceMarks.studentId, status: attendanceMarks.status }).from(attendanceMarks).where(eq(attendanceMarks.sessionId, session.id)) : [];
  const byStudent = new Map(marks.map((m) => [m.studentId, m.status]));
  const rows: SheetRow[] = people.map((p) => ({ ...p, status: byStudent.get(p.studentId) ?? "present" }));
  // A cancelled (or moved-away) class has no sheet: the page shows this message instead of the roster.
  const blocked = session ? null : await attendanceBlock(db, batchId, date);
  return { batch, date, saved: !!session, markedByName: session?.markedByName ?? "", rows: blocked ? [] : rows, blocked };
}

/**
 * Saves a sheet in one transaction. Everyone on the roster gets a mark: ids in `absentIds`/`lateIds` are marked
 * so, the rest present. Saving again for the same batch and date replaces the earlier sheet.
 */
export async function saveSheet(db: DB, scope: Scope, batchId: string, date: string, input: { absentIds: string[]; lateIds: string[] }, ip = "") {
  const batch = await requireBatch(db, scope, batchId);
  if (!isDate(date)) throw new UserError("Pick a valid date.");
  const today = todayIST();
  if (date > today) throw new UserError("Attendance cannot be marked for a future date.");
  if (scope.role === "teacher" && date < addDays(today, -TEACHER_EDIT_DAYS)) throw new AuthzError(`Teachers can mark or correct attendance only for the last ${TEACHER_EDIT_DAYS} days. Ask an admin.`);
  const blocked = await attendanceBlock(db, batchId, date);
  if (blocked) throw new UserError(blocked);
  const people = await roster(db, batchId, date);
  if (!people.length) throw new UserError("No active students in this batch on that date.");
  const ids = new Set(people.map((p) => p.studentId));
  const absent = new Set(input.absentIds);
  const late = new Set(input.lateIds);
  for (const id of [...absent, ...late]) if (!ids.has(id)) throw new UserError("A marked student is not in this batch.");
  for (const id of absent) if (late.has(id)) throw new UserError("A student cannot be both absent and late.");
  const sessionId = await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    const [session] = await tx
      .insert(attendanceSessions)
      .values({ branchId: batch.branchId, batchId, sessionDate: date, markedBy: scope.userId, markedByName: scope.userName })
      .onConflictDoUpdate({ target: [attendanceSessions.batchId, attendanceSessions.sessionDate], set: { markedBy: scope.userId, markedByName: scope.userName, updatedAt: new Date() } })
      .returning({ id: attendanceSessions.id });
    await tx.delete(attendanceMarks).where(eq(attendanceMarks.sessionId, session.id));
    await tx.insert(attendanceMarks).values(
      people.map((p) => ({ sessionId: session.id, studentId: p.studentId, branchId: batch.branchId, status: (absent.has(p.studentId) ? "absent" : late.has(p.studentId) ? "late" : "present") as AttendanceStatus })),
    );
    await completeOccurrences(tx, batchId, date);
    return session.id;
  });
  const counts = { present: people.length - absent.size - late.size, absent: absent.size, late: late.size };
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: "attendance.save", entity: "attendance_session", entityId: sessionId, details: { batchId, date, ...counts }, ip });
  return { sessionId, ...counts };
}

export type MonthRow = { studentId: string; name: string; present: number; late: number; absent: number; total: number; percent: number | null; low: boolean };

/** Monthly attendance per student for one batch. Percentages come from the saved marks, not from a stored total. */
export async function monthlyReport(db: DB, scope: Scope, batchId: string, month: string) {
  const batch = await requireBatch(db, scope, batchId);
  if (!isMonth(month)) throw new UserError("Pick a valid month.");
  const { from, to } = monthRange(month);
  const rows = await db
    .select({
      studentId: students.id,
      name: students.name,
      present: sql<number>`count(*) filter (where ${attendanceMarks.status} = 'present')::int`,
      late: sql<number>`count(*) filter (where ${attendanceMarks.status} = 'late')::int`,
      absent: sql<number>`count(*) filter (where ${attendanceMarks.status} = 'absent')::int`,
    })
    .from(attendanceSessions)
    .innerJoin(attendanceMarks, eq(attendanceMarks.sessionId, attendanceSessions.id))
    .innerJoin(students, eq(students.id, attendanceMarks.studentId))
    .where(and(eq(attendanceSessions.batchId, batchId), between(attendanceSessions.sessionDate, from, to)))
    .groupBy(students.id, students.name)
    .orderBy(asc(students.name));
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(attendanceSessions)
    .where(and(eq(attendanceSessions.batchId, batchId), between(attendanceSessions.sessionDate, from, to)));
  const out: MonthRow[] = rows.map((r) => {
    const percent = attendancePercent(r.present, r.late, r.absent);
    return { ...r, total: r.present + r.late + r.absent, percent, low: percent !== null && percent < LOW_ATTENDANCE_PERCENT };
  });
  return { batch, month, sessions: n, rows: out, lowCount: out.filter((r) => r.low).length };
}

/** For the attendance landing page: each batch the caller can mark, whether today is marked, and this month's low-attendance count. */
export async function attendanceOverview(db: DB, scope: Scope, today = todayIST()) {
  const list = await workableBatches(db, scope);
  const out: { batch: BatchLite; markedToday: boolean; lowCount: number; sessions: number }[] = [];
  for (const b of list) {
    const [s] = await db.select({ id: attendanceSessions.id }).from(attendanceSessions).where(and(eq(attendanceSessions.batchId, b.id), eq(attendanceSessions.sessionDate, today)));
    const rep = await monthlyReport(db, scope, b.id, monthOf(today));
    out.push({ batch: b, markedToday: !!s, lowCount: rep.lowCount, sessions: rep.sessions });
  }
  return out;
}

/** Attendance per batch for a month for one student (the caller has already authorised who that student is). */
export async function attendanceByStudent(db: DB, studentId: string, month: string) {
  if (!isMonth(month)) return [];
  const { from, to } = monthRange(month);
  const rows = await db
    .select({
      batchId: attendanceSessions.batchId,
      present: sql<number>`count(*) filter (where ${attendanceMarks.status} = 'present')::int`,
      late: sql<number>`count(*) filter (where ${attendanceMarks.status} = 'late')::int`,
      absent: sql<number>`count(*) filter (where ${attendanceMarks.status} = 'absent')::int`,
    })
    .from(attendanceMarks)
    .innerJoin(attendanceSessions, eq(attendanceSessions.id, attendanceMarks.sessionId))
    .where(and(eq(attendanceMarks.studentId, studentId), between(attendanceSessions.sessionDate, from, to)))
    .groupBy(attendanceSessions.batchId);
  return rows.map((r) => ({ ...r, percent: attendancePercent(r.present, r.late, r.absent) }));
}

/** A student's own attendance per batch for a month (their own rows only). */
export async function myAttendance(db: DB, userId: string, month: string) {
  const ctx = await studentContext(db, userId);
  return ctx ? attendanceByStudent(db, ctx.studentId, month) : [];
}

/** The latest marked days for one student, newest first, with the batch they belong to. */
export async function recentMarks(db: DB, studentId: string, limit = 14) {
  return db
    .select({ date: attendanceSessions.sessionDate, batchId: attendanceSessions.batchId, status: attendanceMarks.status })
    .from(attendanceMarks)
    .innerJoin(attendanceSessions, eq(attendanceSessions.id, attendanceMarks.sessionId))
    .where(eq(attendanceMarks.studentId, studentId))
    .orderBy(desc(attendanceSessions.sessionDate))
    .limit(limit);
}
