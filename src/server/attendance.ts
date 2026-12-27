import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { DB } from "@/db";
import { attendanceExceptions, attendanceMonthly, attendancePremarks, attendanceSheets, students, timetableOccurrences } from "@/db/schema";
import { savedMember, sheetMembers } from "./live-members";
import { audit } from "@/lib/audit";
import { ATTENDANCE_CODES, LOW_ATTENDANCE_PERCENT, attendancePercent, type AttendanceCode } from "@/lib/attendance-rules";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, todayIST, isRealDate } from "@/lib/money";
import { studentContext, workableBatch, workableBatches, type BatchLite } from "./access";
import { completeOccurrence, ensureOccurrences, LIVE_STATUSES, notLiveMessage } from "./occurrences";
import type { Scope } from "./scope";

/**
 * Session-level attendance (phase D). A sheet belongs to one timetable occurrence. Only students who were not simply present are stored
 * (attendance_exceptions); the monthly summary (attendance_monthly) is rebuilt for the batch and month inside the transaction that saves a sheet.
 *
 * The percentage rule, in one place (docs/PHASE-D.md):
 *   denominator = countable classes the student was on the roster for = sheets with `counts` that exist. Cancelled and moved-away classes have no sheet,
 *                 so they never enter it; extra classes enter it unless they were created with "counts toward attendance" off.
 *   attended    = present + late + leave + medical (leave and medical are excused, so they do not lower the percentage).
 *   percent     = attended / denominator = (classes - absent) / classes.
 */
export type AttendanceStatus = AttendanceCode;
export { ATTENDANCE_CODES, attendancePercent, LOW_ATTENDANCE_PERCENT };
/** Teachers can correct a sheet for this many days back; admins have no limit. */
export const TEACHER_EDIT_DAYS = 7;

