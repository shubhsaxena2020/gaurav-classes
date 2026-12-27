import { sheetMembers } from "./live-members";
import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import { sessionFeedback } from "@/db/schema";
import { UserError } from "@/lib/errors";
import { addDays, todayIST } from "@/lib/money";
import { isUuid, type StudentContext } from "./access";
import { rowsOf } from "./notifications";
import type { Scope } from "./scope";

/**
 * Session feedback (ERP-STUDY row J). A student who attended a class (present or late on its saved attendance sheet) may rate it once, 1 to 5 with an
 * optional short comment, for 48 hours after the sheet was first saved. Refused: after the window, for a class the student was absent from or on
 * leave for, for a class that did not take place, a class of another batch, and a second time.
 *
 * Anonymous to teachers and admins: session_feedback.student_id exists only so "once per class" is a unique constraint. No function below that serves a
 * teacher or an admin selects it, and a teacher's numbers and comments for a batch and subject are held back until at least MIN_RESPONSES students
 * answered, so one answer can never be traced to its author by elimination.
 */
export const FEEDBACK_WINDOW_HOURS = 48;
export const MIN_RESPONSES = 3;
export const MAX_COMMENT = 300;

export type FeedbackRefusal = "rating" | "notyours" | "unattended" | "cancelled" | "closed" | "duplicate";
export const FEEDBACK_MESSAGE: Record<FeedbackRefusal, string> = {
  rating: "Pick a rating from 1 to 5.",
  notyours: "That class is not one of yours.",
  unattended: "You can rate only classes you attended.",
  cancelled: "That class did not take place.",
  closed: `Feedback for a class closes ${FEEDBACK_WINDOW_HOURS} hours after attendance was taken.`,
  duplicate: "You have already rated that class.",
};
export class FeedbackError extends UserError {
  constructor(public code: FeedbackRefusal) {
    super(FEEDBACK_MESSAGE[code]);
  }
}

const windowStart = (now: Date) => new Date(now.getTime() - FEEDBACK_WINDOW_HOURS * 3600_000);

export type DueFeedback = { sheetId: string; date: string; subject: string; batchName: string; teacherName: string; startMin: number | null; closesAt: Date };

/** The classes this student can still rate: attended, took place, saved within the last 48 hours, not rated yet. Newest first, at most 20. */
export async function feedbackDue(db: DB, ctx: StudentContext, now = new Date()): Promise<DueFeedback[]> {
  const res = await db.execute(sql`
    select sh.id, sh.sheet_date::text as date, sh.created_at, coalesce(o.subject, '') as subject, o.start_min, b.name as batch_name, coalesce(u.name, '') as teacher_name
    from attendance_sheets sh
    join lateral ${sheetMembers(sql`sh.batch_id`,sql`sh.sheet_date`,sql`sh.occurrence_id`)} e on e.branch_id=sh.branch_id
    join batches b on b.id = sh.batch_id
    left join timetable_occurrences o on o.id = sh.occurrence_id
    left join users u on u.id = coalesce(o.teacher_id, sh.marked_by)
    left join attendance_exceptions x on x.sheet_id = sh.id and x.student_id = e.student_id
    where e.student_id = ${ctx.studentId}::uuid and sh.branch_id=${ctx.branchId}
      and sh.created_at > ${windowStart(now).toISOString()}::timestamptz
      and (x.code is null or x.code = 'late')
      and (o.id is null or o.status not in ('cancelled', 'rescheduled'))
      and not exists (select 1 from session_feedback f where f.sheet_id = sh.id and f.student_id = e.student_id)
    order by sh.created_at desc, sh.id desc
    limit 20`);
  return rowsOf<{ id: string; date: string; created_at: Date | string; subject: string; start_min: number | null; batch_name: string; teacher_name: string }>(res).map((r) => ({
    sheetId: r.id,
    date: r.date,
    subject: r.subject,
    batchName: r.batch_name,
    teacherName: r.teacher_name,
    startMin: r.start_min,
    closesAt: new Date(new Date(r.created_at).getTime() + FEEDBACK_WINDOW_HOURS * 3600_000),
  }));
}

