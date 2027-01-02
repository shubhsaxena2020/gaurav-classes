import { and, eq, gte, lte, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { branches, collectionsDaily } from "@/db/schema";
import { UserError } from "@/lib/errors";
import { isRealDate } from "@/lib/money";
import { workableBatches } from "./access";
import { attendancePercent, execRows, LOW_ATTENDANCE_PERCENT, LOW_SQL, monthRange } from "./attendance";
import { afterCursor, decodeCursor, finishPage, pageSize, type Page } from "./paging";
import { branchCond, type Scope } from "./scope";

export type ReportKind = "collections" | "dues" | "attendance" | "tests";
export const isReportKind = (k: unknown): k is ReportKind => k === "collections" || k === "dues" || k === "attendance" || k === "tests";

const isDate = isRealDate;
const isMonth = (s: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

// ---------------------------------------------------------------------------------------------
// Collections: money received minus money refunded, by day, branch and payment mode.
// ---------------------------------------------------------------------------------------------
export type CollectionRow = { date: string; branchId: string; branchName: string; mode: string; payments: number; receivedPaise: number; refundedPaise: number; netPaise: number };
export type CollectionsReport = {
  from: string;
  to: string;
  rows: CollectionRow[];
  /** True when `limit` cut the day rows short (the totals below always cover every day). */
  truncated: boolean;
  byMode: { mode: string; netPaise: number }[];
  byBranch: { branchId: string; branchName: string; netPaise: number }[];
  totals: { payments: number; receivedPaise: number; refundedPaise: number; netPaise: number };
};

/**
 * Collections for a date range, read from the daily summary (collections_daily): one row per branch, day and mode, so a year is a few thousand rows and
 * the cost does not grow with the number of payments. Totals, by-mode and by-branch are SQL aggregates over the same rows. `limit` caps the day rows shown.
 */
export async function collectionsReport(db: DB, scope: Scope, opts: { from: string; to: string; branchId?: string; limit?: number }): Promise<CollectionsReport> {
  if (!isDate(opts.from) || !isDate(opts.to) || opts.from > opts.to) throw new UserError("Pick a valid date range.");
  const where = and(branchCond(scope, collectionsDaily.branchId), opts.branchId ? eq(collectionsDaily.branchId, opts.branchId) : undefined, gte(collectionsDaily.day, opts.from), lte(collectionsDaily.day, opts.to));
  // Limit only the detailed rows. All totals use the full, scoped daily summary in the same snapshot.
  const [report] = execRows<{
    rows: { date: string; branchId: string; branchName: string; mode: string; payments: number; received: number; refunded: number }[];
    modes: { mode: string; net: number; n: number; received: number; refunded: number }[];
    branches: { branchId: string; branchName: string; net: number }[];
  }>(await db.execute(sql`
    with daily as materialized (
      select ${collectionsDaily.day} as date, ${collectionsDaily.branchId} as "branchId", ${branches.name} as "branchName",
        ${collectionsDaily.mode}::text as mode, receipts as payments, received_paise as received, refunded_paise as refunded
      from ${collectionsDaily} join ${branches} on ${branches.id} = ${collectionsDaily.branchId} where ${where}
    ), details as (
      select * from daily order by date, "branchName", mode limit ${opts.limit ? opts.limit + 1 : 1_000_000}
    ), modes as (
      select mode, sum(payments) n, sum(received) received, sum(refunded) refunded, sum(received-refunded) net from daily group by mode
    ), centres as (
      select "branchId", "branchName", sum(received-refunded) net from daily group by 1,2
    )
    select coalesce((select json_agg(details order by date,"branchName",mode) from details),'[]') as rows,
      coalesce((select json_agg(modes) from modes),'[]') as modes,
      coalesce((select json_agg(centres order by "branchName") from centres),'[]') as branches`));
  const { rows, modes, branches: byBranchRows } = report;
  const truncated = !!opts.limit && rows.length > opts.limit;
  const shown = (truncated ? rows.slice(0, opts.limit) : rows).map((r) => ({ date: r.date, branchId: r.branchId, branchName: r.branchName, mode: r.mode, payments: r.payments, receivedPaise: r.received, refundedPaise: r.refunded, netPaise: r.received - r.refunded }));
  const sum = (k: "n" | "received" | "refunded") => modes.reduce((a, m) => a + Number(m[k]), 0);
  return {
    from: opts.from,
    to: opts.to,
    rows: shown,
    truncated,
    byMode: modes.map((m) => ({ mode: m.mode, netPaise: Number(m.net) })).sort((a, b) => a.mode.localeCompare(b.mode)),
    byBranch: byBranchRows.map((b) => ({ branchId: b.branchId, branchName: b.branchName, netPaise: Number(b.net) })),
    totals: { payments: sum("n"), receivedPaise: sum("received"), refundedPaise: sum("refunded"), netPaise: sum("received") - sum("refunded") },
  };
}

// ---------------------------------------------------------------------------------------------
// Attendance by batch for a month.
// ---------------------------------------------------------------------------------------------
export type AttendanceReportRow = { batchId: string; batchName: string; branchName: string; studentId: string; student: string; present: number; late: number; absent: number; leave: number; medical: number; classes: number; percent: number | null; low: boolean };
export type AttendanceReport = {
  month: string;
  batches: { batchId: string; batchName: string; branchName: string; sessions: number; students: number; percent: number | null; lowCount: number }[];
  rows: AttendanceReportRow[];
  /** True when `limit` cut the student rows short. */
  truncated: boolean;
};

/**
 * Attendance by batch for a month, straight from the summary table: one query for the per-batch totals, one for the class counts and one for the
 * student rows, however many batches there are. `lowOnly` keeps just the students below the line (what the report page lists); `limit` caps the rows.
 */
export async function attendanceReport(db: DB, scope: Scope, opts: { month: string; branchId?: string; lowOnly?: boolean; limit?: number }): Promise<AttendanceReport> {
  if (!isMonth(opts.month)) throw new UserError("Pick a valid month.");
  const list = (await workableBatches(db, scope)).filter((b) => !opts.branchId || b.branchId === opts.branchId);
  if (!list.length) return { month: opts.month, batches: [], rows: [], truncated: false };
  const ids = sql.join(list.map((b) => sql`${b.id}::uuid`), sql`, `);
  const { from, to } = monthRange(opts.month);
  const limit = opts.limit ? opts.limit + 1 : null;
  const [totals, sessions, studentRows] = await Promise.all([
    db.execute(sql`
      select m.batch_id, count(*)::int as students, sum(m.present)::int as present, sum(m.late)::int as late, sum(m.absent)::int as absent, sum(m.leave)::int as leave, sum(m.medical)::int as medical,
             (count(*) filter (where ${LOW_SQL}))::int as low
      from attendance_monthly m join students st on st.id = m.student_id and st.active and st.deleted_at is null
      where m.month = ${opts.month} and m.batch_id in (${ids}) group by m.batch_id`),
    db.execute(sql`select batch_id, count(*)::int as n from attendance_sheets where counts and sheet_date between ${from}::date and ${to}::date and batch_id in (${ids}) group by batch_id`),
    db.execute(sql`
      select m.batch_id, m.student_id, st.name as student, m.classes, m.present, m.late, m.absent, m.leave, m.medical
      from attendance_monthly m join students st on st.id = m.student_id and st.active and st.deleted_at is null
      join batches b on b.id = m.batch_id
      where m.month = ${opts.month} and m.batch_id in (${ids}) ${opts.lowOnly ? sql`and ${LOW_SQL}` : sql``}
      order by b.name, st.name, m.student_id ${limit ? sql`limit ${limit}` : sql``}`),
  ]);
  type T = { batch_id: string; students: number; present: number; late: number; absent: number; leave: number; medical: number; low: number };
  const totalBy = new Map(execRows<T>(totals).map((r) => [r.batch_id, r]));
  const sessionBy = new Map(execRows<{ batch_id: string; n: number }>(sessions).map((r) => [r.batch_id, Number(r.n)]));
  const byId = new Map(list.map((b) => [b.id, b]));
  const batchesOut = list.map((b) => {
    const t = totalBy.get(b.id);
    return { batchId: b.id, batchName: b.name, branchName: b.branchName, sessions: sessionBy.get(b.id) ?? 0, students: Number(t?.students ?? 0), percent: t ? attendancePercent(Number(t.present), Number(t.late), Number(t.absent), Number(t.leave), Number(t.medical)) : null, lowCount: Number(t?.low ?? 0) };
  });
  let raw = execRows<{ batch_id: string; student_id: string; student: string; classes: number; present: number; late: number; absent: number; leave: number; medical: number }>(studentRows);
  const truncated = !!opts.limit && raw.length > opts.limit;
  if (truncated) raw = raw.slice(0, opts.limit);
  const rows: AttendanceReportRow[] = raw.map((r) => {
    const b = byId.get(r.batch_id)!;
    const percent = attendancePercent(r.present, r.late, r.absent, r.leave, r.medical);
    return { batchId: b.id, batchName: b.name, branchName: b.branchName, studentId: r.student_id, student: r.student, present: r.present, late: r.late, absent: r.absent, leave: r.leave, medical: r.medical, classes: r.classes, percent, low: percent !== null && percent < LOW_ATTENDANCE_PERCENT };
  });
  return { month: opts.month, batches: batchesOut, rows, truncated };
}

// ---------------------------------------------------------------------------------------------
// Tests: per-test and per-batch results, from test_stats (one row per test that has at least one submitted attempt).
// ---------------------------------------------------------------------------------------------
export type TestReportRow = { testId: string; title: string; batchId: string; batchName: string; branchName: string; endsAt: Date; attempts: number; averageHundredths: number; highestHundredths: number; passed: number; maxMarksHundredths: number };
export type TestBatchRow = { batchId: string; batchName: string; branchName: string; tests: number; attempts: number; averageHundredths: number; highestHundredths: number; passed: number };
export type TestsReport = { from: string; to: string; page: Page<TestReportRow>; batches: TestBatchRow[]; totals: { tests: number; attempts: number; passed: number } };

/** Tests whose window closed in [from, to], newest first, keyset-paged on (ends_at, id); plus a per-batch roll-up and totals over the whole range. */
export async function testsReport(db: DB, scope: Scope, opts: { from: string; to: string; branchId?: string; cursor?: string; size?: number }): Promise<TestsReport> {
  if (!isDate(opts.from) || !isDate(opts.to) || opts.from > opts.to) throw new UserError("Pick a valid date range.");
  const size = pageSize(opts.size);
  const cursor = decodeCursor(opts.cursor, 2);
  const range = sql`t.ends_at >= ${opts.from}::date and t.ends_at < (${opts.to}::date + 1) and t.deleted_at is null`;
  const ids = scope.branchIds.map((id) => sql`${id}::uuid`);
  const scoped = sql`${scope.all ? sql`true` : ids.length ? sql`ts.branch_id in (${sql.join(ids, sql`, `)})` : sql`false`} ${opts.branchId ? sql`and ts.branch_id = ${opts.branchId}::uuid` : sql``}`;
  const [rows, perBatch, tot] = await Promise.all([
    db.execute(sql`
      select t.id as test_id, t.title, t.batch_id, b.name as batch_name, br.name as branch_name, t.ends_at, ts.attempts, ts.score_sum, ts.highest, ts.passed, ts.max_marks
      from test_stats ts join tests t on t.id = ts.test_id join batches b on b.id = t.batch_id join branches br on br.id = t.branch_id
      where ${range} and ${scoped} ${cursor ? sql`and ${afterCursor([sql`t.ends_at`, sql`t.id`], cursor, "desc", ["timestamptz", "uuid"])}` : sql``}
      order by t.ends_at desc, t.id desc limit ${size + 1}`),
    db.execute(sql`
      select t.batch_id, b.name as batch_name, br.name as branch_name, count(*)::int as tests, sum(ts.attempts)::bigint as attempts, sum(ts.score_sum)::bigint as score_sum, max(ts.highest) as highest, sum(ts.passed)::bigint as passed
      from test_stats ts join tests t on t.id = ts.test_id join batches b on b.id = t.batch_id join branches br on br.id = t.branch_id
      where ${range} and ${scoped} group by t.batch_id, b.name, br.name order by br.name, b.name limit 100`),
    db.execute(sql`select count(*)::int as tests, coalesce(sum(ts.attempts), 0)::bigint as attempts, coalesce(sum(ts.passed), 0)::bigint as passed from test_stats ts join tests t on t.id = ts.test_id where ${range} and ${scoped}`),
  ]);
  type R = { test_id: string; title: string; batch_id: string; batch_name: string; branch_name: string; ends_at: string | Date; attempts: number; score_sum: string; highest: number; passed: number; max_marks: number };
  const list = execRows<R>(rows).map((r): TestReportRow => ({ testId: r.test_id, title: r.title, batchId: r.batch_id, batchName: r.batch_name, branchName: r.branch_name, endsAt: new Date(r.ends_at), attempts: r.attempts, averageHundredths: r.attempts ? Math.round(Number(r.score_sum) / r.attempts) : 0, highestHundredths: r.highest, passed: r.passed, maxMarksHundredths: r.max_marks }));
  const page = finishPage(list, size, (r) => [r.endsAt.toISOString(), r.testId]);
  const t = execRows<{ tests: number; attempts: string; passed: string }>(tot)[0];
  return {
    from: opts.from,
    to: opts.to,
    page,
    batches: execRows<{ batch_id: string; batch_name: string; branch_name: string; tests: number; attempts: string; score_sum: string; highest: number; passed: string }>(perBatch).map((b) => ({ batchId: b.batch_id, batchName: b.batch_name, branchName: b.branch_name, tests: b.tests, attempts: Number(b.attempts), averageHundredths: Number(b.attempts) ? Math.round(Number(b.score_sum) / Number(b.attempts)) : 0, highestHundredths: b.highest, passed: Number(b.passed) })),
    totals: { tests: t.tests, attempts: Number(t.attempts), passed: Number(t.passed) },
  };
}

export { exportCsv } from "./report-export";