const isDate = isRealDate;
const isMonth = (s: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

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

export type SheetRow = { studentId: string; name: string; phone: string; status: AttendanceCode };
/** One class of the batch on the chosen date, as offered in the class picker. */
export type DayClass = { id: string; startMin: number; endMin: number; subject: string; status: (typeof timetableOccurrences.$inferSelect)["status"]; live: boolean; marked: boolean };

async function roster(db: DB, batchId: string, date: string, occurrenceId: string | null) {
  return db
    .select({ studentId: students.id, name: students.name, phone: students.phone,
      purchaseOnly: sql<boolean>`not exists (select from enrolments en where en.student_id = ${students.id}
        and en.batch_id = ${batchId} and en.status = 'active' and en.joined_on <= ${date})` })
    .from(students)
    .where(and(eq(students.active, true), isNull(students.deletedAt),
      sql`(${students.id}, ${students.branchId}) in ${sheetMembers(sql`${batchId}::uuid`, sql`${date}::date`, sql`${occurrenceId}::uuid`)}`))
    .orderBy(asc(students.name));
}

type Target = { occurrenceId: string | null; counts: boolean; blocked: string | null; classes: DayClass[] };

/**
 * Which class a sheet is for. The classes of that batch and date come from the occurrences (generated on demand). With none at all (a batch with
 * no timetable that day) the sheet is unscheduled and counts like any class. With some but none live (all cancelled or moved away) there is no sheet.
 * Without an explicit class the first live one that has no sheet yet is chosen, else the first live one.
 */
async function resolveTarget(db: DB, batchId: string, date: string, wanted?: string | null): Promise<Target> {
  await ensureOccurrences(db, { from: date, to: date, batchIds: [batchId] });
  const occs = await db
    .select({ id: timetableOccurrences.id, startMin: timetableOccurrences.startMin, endMin: timetableOccurrences.endMin, subject: timetableOccurrences.subject, status: timetableOccurrences.status, counts: timetableOccurrences.countsForAttendance })
    .from(timetableOccurrences)
    .where(and(eq(timetableOccurrences.batchId, batchId), eq(timetableOccurrences.date, date)))
    .orderBy(asc(timetableOccurrences.startMin), asc(timetableOccurrences.id));
  if (!occs.length) {
    if (wanted) throw new UserError("That class is not on this date.");
    return { occurrenceId: null, counts: true, blocked: null, classes: [] };
  }
  const sheets = await db.select({ occurrenceId: attendanceSheets.occurrenceId }).from(attendanceSheets).where(and(eq(attendanceSheets.batchId, batchId), eq(attendanceSheets.sheetDate, date)));
  const marked = new Set(sheets.map((s) => s.occurrenceId));
  const live = (st: string) => (LIVE_STATUSES as readonly string[]).includes(st);
  const classes: DayClass[] = occs.map((o) => ({ id: o.id, startMin: o.startMin, endMin: o.endMin, subject: o.subject, status: o.status, live: live(o.status), marked: marked.has(o.id) }));
  const liveOnes = occs.filter((o) => live(o.status));
  // A sheet saved before phase D with no class attached belongs to the first live class of the day.
  if (marked.has(null) && liveOnes.length) classes.find((c) => c.id === liveOnes[0].id)!.marked = true;
  let pick = wanted ? occs.find((o) => o.id === wanted) : undefined;
  if (wanted && !pick) throw new UserError("That class is not on this date.");
  if (!pick) pick = liveOnes.find((o) => !classes.find((c) => c.id === o.id)!.marked) ?? liveOnes[0];
  if (!pick) return { occurrenceId: null, counts: true, blocked: notLiveMessage(occs.map((o) => o.status)), classes };
  if (!live(pick.status)) return { occurrenceId: pick.id, counts: pick.counts, blocked: notLiveMessage([pick.status]), classes };
  return { occurrenceId: pick.id, counts: pick.counts, blocked: null, classes };
}

/** Students (of the given ids) with an approved leave on this date: they start an unsaved sheet as leave or medical. */
export async function premarksFor(db: DB, date: string, studentIds: string[]): Promise<Map<string, "leave" | "medical">> {
  if (!studentIds.length) return new Map();
  const rows = await db
    .select({ studentId: attendancePremarks.studentId, code: attendancePremarks.code })
    .from(attendancePremarks)
    .where(and(eq(attendancePremarks.date, date), inArray(attendancePremarks.studentId, studentIds)));
  return new Map(rows.map((x) => [x.studentId, x.code === "medical" ? "medical" : "leave"]));
}

type SheetRecord = typeof attendanceSheets.$inferSelect;
/** The saved sheet for a target: by class, or the unattached older sheet of that date when the class is the first live one of the day. */
async function findSheet(db: DB, batchId: string, date: string, t: Target): Promise<SheetRecord | undefined> {
  const firstLive = t.classes.find((c) => c.live)?.id;
  const rows = await db
    .select()
    .from(attendanceSheets)
    .where(
      and(
        eq(attendanceSheets.batchId, batchId),
        eq(attendanceSheets.sheetDate, date),
        t.occurrenceId === null
          ? isNull(attendanceSheets.occurrenceId)
          : t.occurrenceId === firstLive
            ? sql`(${attendanceSheets.occurrenceId} = ${t.occurrenceId} or ${attendanceSheets.occurrenceId} is null)`
            : eq(attendanceSheets.occurrenceId, t.occurrenceId),
      ),
    )
    .orderBy(sql`${attendanceSheets.occurrenceId} is null`)
    .limit(1);
  return rows[0];
}

/** The marking sheet for a class: everyone defaults to present, the saved exceptions override. */
export async function getSheet(db: DB, scope: Scope, batchId: string, date: string, occurrenceId?: string | null) {
  const batch = await requireBatch(db, scope, batchId);
  if (!isDate(date)) throw new UserError("Pick a valid date.");
  const target = await resolveTarget(db, batchId, date, occurrenceId);
  const sheet = await findSheet(db, batchId, date, target);
  const people = await roster(db, batchId, date, target.occurrenceId);
  const marks = sheet ? await db.select({ studentId: attendanceExceptions.studentId, code: attendanceExceptions.code }).from(attendanceExceptions).where(eq(attendanceExceptions.sheetId, sheet.id)) : [];
  const byStudent = new Map(marks.map((m) => [m.studentId, m.code as AttendanceCode]));
  // A sheet nobody has saved yet starts a student with an approved leave (phase H) as leave or medical instead of present; a saved sheet is the truth.
  const pre = sheet ? new Map<string, AttendanceCode>() : await premarksFor(db, date, people.map((p) => p.studentId));
  const rows: SheetRow[] = people.map((p) => ({ ...p, status: byStudent.get(p.studentId) ?? pre.get(p.studentId) ?? "present" }));
  const blocked = sheet ? null : target.blocked;
  return { batch, date, saved: !!sheet, markedByName: sheet?.markedByName ?? "", rows: blocked ? [] : rows, blocked, occurrenceId: target.occurrenceId, counts: target.counts, classes: target.classes };
}

/** `patch` changes only the named students on the sheet as it is when the class lock is held (the assistant uses it); the four id lists are then empty. */
export type SaveInput = { absentIds: string[]; lateIds: string[]; leaveIds?: string[]; medicalIds?: string[]; occurrenceId?: string | null; patch?: { studentId: string; from?: string; to: AttendanceCode }[]; createOnly?: boolean };

/**
 * Saves a sheet in one transaction: the sheet row, one exception row per student who was not present, and the monthly summary for that batch and month.
 * Saving the same class again replaces the earlier sheet. Concurrent saves of one class queue on an advisory lock.
 */
export async function saveSheet(db: DB, scope: Scope, batchId: string, date: string, input: SaveInput, ip = "") {
  const batch = await requireBatch(db, scope, batchId);
  if (!isDate(date)) throw new UserError("Pick a valid date.");
  const today = todayIST();
  if (date > today) throw new UserError("Attendance cannot be marked for a future date.");
  if (scope.role === "teacher" && date < addDays(today, -TEACHER_EDIT_DAYS)) throw new AuthzError(`Teachers can mark or correct attendance only for the last ${TEACHER_EDIT_DAYS} days. Ask an admin.`);
  const target = await resolveTarget(db, batchId, date, input.occurrenceId);
  if (target.blocked) throw new UserError(target.blocked);
  let people = await roster(db, batchId, date, target.occurrenceId);
  if (!people.length) throw new UserError("No active students in this batch on that date.");
  let ids = new Set(people.map((p) => p.studentId));
  const lists: [Exclude<AttendanceCode, "present">, string[]][] = [
    ["absent", input.absentIds],
    ["late", input.lateIds],
    ["leave", input.leaveIds ?? []],
    ["medical", input.medicalIds ?? []],
  ];
  const codeOf = new Map<string, Exclude<AttendanceCode, "present">>();
  for (const [code, list] of lists) {
    for (const id of list) {
      if (!ids.has(id)) throw new UserError("A marked student is not in this batch.");
      const prev = codeOf.get(id);
      if (prev && prev !== code) throw new UserError(`A student cannot be both ${prev} and ${code}.`);
      codeOf.set(id, code);
    }
  }
  const sheetId = await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`gc-attendance:${batchId}:${date}`}))`);
    // An approved leave (phase H) excuses the day: a student marked absent who has leave or medical approved for this date is recorded as that instead.
    // Read under the same lock the approval takes, so an approval and a save in any order end in the same sheet.
    const existing = await findSheet(tx, batchId, date, target);
    if (existing && input.createOnly) throw new UserError("This sheet was already saved. Review it in Attendance.");
    if (input.patch) {
      // Roster and saved exceptions are read only now, under the class lock: a colleague's save that committed first is kept, and a student who left is caught.
      people = await roster(tx, batchId, date, target.occurrenceId);
      ids = new Set(people.map((p) => p.studentId));
      codeOf.clear();
      if (existing) for (const m of await tx.select({ studentId: attendanceExceptions.studentId, code: attendanceExceptions.code }).from(attendanceExceptions).where(eq(attendanceExceptions.sheetId, existing.id))) codeOf.set(m.studentId, m.code as Exclude<AttendanceCode, "present">);
      else for (const [sid, code] of await premarksFor(tx, date, people.map((p) => p.studentId))) codeOf.set(sid, code as Exclude<AttendanceCode, "present">); // an unsaved sheet starts from the approved leaves, as the screen shows it
      for (const c of input.patch) {
        if (!ids.has(c.studentId)) throw new UserError("A student you named is no longer in this batch on that date, so nothing was saved. Ask the assistant again.");
        if (c.from && c.from !== (codeOf.get(c.studentId) ?? "present")) throw new UserError("Attendance has changed. Check the sheet and ask again. Nothing was saved.");
        if (c.to === "present") codeOf.delete(c.studentId);
        else codeOf.set(c.studentId, c.to);
      }
    }
    const absentIds = [...codeOf].filter(([, c]) => c === "absent").map(([id]) => id);
    for (const [id, code] of await premarksFor(tx, date, absentIds)) codeOf.set(id, code);
    const values = { occurrenceId: target.occurrenceId, counts: target.counts, rosterSize: people.length, markedBy: scope.userId, markedByName: scope.userName, updatedAt: new Date() };
    let id: string;
    if (existing) {
      id = existing.id;
      await tx.update(attendanceSheets).set(values).where(eq(attendanceSheets.id, id));
      await tx.delete(attendanceExceptions).where(eq(attendanceExceptions.sheetId, id));
    } else {
      [{ id }] = await tx.insert(attendanceSheets).values({ ...values, branchId: batch.branchId, batchId, sheetDate: date,
        purchaseIds: people.filter(p => p.purchaseOnly).map(p => p.studentId) }).returning({ id: attendanceSheets.id });
    }
    if (codeOf.size) await tx.insert(attendanceExceptions).values([...codeOf].map(([studentId, code]) => ({ sheetId: id, studentId, code })));
    await rebuildMonthly(tx, batchId, monthOf(date));
    if (target.occurrenceId) await completeOccurrence(tx, target.occurrenceId);
    return id;
  });
  const n = (c: AttendanceCode) => [...codeOf.values()].filter((x) => x === c).length;
  const counts = { present: people.length - codeOf.size, absent: n("absent"), late: n("late"), leave: n("leave"), medical: n("medical") };
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: "attendance.save", entity: "attendance_sheet", entityId: sheetId, details: { batchId, date, occurrenceId: target.occurrenceId, ...counts }, ip });
  return { sheetId, sessionId: sheetId, ...counts };
}

/**
 * Rebuilds the summary rows of one batch and month from the sheets and exceptions. The roster is the batch's active enrolments that had joined by each
 * sheet's date, so a student who joined mid-month only counts the classes since. Runs inside the saving transaction, so the summary and the sheets
 * never disagree. The same statement, without the filter, is the last step of migration 0008.
 */
export async function rebuildMonthly(tx: DB, batchId: string, month: string) {
  const { from, to } = monthRange(month);
  // One rebuild per batch-month at a time (a saved sheet and an approved leave can both rebuild the same month); taken after the per-class lock everywhere.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`gc-attendance-month:${batchId}:${month}`}))`);
  await tx.delete(attendanceMonthly).where(and(eq(attendanceMonthly.batchId, batchId), eq(attendanceMonthly.month, month)));
  await insertMonthly(tx, sql`sh.batch_id = ${batchId} and sh.sheet_date between ${from}::date and ${to}::date`);
}