/** The rule, in one statement per class: roster, attendance code, the class's status and the sheet's age. `now` is injectable for tests. */
export async function submitFeedback(db: DB, ctx: StudentContext, input: { sheetId: string; rating: number; comment?: string }, now = new Date()): Promise<void> {
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) throw new FeedbackError("rating");
  if (!isUuid(input.sheetId)) throw new FeedbackError("notyours");
  const comment = (input.comment ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, MAX_COMMENT);
  const res = await db.execute(sql`
    select sh.branch_id, sh.batch_id, sh.created_at, o.id as occ_id, o.status as occ_status, coalesce(o.subject, '') as subject, coalesce(o.teacher_id, sh.marked_by) as teacher_id, x.code
    from attendance_sheets sh
    join lateral ${sheetMembers(sql`sh.batch_id`,sql`sh.sheet_date`,sql`sh.occurrence_id`)} e
      on e.student_id=${ctx.studentId}::uuid and e.branch_id=sh.branch_id and sh.branch_id=${ctx.branchId}
    left join timetable_occurrences o on o.id = sh.occurrence_id
    left join attendance_exceptions x on x.sheet_id = sh.id and x.student_id = e.student_id
    where sh.id = ${input.sheetId}::uuid
    limit 1`);
  const sheet = rowsOf<{ branch_id: string; batch_id: string; created_at: Date | string; occ_id: string | null; occ_status: string | null; subject: string; teacher_id: string | null; code: string | null }>(res)[0];
  if (!sheet) throw new FeedbackError("notyours");
  if (sheet.code && sheet.code !== "late") throw new FeedbackError("unattended");
  if (sheet.occ_id && (sheet.occ_status === "cancelled" || sheet.occ_status === "rescheduled")) throw new FeedbackError("cancelled");
  if (new Date(sheet.created_at) <= windowStart(now)) throw new FeedbackError("closed");
  const inserted = await db
    .insert(sessionFeedback)
    .values({ sheetId: input.sheetId, studentId: ctx.studentId, branchId: sheet.branch_id, batchId: sheet.batch_id, teacherId: sheet.teacher_id, subject: sheet.subject, rating: input.rating, comment })
    .onConflictDoNothing()
    .returning({ id: sessionFeedback.id });
  if (!inserted.length) throw new FeedbackError("duplicate");
}

// ---------------------------------------------------------------------------------------------
// Staff side: aggregates only
// ---------------------------------------------------------------------------------------------
export type FeedbackGroup = {
  batchId: string;
  batchName: string;
  subject: string;
  count: number;
  /** Null while fewer than MIN_RESPONSES students have answered. */
  average: number | null;
  /** Ratings 1..5, null while held back. */
  distribution: number[] | null;
  comments: string[];
  held: boolean;
};

const sinceOf = (days: number) => addDays(todayIST(), -days);
const round1 = (n: number) => Math.round(n * 10) / 10;

