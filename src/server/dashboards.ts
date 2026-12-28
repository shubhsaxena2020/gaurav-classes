import { AuthzError } from "@/lib/errors";
import { cache } from "react";
import { sql, type SQL } from "drizzle-orm";
import type { DB } from "@/db";
import { addDays, todayIST } from "@/lib/money";
import { LOW_ATTENDANCE_PERCENT } from "@/lib/attendance-rules";
import { attendedPercent, fillDays, lastMonths } from "@/lib/dashboard-math";
import type { StudentContext } from "./access";
import { readCountsFor, type ReadCounts } from "./announcements";
import { rowsOf } from "./rows";
import type { Scope } from "./scope";
import { studentResult, studentTests } from "./tests";

/**
 * Read models for the five dashboards (R2). Every function takes the caller's Scope (staff) or StudentContext (family) and filters by it IN SQL:
 * a teacher sees only batches they teach, a branch admin only their branches, a family login only its own student. Counts and trends come from the
 * summary tables (collections_daily, attendance_monthly, test_stats) wherever one exists; every list has a LIMIT; nothing loops over rows with a query.
 */
const STAFF = ["super_admin", "branch_admin", "teacher"];
const isStaff = (s: Scope) => STAFF.includes(s.role);
const uuids = (ids: string[]) => sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `);
/** `col in (caller's branches)`; `col` is always a constant written in this file. */
const inBranches = (s: Scope, col: string): SQL => (s.all ? sql`true` : s.branchIds.length ? sql`${sql.raw(col)} in (${uuids(s.branchIds)})` : sql`false`);
/** A teacher sees the classes of batches they teach and any class they cover; everyone else in scope sees all of their branches. */
const seesClass = (s: Scope, o = "o"): SQL =>
  s.role === "teacher" ? sql`(exists (select 1 from batch_teachers bt where bt.batch_id = ${sql.raw(o)}.batch_id and bt.teacher_id = ${s.userId}::uuid) or ${sql.raw(o)}.teacher_id = ${s.userId}::uuid)` : sql`true`;
const teachesBatch = (s: Scope, col: string): SQL => (s.role === "teacher" ? sql`exists (select 1 from batch_teachers bt where bt.batch_id = ${sql.raw(col)} and bt.teacher_id = ${s.userId}::uuid)` : sql`true`);
const LIVE = sql`('scheduled', 'extra', 'completed')`;

export type ClassRow = { id: string; batchId: string; batchName: string; branchName: string; date: string; startMin: number; endMin: number; subject: string; room: string; teacherName: string; status: string; marked: boolean };

type RawClass = { id: string; batch_id: string; batch_name: string; branch_name: string; d: string; start_min: number; end_min: number; subject: string; room: string; teacher_name: string; status: string; marked: boolean };
const toClass = (r: RawClass): ClassRow => ({ id: r.id, batchId: r.batch_id, batchName: r.batch_name, branchName: r.branch_name, date: r.d, startMin: r.start_min, endMin: r.end_min, subject: r.subject, room: r.room, teacherName: r.teacher_name, status: r.status, marked: !!r.marked });

/** The classes on one date in the caller's reach (cancelled and moved ones included), each with whether its attendance sheet is saved. Callers make sure occurrences exist first. */
export async function classesOn(db: DB, scope: Scope, date: string, limit = 60): Promise<ClassRow[]> {
  if (!isStaff(scope)) return [];
  const res = await db.execute(sql`
    select o.id, o.batch_id, b.name as batch_name, br.name as branch_name, o.date::text as d, o.start_min, o.end_min, o.subject, o.room, coalesce(u.name, '') as teacher_name, o.status::text as status,
           (o.status = 'completed' or exists (select 1 from attendance_sheets s where s.occurrence_id = o.id)) as marked
    from timetable_occurrences o
    join batches b on b.id = o.batch_id join branches br on br.id = o.branch_id left join users u on u.id = o.teacher_id
    where o.date = ${date}::date and ${inBranches(scope, "o.branch_id")} and ${seesClass(scope)}
    order by o.start_min, o.id limit ${Math.min(limit, 200)}`);
  return rowsOf<RawClass>(res).map(toClass);
}

export type DayOps = { classes: number; running: number; cancelled: number; moved: number; marked: number; pending: number };

/** One grouped statement: how many classes a day has, how many are on, called off or moved, and how many of the live ones already have a saved sheet. */
export async function dayOps(db: DB, scope: Scope, date: string): Promise<DayOps> {
  if (!isStaff(scope)) return { classes: 0, running: 0, cancelled: 0, moved: 0, marked: 0, pending: 0 };
  const [r] = rowsOf<{ total: number; live: number; cancelled: number; moved: number; marked: number }>(
    await db.execute(sql`
      select count(*)::int as total, (count(*) filter (where o.status in ${LIVE}))::int as live, (count(*) filter (where o.status = 'cancelled'))::int as cancelled,
             (count(*) filter (where o.status = 'rescheduled'))::int as moved,
             (count(*) filter (where o.status in ${LIVE} and (o.status = 'completed' or exists (select 1 from attendance_sheets s where s.occurrence_id = o.id))))::int as marked
      from timetable_occurrences o where o.date = ${date}::date and ${inBranches(scope, "o.branch_id")} and ${seesClass(scope)}`),
  );
  return { classes: r.total, running: r.live, cancelled: r.cancelled, moved: r.moved, marked: r.marked, pending: r.live - r.marked };
}

/**
 * Live classes in a date window with no saved sheet. Today's count the ones that have already ended (end <= `nowMin`); earlier days count whole.
 * `total` is the real count (capped at 500); `rows` is at most `limit` of them, newest first.
 */
export async function unmarkedClasses(db: DB, scope: Scope, opts: { from: string; to: string; today: string; nowMin: number; limit?: number }): Promise<{ total: number; rows: ClassRow[] }> {
  if (!isStaff(scope)) return { total: 0, rows: [] };
  const res = await db.execute(sql`
    select o.id, o.batch_id, b.name as batch_name, br.name as branch_name, o.date::text as d, o.start_min, o.end_min, o.subject, o.room, coalesce(u.name, '') as teacher_name, o.status::text as status, false as marked,
           (count(*) over ())::int as total
    from timetable_occurrences o
    join batches b on b.id = o.batch_id join branches br on br.id = o.branch_id left join users u on u.id = o.teacher_id
    where o.date between ${opts.from}::date and ${opts.to}::date and o.status in ('scheduled', 'extra') and (o.date < ${opts.today}::date or o.end_min <= ${opts.nowMin})
      and not exists (select 1 from attendance_sheets s where s.occurrence_id = o.id)
      and ${inBranches(scope, "o.branch_id")} and ${seesClass(scope)}
    order by o.date desc, o.start_min desc, o.id limit ${Math.min(opts.limit ?? 5, 50)}`);
  const rows = rowsOf<RawClass & { total: number }>(res);
  return { total: rows[0]?.total ?? 0, rows: rows.map(toClass) };
}

export type BranchCompare = { branchId: string; name: string; code: string; students: number; collectedMonthPaise: number; collectedTodayPaise: number; attendancePct: number | null; overduePaise: number; overdueCount: number; balancePaise: number };

/**
 * Outstanding and overdue dues per branch, read once per request: the owner's key numbers (a total) and the branch cards (per branch) are two streamed
 * sections of one page, and each used to run its own scan of every enrolment, payment and refund (about 130 ms at 36,000 enrolments). Sections that
 * receive the same db handle, scope and day share one statement; the total is the sum of the branch rows.
 */
export const duesByBranchOnce = cache((db: DB, scope: Scope, today: string) => import("./fees").then((f) => f.duesByBranch(db, scope, today)));
export async function duesTotalOnce(db: DB, scope: Scope, today: string) {
  const by = await duesByBranchOnce(db, scope, today);
  let balancePaise = 0;
  let overduePaise = 0;
  for (const v of by.values()) {
    balancePaise += v.balancePaise;
    overduePaise += v.overduePaise;
  }
  return { balancePaise, overduePaise };
}

/** Owner: one row per branch in scope, from four grouped statements (students, collections, attendance, dues), however many branches there are. */
export async function branchComparison(db: DB, scope: Scope, today = todayIST()): Promise<BranchCompare[]> {
  if (!isStaff(scope)) return [];
  const month = today.slice(0, 7);
  const monthStart = `${month}-01`;
  const [branches, students, money, att, dues] = await Promise.all([
    db.execute(sql`select id, name, code from branches where deleted_at is null and active and ${inBranches(scope, "id")} order by name limit 50`),
    db.execute(sql`select branch_id, count(*)::int as n from students where active and deleted_at is null and ${inBranches(scope, "branch_id")} group by branch_id`),
    db.execute(sql`
      select branch_id, (coalesce(sum(received_paise - refunded_paise), 0))::text as month, (coalesce(sum(received_paise - refunded_paise) filter (where day = ${today}::date), 0))::text as today
      from collections_daily where day between ${monthStart}::date and ${today}::date and ${inBranches(scope, "branch_id")} group by branch_id`),
    db.execute(sql`select branch_id, sum(classes)::int as classes, sum(absent)::int as absent from attendance_monthly where month = ${month} and ${inBranches(scope, "branch_id")} group by branch_id`),
    duesByBranchOnce(db, scope, today),
  ]);
  const by = <T extends { branch_id: string }>(res: unknown) => new Map(rowsOf<T>(res).map((r) => [r.branch_id, r]));
  const st = by<{ branch_id: string; n: number }>(students);
  const mo = by<{ branch_id: string; month: string; today: string }>(money);
  const at = by<{ branch_id: string; classes: number; absent: number }>(att);
  return rowsOf<{ id: string; name: string; code: string }>(branches).map((b) => ({
    branchId: b.id,
    name: b.name,
    code: b.code,
    students: st.get(b.id)?.n ?? 0,
    collectedMonthPaise: Number(mo.get(b.id)?.month ?? 0),
    collectedTodayPaise: Number(mo.get(b.id)?.today ?? 0),
    attendancePct: at.has(b.id) ? attendedPercent(at.get(b.id)!.classes, at.get(b.id)!.absent) : null,
    overduePaise: dues.get(b.id)?.overduePaise ?? 0,
    overdueCount: dues.get(b.id)?.overdueCount ?? 0,
    balancePaise: dues.get(b.id)?.balancePaise ?? 0,
  }));
}

export type DayPoint = { day: string; value: number };

// The headline tiles and both collection charts use one branch-scoped daily series.
// Counts here are exact, including when the navigation badge stops at 99+.
export async function adminSummary(db: DB, scope: Scope, today: string) {
  if (scope.role !== "super_admin" && scope.role !== "branch_admin") throw new AuthzError();
  const branch = inBranches(scope, "branch_id");
  const [r] = rowsOf<{students:number; admissions:number; requests:number; receipts:number; daily:Record<string,number> | null}>(
    await db.execute(sql`
      with days as (
        select day, sum(received_paise-refunded_paise) net, sum(receipts) receipts from collections_daily
        where ${branch} and day between ${addDays(today,-30)}::date and ${today}::date group by day
      )
      select (select count(*)::int from students where active and deleted_at is null and ${branch}) students,
        (select count(*)::int from registration_requests where status='pending' and ${branch}) admissions,
        (select count(*)::int from service_requests where status='pending' and ${branch}) requests,
        coalesce(sum(receipts) filter(where day=${today}),0)::int receipts, json_object_agg(day,net) daily from days`));
  const daily = fillDays(today,31,new Map(Object.entries(r.daily ?? {})));
  const month = daily.filter(d=>d.day.slice(0,7)===today.slice(0,7));
  return { students:r.students, admissions:r.admissions, requests:r.requests, daily,
    todayFees:{collectedPaise:daily.at(-1)!.value,paymentCount:r.receipts},
    monthFees:{collectedPaise:month.reduce((n,d)=>n+d.value,0)} };
}

/** Net collections (received minus refunded, in paise) for each of the last `days` days, ending today. Reads the daily summary. */
export async function collectionsTrend(db: DB, scope: Scope, today = todayIST(), days = 30): Promise<DayPoint[]> {
  if (!isStaff(scope)) return [];
  const rows = rowsOf<{ d: string; net: string }>(
    await db.execute(sql`select day::text as d, sum(received_paise - refunded_paise)::text as net from collections_daily where day between ${addDays(today, 1 - days)}::date and ${today}::date and ${inBranches(scope, "branch_id")} group by day`),
  );
  return fillDays(today, days, new Map(rows.map((r) => [r.d, Number(r.net)])));
}

/** Daily attendance percentage for the last `days` days (days with no saved class are null). Sheets and their absences; excused codes do not count against anyone. */
export async function attendanceTrend(db: DB, scope: Scope, today = todayIST(), days = 30): Promise<{ day: string; value: number | null }[]> {
  if (!isStaff(scope)) return [];
  const rows = rowsOf<{ d: string; roster: number; absent: number }>(
    await db.execute(sql`
      select s.sheet_date::text as d, sum(s.roster_size)::int as roster, coalesce(sum(x.n), 0)::int as absent
      from attendance_sheets s
      left join lateral (select count(*) as n from attendance_exceptions e where e.sheet_id = s.id and e.code = 'absent') x on true
      where s.counts and s.sheet_date between ${addDays(today, 1 - days)}::date and ${today}::date and ${inBranches(scope, "s.branch_id")} and ${teachesBatch(scope, "s.batch_id")}
      group by s.sheet_date`),
  );
  const by = new Map(rows.map((r) => [r.d, attendedPercent(r.roster, r.absent)]));
  return fillDays(today, days, new Map()).map((p) => ({ day: p.day, value: by.get(p.day) ?? null }));
}

export type LowBatch = { batchId: string; batchName: string; branchName: string; percent: number; lowStudents: number; students: number };

/** This month's weakest batches (at or below `ceiling` percent), lowest first, from the monthly summary. */
export async function lowAttendanceBatches(db: DB, scope: Scope, today = todayIST(), limit = 5, ceiling = 85): Promise<LowBatch[]> {
  if (!isStaff(scope)) return [];
  const rows = rowsOf<{ id: string; name: string; branch_name: string; classes: number; absent: number; low: number; n: number }>(
    await db.execute(sql`
      select b.id, b.name, br.name as branch_name, sum(m.classes)::int as classes, sum(m.absent)::int as absent,
             (count(*) filter (where m.classes > 0 and round(((m.classes - m.absent) * 100.0) / m.classes, 1) < ${LOW_ATTENDANCE_PERCENT}))::int as low, count(*)::int as n
      from attendance_monthly m join batches b on b.id = m.batch_id join branches br on br.id = b.branch_id
      where m.month = ${today.slice(0, 7)} and ${inBranches(scope, "m.branch_id")} and ${teachesBatch(scope, "m.batch_id")} and b.deleted_at is null
      group by b.id, b.name, br.name
      having sum(m.classes) > 0 and ((sum(m.classes) - sum(m.absent)) * 100.0 / sum(m.classes)) <= ${ceiling}
      order by ((sum(m.classes) - sum(m.absent)) * 1.0 / sum(m.classes)), b.name limit ${Math.min(limit, 20)}`),
  );
  return rows.map((r) => ({ batchId: r.id, batchName: r.name, branchName: r.branch_name, percent: attendedPercent(r.classes, r.absent) ?? 0, lowStudents: r.low, students: r.n }));
}

export type TeacherBatch = { batchId: string; batchName: string; branchName: string; students: number; attendancePct: number | null; markedToday: boolean };

/** A teacher's own batches (or an admin's, first `limit`): head-count, this month's attendance and whether today has a saved sheet. Three grouped statements. */
export async function batchesWithAttendance(db: DB, scope: Scope, today = todayIST(), limit = 12): Promise<{ rows: TeacherBatch[]; total: number }> {
  if (!isStaff(scope)) return { rows: [], total: 0 };
  const res = rowsOf<{ id: string; name: string; branch_name: string; students: number; classes: number | null; absent: number | null; marked: boolean; total: number }>(
    await db.execute(sql`
      select b.id, b.name, br.name as branch_name,
             (select count(*)::int from enrolments e where e.batch_id = b.id and e.status = 'active') as students,
             (select sum(m.classes)::int from attendance_monthly m where m.batch_id = b.id and m.month = ${today.slice(0, 7)}) as classes,
             (select sum(m.absent)::int from attendance_monthly m where m.batch_id = b.id and m.month = ${today.slice(0, 7)}) as absent,
             exists (select 1 from attendance_sheets s where s.batch_id = b.id and s.sheet_date = ${today}::date) as marked,
             (count(*) over ())::int as total
      from batches b join branches br on br.id = b.branch_id
      where b.deleted_at is null and b.active and ${inBranches(scope, "b.branch_id")} and ${teachesBatch(scope, "b.id")}
      order by br.name, b.name limit ${Math.min(limit, 50)}`),
  );
  return {
    total: res[0]?.total ?? 0,
    rows: res.map((r) => ({ batchId: r.id, batchName: r.name, branchName: r.branch_name, students: r.students, attendancePct: attendedPercent(r.classes ?? 0, r.absent ?? 0), markedToday: !!r.marked })),
  };
}

export type TestWork = { id: string; title: string; batchName: string; startsAt: Date; endsAt: Date; attempts: number; resultsPublished: boolean; phase: "upcoming" | "open" | "closed" };

/** Published tests of the caller's batches that are open, coming in the next week, or closed in the last 14 days: what needs attention (open, or results still to publish). */
export async function testsNeedingWork(db: DB, scope: Scope, now = new Date(), limit = 6): Promise<TestWork[]> {
  if (!isStaff(scope)) return [];
  const rows = rowsOf<{ id: string; title: string; batch_name: string; starts_at: Date; ends_at: Date; attempts: number | null; published: boolean }>(
    await db.execute(sql`
      select t.id, t.title, b.name as batch_name, t.starts_at, t.ends_at, ts.attempts, (t.results_published_at is not null) as published
      from tests t join batches b on b.id = t.batch_id left join test_stats ts on ts.test_id = t.id
      where t.deleted_at is null and t.status = 'published' and ${inBranches(scope, "t.branch_id")} and ${teachesBatch(scope, "t.batch_id")}
        and t.ends_at >= ${new Date(now.getTime() - 14 * 86_400_000).toISOString()}::timestamptz and t.starts_at <= ${new Date(now.getTime() + 7 * 86_400_000).toISOString()}::timestamptz
      order by t.ends_at limit 40`),
  );
  const nowMs = now.getTime();
  return rows
    .map((r): TestWork => {
      const s = new Date(r.starts_at);
      const e = new Date(r.ends_at);
      return { id: r.id, title: r.title, batchName: r.batch_name, startsAt: s, endsAt: e, attempts: r.attempts ?? 0, resultsPublished: r.published, phase: nowMs < s.getTime() ? "upcoming" : nowMs < e.getTime() ? "open" : "closed" };
    })
    .filter((t) => t.phase !== "closed" || !t.resultsPublished)
    .slice(0, limit);
}

export type PostedNotice = { id: string; title: string; category: string; createdAt: Date; target: string; counts: ReadCounts | undefined };

/** The notices this person posted (newest first) with how many recipients opened each. One query for the notices, one grouped query for all their read counts. */
export async function noticesPostedBy(db: DB, userId: string, limit = 4): Promise<PostedNotice[]> {
  const rows = rowsOf<{ id: string; title: string; category: string; created_at: Date; target: string }>(
    await db.execute(sql`
      select a.id, a.title, a.category::text as category, a.created_at,
             (case when a.batch_id is not null then coalesce(b.name, 'Batch') when a.programme_id is not null then 'Course' when a.branch_id is not null then 'Branch' else 'Everyone' end) as target
      from announcements a left join batches b on b.id = a.batch_id
      where a.created_by = ${userId}::uuid and a.deleted_at is null order by a.created_at desc limit ${Math.min(limit, 20)}`),
  );
  const counts = await readCountsFor(db, rows.map((r) => r.id));
  return rows.map((r) => ({ id: r.id, title: r.title, category: r.category, createdAt: new Date(r.created_at), target: r.target, counts: counts.get(r.id) }));
}

export type ClosureLite = { id: string; title: string; kind: string; dateFrom: string; dateTo: string; branchName: string };

/** Closures starting within `days` days from today (or running now), for the caller's branches plus all-branch closures. */
export async function upcomingClosures(db: DB, scope: Scope, today = todayIST(), days = 30, limit = 5): Promise<ClosureLite[]> {
  if (!isStaff(scope)) return [];
  const rows = rowsOf<{ id: string; title: string; kind: string; date_from: string; date_to: string; branch_name: string }>(
    await db.execute(sql`
      select c.id, c.title, c.kind::text as kind, c.date_from::text as date_from, c.date_to::text as date_to, coalesce(br.name, 'All branches') as branch_name
      from closures c left join branches br on br.id = c.branch_id
      where c.status = 'published' and c.date_to >= ${today}::date and c.date_from <= ${addDays(today, days)}::date and (c.branch_id is null or ${inBranches(scope, "c.branch_id")})
      order by c.date_from, c.id limit ${Math.min(limit, 20)}`),
  );
  return rows.map((r) => ({ id: r.id, title: r.title, kind: r.kind, dateFrom: r.date_from, dateTo: r.date_to, branchName: r.branch_name }));
}

// ---------------------------------------------------------------------------------------------
// Student and parent (one StudentContext, produced by viewerContext: the single gate)
// ---------------------------------------------------------------------------------------------
export type MonthPoint = { month: string; classes: number; absent: number; percent: number | null };

/** The student's attendance for each of the last `months` months (all batches summed), from the monthly summary. One statement. */
export async function studentAttendanceTrend(db: DB, ctx: StudentContext, today = todayIST(), months = 6, scope?: Scope): Promise<MonthPoint[]> {
  const list = lastMonths(today, months);
  const rows = rowsOf<{ month: string; classes: number; absent: number }>(
    await db.execute(sql`select month, sum(classes)::int as classes, sum(absent)::int as absent from attendance_monthly where student_id = ${ctx.studentId}::uuid
      ${scope ? sql`and ${teachesBatch(scope, "attendance_monthly.batch_id")}` : sql``}
      and month in (${sql.join(list.map((m) => sql`${m}`), sql`, `)}) group by month`),
  );
  const by = new Map(rows.map((r) => [r.month, r]));
  return list.map((m) => ({ month: m, classes: by.get(m)?.classes ?? 0, absent: by.get(m)?.absent ?? 0, percent: by.has(m) ? attendedPercent(by.get(m)!.classes, by.get(m)!.absent) : null }));
}

export type SubjectProgress = { batchId: string; batchName: string; subject: string; total: number; covered: number };

/** Syllabus progress per subject for the student's batches (live units only), one grouped statement. */
export async function syllabusBySubject(db: DB, batchIds: string[]): Promise<SubjectProgress[]> {
  if (!batchIds.length) return [];
  const rows = rowsOf<{ batch_id: string; batch_name: string; subject: string; total: number; covered: number }>(
    await db.execute(sql`
      select u.batch_id, b.name as batch_name, u.subject, count(*)::int as total, (count(*) filter (where u.covered_at is not null))::int as covered
      from syllabus_units u join batches b on b.id = u.batch_id
      where u.batch_id in (${uuids(batchIds)}) and u.deleted_at is null and b.deleted_at is null
      group by u.batch_id, b.name, u.subject order by b.name, u.subject limit 40`),
  );
  return rows.map((r) => ({ batchId: r.batch_id, batchName: r.batch_name, subject: r.subject, total: r.total, covered: r.covered }));
}

export type LatestResult = { testId: string; title: string; batchName: string; endsAt: Date; score: number; max: number; rank: number; participants: number };

/** The student's newest published results (at most `limit`): only those few results are opened, not every test they ever took. */
export async function latestResults(db: DB, ctx: StudentContext, now = new Date(), limit = 3, preloaded?: Promise<Awaited<ReturnType<typeof studentTests>>>): Promise<LatestResult[]> {
  const done = (await (preloaded ?? studentTests(db, ctx, now))).filter((t) => t.state === "results").sort((a, b) => b.endsAt.getTime() - a.endsAt.getTime()).slice(0, limit);
  const batches = [...ctx.batchIds,...(ctx.testBatchIds ?? [])];
  if (!done.length || !batches.length) return [];
  // Home shows the released score and rank. Leave answer review to the result page.
  const rows = rowsOf<{id:string; score:number; max:number; rank:number; participants:number; expired:boolean}>(
    await db.execute(sql`
      with visible as (
        select id from tests where id in (${uuids(done.map(t=>t.id))}) and batch_id in (${uuids(batches)})
          and deleted_at is null and status='published' and results_published_at<=${now.toISOString()} and ends_at<=${now.toISOString()}
      ), ranked as (
        select test_id, student_id, coalesce(score_hundredths,0) score,
          rank() over (partition by test_id order by coalesce(score_hundredths,0) desc)::int rank,
          count(*) over (partition by test_id)::int participants
        from attempts where test_id in (select id from visible) and submitted_at is not null
      )
      select v.id,r.score,r.rank,r.participants,
        (select coalesce(sum(marks),0)::int from test_questions where test_id=v.id) max,
        exists(select from attempts where test_id=v.id and submitted_at is null and deadline_at<=${now.toISOString()}) expired
      from visible v left join ranked r on r.test_id=v.id and r.student_id=${ctx.studentId}::uuid`));
  const out = await Promise.all(done.map(async t => {
    const row = rows.find(r=>r.id===t.id);
    // Preserve the result page's automatic submission of expired attempts.
    return {t,r:row?.expired ? await studentResult(db,ctx,t.id,now) : row?.rank ? row : null};
  }));
  return out.flatMap(({ t, r }) => (r ? [{ testId: t.id, title: t.title, batchName: t.batchName, endsAt: t.endsAt, score: r.score, max: r.max, rank: r.rank, participants: r.participants }] : []));
}