/** Only for a new branch inside the empty-database seed transaction. */
export async function seedMonthly(tx: DB, branchId: string) {
  await insertMonthly(tx, sql`sh.branch_id = ${branchId}`);
}

async function insertMonthly(tx: DB, filter: SQL) {
  await tx.execute(sql`
    insert into attendance_monthly (batch_id, student_id, branch_id, month, classes, present, late, absent, leave, medical)
    select sh.batch_id, e.student_id, sh.branch_id, to_char(sh.sheet_date, 'YYYY-MM'), count(*)::int,
           (count(*) filter (where x.code is null))::int, (count(*) filter (where x.code = 'late'))::int, (count(*) filter (where x.code = 'absent'))::int,
           (count(*) filter (where x.code = 'leave'))::int, (count(*) filter (where x.code = 'medical'))::int
    from attendance_sheets sh
    join lateral ${sheetMembers(sql`sh.batch_id`, sql`sh.sheet_date`, sql`sh.occurrence_id`)} e on e.branch_id = sh.branch_id
    join students st on st.id = e.student_id and st.active and st.deleted_at is null
    left join attendance_exceptions x on x.sheet_id = sh.id and x.student_id = e.student_id
    where ${filter} and sh.counts
    group by sh.batch_id, e.student_id, sh.branch_id, 4`);
}