/** One teacher's own feedback by batch and subject over the last `days`. Never selects who answered. */
export async function teacherFeedback(db: DB, teacherId: string, days = 90): Promise<FeedbackGroup[]> {
  const since = sinceOf(days);
  const groups = rowsOf<{ batch_id: string; batch_name: string; subject: string; n: number; avg: string; d1: number; d2: number; d3: number; d4: number; d5: number }>(
    await db.execute(sql`
      select f.batch_id, b.name as batch_name, f.subject, count(*)::int as n, avg(f.rating)::numeric(4,2)::text as avg,
             (count(*) filter (where f.rating = 1))::int as d1, (count(*) filter (where f.rating = 2))::int as d2, (count(*) filter (where f.rating = 3))::int as d3,
             (count(*) filter (where f.rating = 4))::int as d4, (count(*) filter (where f.rating = 5))::int as d5
      from session_feedback f join batches b on b.id = f.batch_id
      where f.teacher_id = ${teacherId}::uuid and f.created_at >= ${since}::date
      group by f.batch_id, b.name, f.subject
      order by b.name, f.subject`),
  );
  const open = new Set(groups.filter((g) => g.n >= MIN_RESPONSES).map((g) => `${g.batch_id}|${g.subject}`));
  // Comments are listed without any time and in an order that has nothing to do with when they came in (md5 of the row id).
  const comments = open.size
    ? rowsOf<{ batch_id: string; subject: string; comment: string }>(
        await db.execute(sql`select f.batch_id, f.subject, f.comment from session_feedback f where f.teacher_id = ${teacherId}::uuid and f.created_at >= ${since}::date and f.comment <> '' order by md5(f.id::text) limit 300`),
      )
    : [];
  return groups.map((g) => {
    const shown = open.has(`${g.batch_id}|${g.subject}`);
    return {
      batchId: g.batch_id,
      batchName: g.batch_name,
      subject: g.subject,
      count: g.n,
      average: shown ? round1(Number(g.avg)) : null,
      distribution: shown ? [g.d1, g.d2, g.d3, g.d4, g.d5] : null,
      comments: shown ? comments.filter((c) => c.batch_id === g.batch_id && c.subject === g.subject).slice(0, 10).map((c) => c.comment) : [],
      held: !shown,
    };
  });
}

export type FeedbackSummaryRow = { id: string; name: string; branchName: string; count: number; average: number; low: number };

/** Admins: per-batch and per-teacher summaries (lowest average first) over the last `days`, inside the caller's branches. No student, no comment text. */
export async function feedbackSummary(db: DB, scope: Scope, days = 30, limit = 100): Promise<{ batches: FeedbackSummaryRow[]; teachers: FeedbackSummaryRow[] }> {
  if (scope.role === "teacher" || scope.role === "student" || scope.role === "parent") return { batches: [], teachers: [] };
  const since = sinceOf(days);
  const branchSql = scope.all ? sql`true` : scope.branchIds.length ? sql`f.branch_id in (${sql.join(scope.branchIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql`false`;
  const lim = Math.max(1, Math.min(300, limit));
  const batchRows = rowsOf<{ id: string; name: string; branch_name: string; n: number; avg: string; low: number }>(
    await db.execute(sql`
      select b.id, b.name, br.name as branch_name, count(*)::int as n, avg(f.rating)::numeric(4,2)::text as avg, (count(*) filter (where f.rating <= 2))::int as low
      from session_feedback f join batches b on b.id = f.batch_id join branches br on br.id = f.branch_id
      where f.created_at >= ${since}::date and ${branchSql}
      group by b.id, b.name, br.name order by avg(f.rating), b.name limit ${lim}`),
  );
  const teacherRows = rowsOf<{ id: string; name: string; branch_name: string; n: number; avg: string; low: number }>(
    await db.execute(sql`
      select u.id, u.name, string_agg(distinct br.name, ', ') as branch_name, count(*)::int as n, avg(f.rating)::numeric(4,2)::text as avg, (count(*) filter (where f.rating <= 2))::int as low
      from session_feedback f join users u on u.id = f.teacher_id join branches br on br.id = f.branch_id
      where f.created_at >= ${since}::date and ${branchSql}
      group by u.id, u.name order by avg(f.rating), u.name limit ${lim}`),
  );
  const map = (r: { id: string; name: string; branch_name: string; n: number; avg: string; low: number }): FeedbackSummaryRow => ({ id: r.id, name: r.name, branchName: r.branch_name, count: r.n, average: round1(Number(r.avg)), low: r.low });
  return { batches: batchRows.map(map), teachers: teacherRows.map(map) };
}