export type MonthRow = { studentId: string; name: string; present: number; late: number; absent: number; leave: number; medical: number; total: number; percent: number | null; low: boolean };

const lowPercent = (p: number | null) => p !== null && p < LOW_ATTENDANCE_PERCENT;

/** Monthly attendance per student for one batch, read from the summary table. `sessions` is the countable classes marked; `cancelled` and `notCounted` explain what was left out. */
export async function monthlyReport(db: DB, scope: Scope, batchId: string, month: string) {
  const batch = await requireBatch(db, scope, batchId);
  if (!isMonth(month)) throw new UserError("Pick a valid month.");
  const { from, to } = monthRange(month);
  const [rows, [counts], [{ cancelled }]] = await Promise.all([
    db
      .select({ studentId: students.id, name: students.name, classes: attendanceMonthly.classes, present: attendanceMonthly.present, late: attendanceMonthly.late, absent: attendanceMonthly.absent, leave: attendanceMonthly.leave, medical: attendanceMonthly.medical })
      .from(attendanceMonthly)
      .innerJoin(students, eq(students.id, attendanceMonthly.studentId))
      .where(and(eq(attendanceMonthly.batchId, batchId), eq(attendanceMonthly.month, month), eq(students.active, true), isNull(students.deletedAt)))
      .orderBy(asc(students.name)),
    db
      .select({ sessions: sql<number>`(count(*) filter (where ${attendanceSheets.counts}))::int`, notCounted: sql<number>`(count(*) filter (where not ${attendanceSheets.counts}))::int` })
      .from(attendanceSheets)
      .where(and(eq(attendanceSheets.batchId, batchId), sql`${attendanceSheets.sheetDate} between ${from}::date and ${to}::date`)),
    db
      .select({ cancelled: sql<number>`count(*)::int` })
      .from(timetableOccurrences)
      .where(and(eq(timetableOccurrences.batchId, batchId), sql`${timetableOccurrences.date} between ${from}::date and ${to}::date`, inArray(timetableOccurrences.status, ["cancelled", "rescheduled"]))),
  ]);
  const out: MonthRow[] = rows.map(({ classes, ...r }) => {
    const percent = attendancePercent(r.present, r.late, r.absent, r.leave, r.medical);
    return { ...r, total: classes, percent, low: lowPercent(percent) };
  });
  return { batch, month, sessions: counts.sessions, notCounted: counts.notCounted, cancelled, rows: out, lowCount: out.filter((r) => r.low).length };
}

/** Raw rows from `db.execute`, whichever driver (postgres.js returns the array, PGlite an object with `rows`). */
export const execRows = <T,>(r: unknown): T[] => ((r as { rows?: T[] }).rows ?? (r as T[]));

/** SQL for "this summary row is below the low-attendance line", same rounding as the JavaScript percentage. */
export const LOW_SQL = sql`(m.classes > 0 and round(((m.classes - m.absent) * 100.0) / m.classes, 1) < ${LOW_ATTENDANCE_PERCENT})`;

/**
 * For the attendance landing page: each batch the caller can mark (first `limit`, optionally narrowed by a name search), whether today is marked, and
 * this month's low-attendance count. Four queries in all, however many batches there are (it used to be a pair per batch).
 */
export async function attendanceOverviewPage(db: DB, scope: Scope, today = todayIST(), opts: { q?: string; limit?: number } = {}) {
  const needle = (opts.q ?? "").trim().toLowerCase();
  const all = (await workableBatches(db, scope)).filter((b) => !needle || b.name.toLowerCase().includes(needle));
  const list = all.slice(0, opts.limit ?? all.length);
  const rows: { batch: BatchLite; markedToday: boolean; lowCount: number; sessions: number }[] = [];
  if (list.length) {
    const ids = sql.join(list.map((b) => sql`${b.id}::uuid`), sql`, `);
    const month = monthOf(today);
    const { from, to } = monthRange(month);
    const [marked, sessions, low] = await Promise.all([
      db.execute(sql`select distinct batch_id from attendance_sheets where sheet_date = ${today}::date and batch_id in (${ids})`),
      db.execute(sql`select batch_id, count(*)::int as n from attendance_sheets where counts and sheet_date between ${from}::date and ${to}::date and batch_id in (${ids}) group by batch_id`),
      db.execute(sql`select m.batch_id, count(*)::int as n from attendance_monthly m where m.month = ${month} and m.batch_id in (${ids}) and ${LOW_SQL} group by m.batch_id`),
    ]);
    const markedSet = new Set(execRows<{ batch_id: string }>(marked).map((r) => r.batch_id));
    const sessionsBy = new Map(execRows<{ batch_id: string; n: number }>(sessions).map((r) => [r.batch_id, Number(r.n)]));
    const lowBy = new Map(execRows<{ batch_id: string; n: number }>(low).map((r) => [r.batch_id, Number(r.n)]));
    for (const b of list) rows.push({ batch: b, markedToday: markedSet.has(b.id), lowCount: lowBy.get(b.id) ?? 0, sessions: sessionsBy.get(b.id) ?? 0 });
  }
  return { rows, total: all.length };
}

/** The same list without the total, for callers that just want every batch. */
export async function attendanceOverview(db: DB, scope: Scope, today = todayIST()) {
  return (await attendanceOverviewPage(db, scope, today)).rows;
}

/** Attendance per batch for a month for one student (the caller has already authorised who that student is). One query on the summary table. */
export async function attendanceByStudent(db: DB, studentId: string, month: string) {
  if (!isMonth(month)) return [];
  const rows = await db
    .select({ batchId: attendanceMonthly.batchId, classes: attendanceMonthly.classes, present: attendanceMonthly.present, late: attendanceMonthly.late, absent: attendanceMonthly.absent, leave: attendanceMonthly.leave, medical: attendanceMonthly.medical })
    .from(attendanceMonthly)
    .where(and(eq(attendanceMonthly.studentId, studentId), eq(attendanceMonthly.month, month)));
  return rows.map((r) => ({ ...r, percent: attendancePercent(r.present, r.late, r.absent, r.leave, r.medical) }));
}

/** A student's own attendance per batch for a month (their own rows only). */
export async function myAttendance(db: DB, userId: string, month: string) {
  const ctx = await studentContext(db, userId);
  return ctx ? attendanceByStudent(db, ctx.studentId, month) : [];
}

/** The latest counted classes for one student, newest first, with the batch they belong to: the sheets of their batches, their exception overlaid (no row = present). */
export async function recentMarks(db: DB, studentId: string, limit = 14) {
  const rows = await db
    .select({ date: attendanceSheets.sheetDate, batchId: attendanceSheets.batchId, code: attendanceExceptions.code })
    .from(attendanceSheets)
    .leftJoin(attendanceExceptions, and(eq(attendanceExceptions.sheetId, attendanceSheets.id), eq(attendanceExceptions.studentId, studentId)))
    .where(and(eq(attendanceSheets.counts, true), savedMember(studentId)))
    .orderBy(desc(attendanceSheets.sheetDate), desc(attendanceSheets.createdAt))
    .limit(limit);
  return rows.map((r) => ({ date: r.date, batchId: r.batchId, status: (r.code ?? "present") as AttendanceCode }));
}

/** Month percentage over several batches (the home card): (classes - absent) / classes over the summed rows. */
export function combinedPercent(rows: { present: number; late: number; absent: number; leave: number; medical: number }[]) {
  const s = (k: "present" | "late" | "absent" | "leave" | "medical") => rows.reduce((a, r) => a + r[k], 0);
  return attendancePercent(s("present"), s("late"), s("absent"), s("leave"), s("medical"));
}
