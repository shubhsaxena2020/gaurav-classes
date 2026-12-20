/**
 * Vetted metric catalogue (M-03): each metric is typed code with a fixed definition, a version and a fixed SQL shape. There is no free
 * query language: callers pick a metric id and typed parameters. Every answer carries provenance (rows, window, as-of, scope).
 *
 * Shared eligibility ("inactive students excluded"): student.active and not deleted, enrolment.status = 'active', batch not deleted,
 * branch live. Operational metrics (attendance, tests, fill) also need a live (active) batch; fee metrics keep a closed batch's dues.
 * Money is exact integer paise. All dates are IST calendar dates. The as-of date is also the LEDGER CUT-OFF: payments and refunds dated
 * after it are never counted (H5-13). Collections are a ledger of money actually received, so they are NOT filtered by the payer's current
 * active flag. Every private query runs in one statement with a transaction-local statement timeout and scope predicates inside the SQL.
 */
import { sql, type SQL } from "drizzle-orm";
import { attendancePercent } from "@/lib/attendance-rules";
import { addDays } from "@/lib/money";
import { audienceCond, resolveAudience, type Audience, type Category } from "./access";
import { denied, effectiveWindow, invalid, MAX_BATCH_ROWS, MetricUnavailable, num, provenance, round1, run, sample, windowOf, type MetricEnv, type MetricOutcome, type Window } from "./types";

export const OVERDUE_REMINDER_GRACE_DAYS = 3;
export const LOW_SCORE_PERCENT = 40;
export const ABSENCE_STREAK_DAYS = 3;
export const ABSENCE_LOOKBACK_DAYS = 60;
export const LIST_CAP = 20;

/** Active, in-audience enrolments of active students in live batches. Aliases: e (enrolments), s (students), b (batches). */
export const eligible = (a: Audience, o: { activeBatch?: boolean } = {}): SQL => sql`
  from enrolments e
  join students s on s.id = e.student_id and s.branch_id = e.branch_id and s.active and s.deleted_at is null and ${audienceCond(a, "s.branch_id", null)}
  join batches b on b.id = e.batch_id and b.branch_id = e.branch_id and b.deleted_at is null ${o.activeBatch ? sql`and b.active` : sql``} and ${audienceCond(a, "b.branch_id", "b.id")}
  where e.status = 'active' and ${audienceCond(a, "e.branch_id", "e.batch_id")}`;

/** Per-enrolment money position using the rules of src/server/fees.ts (payments fill instalments oldest-first), cut off at `today`. */
export const feeCte = (a: Audience, today: string): SQL => sql`
  base as (
    select e.id as enrolment_id, e.student_id, e.batch_id, e.branch_id, b.name as batch_name, s.name as student_name, e.total_fee_paise as total,
      coalesce((select sum(p.amount_paise) from payments p where p.enrolment_id = e.id and p.branch_id = e.branch_id and p.student_id = e.student_id and p.received_on <= ${today}::date), 0) as paid,
      coalesce((select sum(r.amount_paise) from refunds r where r.enrolment_id = e.id and r.branch_id = e.branch_id and r.refunded_on <= ${today}::date), 0) as refunded,
      coalesce((select sum(fi.amount_paise) from fee_instalments fi where fi.enrolment_id = e.id and fi.branch_id = e.branch_id and fi.due_on < ${today}::date), 0) as due_amt
    ${eligible(a)} and e.total_fee_paise > 0
  ), calc as (
    select *, total - (paid - refunded) as balance, greatest(0, due_amt - greatest(paid - refunded, 0)) as overdue from base
  )`;

async function gate<T>(env: MetricEnv, category: Category, batchId: string | undefined, fn: (a: Audience) => Promise<MetricOutcome<T>>): Promise<MetricOutcome<T>> {
  try {
    const acc = await resolveAudience(env.db, env.principal, category, batchId);
    if (!acc.ok) return denied(acc.reason);
    if (env.afterAudience) await env.afterAudience();
    return await fn(acc.audience);
  } catch (e) {
    if (e instanceof MetricUnavailable) return { ok: false, code: "unavailable", reason: e.message };
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------
// fees_due / fees_overdue
// ---------------------------------------------------------------------------------------------
export type FeesDue = { outstandingPaise: number; studentsWithBalance: number; enrolmentsWithBalance: number };
export const feesDue = (env: MetricEnv, o: { batchId?: string } = {}): Promise<MetricOutcome<FeesDue>> =>
  gate(env, "fees", o.batchId, async (a) => {
    const [r] = await run<{ outstanding: number; students: number; enrolments: number; ids: string[] | null }>(
      env.db,
      sql`with ${feeCte(a, env.today)} select coalesce(sum(balance) filter (where balance > 0), 0)::float8 as outstanding, count(distinct student_id) filter (where balance > 0)::int as students,
        count(*) filter (where balance > 0)::int as enrolments, (array_agg(enrolment_id::text order by enrolment_id) filter (where balance > 0))[1:50] as ids from calc`,
    );
    const value = { outstandingPaise: num(r?.outstanding), studentsWithBalance: num(r?.students), enrolmentsWithBalance: num(r?.enrolments) };
    return {
      ok: true,
      value,
      provenance: provenance(env, a, { metric: "fees_due", version: 2, window: null, sources: [sample("enrolments", value.enrolmentsWithBalance, r?.ids)], definition: "Sum over active enrolments with a fee of (total fee - (payments - refunds dated up to today)) where that is above zero." }),
    };
  });

export type FeesOverdue = { overduePaise: number; studentsOverdue: number; enrolmentsOverdue: number };
export const feesOverdue = (env: MetricEnv, o: { batchId?: string } = {}): Promise<MetricOutcome<FeesOverdue>> =>
  gate(env, "fees", o.batchId, async (a) => {
    const [r] = await run<{ overdue: number; students: number; enrolments: number; ids: string[] | null }>(
      env.db,
      sql`with ${feeCte(a, env.today)} select coalesce(sum(overdue), 0)::float8 as overdue, count(distinct student_id) filter (where overdue > 0)::int as students,
        count(*) filter (where overdue > 0)::int as enrolments, (array_agg(enrolment_id::text order by enrolment_id) filter (where overdue > 0))[1:50] as ids from calc`,
    );
    const value = { overduePaise: num(r?.overdue), studentsOverdue: num(r?.students), enrolmentsOverdue: num(r?.enrolments) };
    return {
      ok: true,
      value,
      provenance: provenance(env, a, { metric: "fees_overdue", version: 2, window: null, sources: [sample("enrolments", value.enrolmentsOverdue, r?.ids)], definition: "Per active enrolment: instalments due strictly before today (IST) minus net money received (payments - refunds dated up to today), never below zero; then summed." }),
    };
  });

// ---------------------------------------------------------------------------------------------
// collections (window)
// ---------------------------------------------------------------------------------------------
export type Collections = { receivedPaise: number; refundedPaise: number; netPaise: number; paymentCount: number; refundCount: number; byMode: { mode: string; netPaise: number }[]; byDay: { day: string; receivedPaise: number; refundedPaise: number; netPaise: number }[];
  /** Server-only: every branch with at least one ledger row in the window (from the same statement as the totals). */
  branchIds: string[] };
export function collections(env: MetricEnv, o: { from: string; to: string; batchId?: string }): Promise<MetricOutcome<Collections>> {
  const w = effectiveWindow(o, env.today);
  if (!w.ok) return Promise.resolve(invalid(w.reason));
  return gate(env, "fees", o.batchId, async (a) => {
    const win = w.window;
    // Payments and refunds are read in ONE statement (one snapshot), so a refund can never be subtracted for a payment the read did not see (H5-07).
    const rows = await run<{ k: string; day: string; mode: string; amt: number; n: number; ids: string[] | null; branches: string[] }>(
      env.db,
      sql`with led as (
          select 'p' as k, p.received_on as d, p.mode::text as m, p.amount_paise as a, p.id::text as id, p.branch_id::text as br
          from payments p join enrolments pe on pe.id = p.enrolment_id and pe.branch_id = p.branch_id and pe.student_id = p.student_id
          where p.received_on between ${win.from}::date and ${win.to}::date and ${audienceCond(a, "p.branch_id", null)} and ${audienceCond(a, "pe.branch_id", "pe.batch_id")}
          union all
          select 'r', r.refunded_on, r.mode::text, r.amount_paise, r.id::text, r.branch_id::text
          from refunds r join enrolments re on re.id = r.enrolment_id and re.branch_id = r.branch_id
            join payments rp on rp.id = r.payment_id and rp.branch_id = r.branch_id and rp.enrolment_id = r.enrolment_id
          where r.refunded_on between ${win.from}::date and ${win.to}::date and ${audienceCond(a, "r.branch_id", null)} and ${audienceCond(a, "re.branch_id", "re.batch_id")}
        )
        select k, d::text as day, m as mode, sum(a)::float8 as amt, count(*)::int as n, (array_agg(id order by id))[1:50] as ids, array_agg(distinct br) as branches from led group by k, d, m order by d, k, m`,
    );
    const days = new Map<string, { receivedPaise: number; refundedPaise: number }>();
    const modes = new Map<string, number>();
    let received = 0, refunded = 0, pn = 0, rn = 0;
    const pids: string[] = [], rids: string[] = [];
    const branchSet = new Set<string>();
    for (const x of rows) {
      for (const b of x.branches ?? []) branchSet.add(b);
      const d = days.get(x.day) ?? { receivedPaise: 0, refundedPaise: 0 };
      if (x.k === "p") { d.receivedPaise += num(x.amt); received += num(x.amt); pn += num(x.n); pids.push(...(x.ids ?? [])); modes.set(x.mode, (modes.get(x.mode) ?? 0) + num(x.amt)); }
      else { d.refundedPaise += num(x.amt); refunded += num(x.amt); rn += num(x.n); rids.push(...(x.ids ?? [])); modes.set(x.mode, (modes.get(x.mode) ?? 0) - num(x.amt)); }
      days.set(x.day, d);
    }
    const value: Collections = {
      receivedPaise: received, refundedPaise: refunded, netPaise: received - refunded, paymentCount: pn, refundCount: rn,
      byMode: [...modes].sort(([x], [y]) => x.localeCompare(y)).map(([mode, netPaise]) => ({ mode, netPaise })),
      byDay: [...days].sort(([x], [y]) => x.localeCompare(y)).map(([day, d]) => ({ day, ...d, netPaise: d.receivedPaise - d.refundedPaise })),
      branchIds: [...branchSet].sort(),
    };
    return {
      ok: true, value,
      provenance: provenance(env, a, { metric: "collections", version: 2, window: win, sources: [sample("payments", pn, pids.sort()), sample("refunds", rn, rids.sort())], definition: "Payments by received_on and refunds by refunded_on, inclusive IST dates, ending no later than today; net = received - refunded. One snapshot. Includes every payer, active or not." }),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// attendance_rate (window) : rule from src/lib/attendance-rules.ts
// ---------------------------------------------------------------------------------------------
export type AttendanceRate = {
  classes: number; absent: number; late: number; leave: number; medical: number; ratePercent: number | null;
  /** Distinct students across ALL batches (a student in two batches counts once). */
  students: number;
  /** Distinct class sheets that were scored. */
  sheets: number;
  batchesTruncated: boolean;
  perBatch: { batchId: string; batchName: string; classes: number; absent: number; ratePercent: number | null }[];
  /** Server-only: EVERY batch and branch behind the totals, from the same statement, independent of the perBatch display cap. */
  batchIds: string[];
  branchIds: string[];
};
type AttRow = { g: number; batch_id: string | null; batch_name: string | null; classes: number; absent: number; late: number; leave: number; medical: number; students: number; sheets: number; ids: string[] | null; all_batches: string[] | null; all_branches: string[] | null };
export function attendanceRate(env: MetricEnv, o: { from: string; to: string; batchId?: string }): Promise<MetricOutcome<AttendanceRate>> {
  const w = effectiveWindow(o, env.today);
  if (!w.ok) return Promise.resolve(invalid(w.reason));
  const win = w.window;
  return gate(env, "attendance", o.batchId, async (a) => {
    // GROUPING SETS gives the per-batch rows and one grand-total row (with a true distinct-student count) from the same statement.
    const rows = await run<AttRow>(
      env.db,
      sql`select grouping(e.batch_id)::int as g, e.batch_id::text as batch_id, b.name as batch_name, count(*)::int as classes, count(*) filter (where ex.code = 'absent')::int as absent,
          count(*) filter (where ex.code = 'late')::int as late, count(*) filter (where ex.code = 'leave')::int as "leave", count(*) filter (where ex.code = 'medical')::int as medical,
          count(distinct e.student_id)::int as students, count(distinct sh.id)::int as sheets, (array_agg(distinct sh.id::text))[1:50] as ids, array_agg(distinct e.batch_id::text) as all_batches, array_agg(distinct e.branch_id::text) as all_branches
        from enrolments e
          join students s on s.id = e.student_id and s.branch_id = e.branch_id and s.active and s.deleted_at is null and ${audienceCond(a, "s.branch_id", null)}
          join batches b on b.id = e.batch_id and b.branch_id = e.branch_id and b.deleted_at is null and b.active and ${audienceCond(a, "b.branch_id", "b.id")}
          join attendance_sheets sh on sh.batch_id = e.batch_id and sh.branch_id = e.branch_id and sh.counts and sh.sheet_date between ${win.from}::date and ${win.to}::date and sh.sheet_date >= e.joined_on
          left join attendance_exceptions ex on ex.sheet_id = sh.id and ex.student_id = e.student_id
        where e.status = 'active' and ${audienceCond(a, "e.branch_id", "e.batch_id")}
        group by grouping sets ((e.batch_id, b.name), ())
        order by g desc, b.name, e.batch_id limit ${MAX_BATCH_ROWS + 2}`,
    );
    const grand = rows.find((r) => r.g === 1);
    const per = rows.filter((r) => r.g === 0);
    const pct = (c: { classes: number; absent: number; late: number; leave: number; medical: number }) => attendancePercent(c.classes - c.absent - c.late - c.leave - c.medical, c.late, c.absent, c.leave, c.medical);
    const tot = grand ?? { classes: 0, absent: 0, late: 0, leave: 0, medical: 0, students: 0, sheets: 0, ids: [] as string[] | null, all_batches: [] as string[] | null, all_branches: [] as string[] | null };
    const value: AttendanceRate = {
      classes: tot.classes, absent: tot.absent, late: tot.late, leave: tot.leave, medical: tot.medical, ratePercent: pct(tot), students: tot.students, sheets: tot.sheets,
      batchesTruncated: per.length > MAX_BATCH_ROWS,
      perBatch: per.slice(0, MAX_BATCH_ROWS).map((r) => ({ batchId: r.batch_id as string, batchName: r.batch_name as string, classes: r.classes, absent: r.absent, ratePercent: pct(r) })),
      batchIds: [...(tot.all_batches ?? [])].sort(), branchIds: [...(tot.all_branches ?? [])].sort(),
    };
    return {
      ok: true, value,
      provenance: provenance(env, a, { metric: "attendance_rate", version: 2, window: win, sources: [sample("attendance_sheets", tot.sheets, tot.ids), { table: "student_classes", rows: tot.classes, ids: [], truncated: false }], definition: "Per active enrolment, every counted class sheet of its batch dated on or after the join date within the window (up to today); rate = (classes - absent) / classes (late, leave and medical count as attended). Student-classes are student x sheet pairs; students are distinct." }),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// absence_streaks : students absent on their last N consecutive class DAYS
// ---------------------------------------------------------------------------------------------
export type StreakRow = { enrolmentId: string; studentId: string; studentName: string; batchId: string; batchName: string; streakDays: number; lastClassOn: string };
export type AbsenceStreaks = { minDays: number; lookbackDays: number; total: number; rows: StreakRow[] };
export function absenceStreaks(env: MetricEnv, o: { minDays?: number; batchId?: string; limit?: number } = {}): Promise<MetricOutcome<AbsenceStreaks>> {
  const minDays = o.minDays ?? ABSENCE_STREAK_DAYS;
  if (!Number.isInteger(minDays) || minDays < 1 || minDays > ABSENCE_LOOKBACK_DAYS) return Promise.resolve(invalid("minDays must be a whole number from 1 to 60."));
  const limit = Math.min(Math.max(o.limit ?? LIST_CAP, 1), 100);
  return gate(env, "attendance", o.batchId, async (a) => {
    const since = addDays(env.today, -(ABSENCE_LOOKBACK_DAYS - 1));
    // A class day is "absent" only if the student was marked absent on EVERY counted sheet of that day; an unmarked sheet means present (H5-06).
    const rows = await run<{ enrolment_id: string; student_id: string; student_name: string; batch_id: string; batch_name: string; streak: number; last_on: string; total: number }>(
      env.db,
      sql`with days as (
          select e.id as enrolment_id, e.student_id, e.batch_id, b.name as batch_name, s.name as student_name, sh.sheet_date,
            bool_and(coalesce(ex.code = 'absent', false)) as all_absent
          from enrolments e
          join students s on s.id = e.student_id and s.branch_id = e.branch_id and s.active and s.deleted_at is null and ${audienceCond(a, "s.branch_id", null)}
          join batches b on b.id = e.batch_id and b.branch_id = e.branch_id and b.deleted_at is null and b.active and ${audienceCond(a, "b.branch_id", "b.id")}
          join attendance_sheets sh on sh.batch_id = e.batch_id and sh.branch_id = e.branch_id and sh.counts and sh.sheet_date between ${since}::date and ${env.today}::date and sh.sheet_date >= e.joined_on
          left join attendance_exceptions ex on ex.sheet_id = sh.id and ex.student_id = e.student_id
          where e.status = 'active' and ${audienceCond(a, "e.branch_id", "e.batch_id")}
          group by e.id, e.student_id, e.batch_id, b.name, s.name, sh.sheet_date
        ), ranked as (
          select *, row_number() over (partition by enrolment_id order by sheet_date desc) as rn from days
        ), streaks as (
          select enrolment_id, student_id, student_name, batch_id, batch_name, coalesce(min(rn) filter (where not all_absent) - 1, count(*))::int as streak, max(sheet_date)::text as last_on from ranked
          group by enrolment_id, student_id, student_name, batch_id, batch_name
        )
        select enrolment_id::text, student_id::text, student_name, batch_id::text, batch_name, streak, last_on, (count(*) over ())::int as total
        from streaks where streak >= ${minDays} order by streak desc, student_name, enrolment_id limit ${limit}`,
    );
    const total = rows[0]?.total ?? 0;
    const value: AbsenceStreaks = {
      minDays, lookbackDays: ABSENCE_LOOKBACK_DAYS, total,
      rows: rows.map((r) => ({ enrolmentId: r.enrolment_id, studentId: r.student_id, studentName: r.student_name, batchId: r.batch_id, batchName: r.batch_name, streakDays: r.streak, lastClassOn: r.last_on })),
    };
    return {
      ok: true, value,
      provenance: provenance(env, a, { metric: "absence_streaks", version: 2, window: windowOf({ from: since, to: env.today }), sources: [sample("enrolments", total, value.rows.map((r) => r.enrolmentId))], definition: `Active enrolments whose most recent counted class days (distinct dates, last ${ABSENCE_LOOKBACK_DAYS} days, since joining) are all absent for at least ${minDays} days in a row; a day with any sheet where the student was not marked absent, or a late, leave or medical day, ends the streak.` }),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// test_score_trend and low scores
// ---------------------------------------------------------------------------------------------
/** Submitted attempts on published tests in [from, to] (IST submission date), as a % of the test's total marks, counted only while the student was enrolled. */
const attemptCte = (a: Audience, from: string, to: string): SQL => sql`
  att as (
    select at.id as attempt_id, at.student_id, at.batch_id, at.test_id, at.submitted_at, (at.submitted_at at time zone 'Asia/Kolkata')::date as on_day,
      (at.score_hundredths / 100.0) * 100.0 / nullif((select sum(tq.marks) from test_questions tq where tq.test_id = at.test_id), 0) as pct,
      s.name as student_name, b.name as batch_name, t.title as test_title
    from attempts at
    join tests t on t.id = at.test_id and t.batch_id = at.batch_id and t.branch_id = at.branch_id and t.status = 'published' and t.deleted_at is null and ${audienceCond(a, "t.branch_id", "t.batch_id")}
    join enrolments e on e.student_id = at.student_id and e.batch_id = at.batch_id and e.branch_id = at.branch_id and e.status = 'active' and e.joined_on <= (at.submitted_at at time zone 'Asia/Kolkata')::date and ${audienceCond(a, "e.branch_id", "e.batch_id")}
    join students s on s.id = at.student_id and s.branch_id = at.branch_id and s.active and s.deleted_at is null and ${audienceCond(a, "s.branch_id", null)}
    join batches b on b.id = at.batch_id and b.branch_id = at.branch_id and b.deleted_at is null and b.active and ${audienceCond(a, "b.branch_id", "b.id")}
    where at.submitted_at is not null and at.score_hundredths is not null and ${audienceCond(a, "at.branch_id", "at.batch_id")}
      and (at.submitted_at at time zone 'Asia/Kolkata')::date between ${from}::date and ${to}::date
  )`;

export type ScoreTrend = { current: { attempts: number; avgPercent: number | null }; previous: { attempts: number; avgPercent: number | null }; deltaPoints: number | null; batchesTruncated: boolean; perBatch: { batchId: string; batchName: string; attempts: number; avgPercent: number | null; previousAvgPercent: number | null }[] };
export function testScoreTrend(env: MetricEnv, o: { days?: number; batchId?: string } = {}): Promise<MetricOutcome<ScoreTrend>> {
  const days = o.days ?? 30;
  if (!Number.isInteger(days) || days < 1 || days > 180) return Promise.resolve(invalid("days must be a whole number from 1 to 180."));
  return gate(env, "tests", o.batchId, async (a) => {
    const curFrom = addDays(env.today, -(days - 1));
    const prevFrom = addDays(curFrom, -days);
    const prevTo = addDays(curFrom, -1);
    const rows = await run<{ g: number; batch_id: string | null; batch_name: string | null; cur_n: number; cur_sum: number; prev_n: number; prev_sum: number; ids: string[] | null }>(
      env.db,
      sql`with ${attemptCte(a, prevFrom, env.today)} select grouping(batch_id)::int as g, batch_id::text, batch_name,
          count(*) filter (where on_day >= ${curFrom}::date and pct is not null)::int as cur_n, coalesce(sum(pct) filter (where on_day >= ${curFrom}::date), 0)::float8 as cur_sum,
          count(*) filter (where on_day <= ${prevTo}::date and pct is not null)::int as prev_n, coalesce(sum(pct) filter (where on_day <= ${prevTo}::date), 0)::float8 as prev_sum,
          (array_agg(attempt_id::text order by attempt_id) filter (where pct is not null))[1:50] as ids
        from att group by grouping sets ((batch_id, batch_name), ()) order by g desc, batch_name, batch_id limit ${MAX_BATCH_ROWS + 2}`,
    );
    const avg = (s: number, n: number) => (n ? round1(s / n) : null);
    const grand = rows.find((r) => r.g === 1);
    const per = rows.filter((r) => r.g === 0);
    const cn = grand?.cur_n ?? 0, pn = grand?.prev_n ?? 0;
    const cur = avg(num(grand?.cur_sum), cn), prev = avg(num(grand?.prev_sum), pn);
    const value: ScoreTrend = {
      current: { attempts: cn, avgPercent: cur }, previous: { attempts: pn, avgPercent: prev }, deltaPoints: cur !== null && prev !== null ? round1(cur - prev) : null,
      batchesTruncated: per.length > MAX_BATCH_ROWS,
      perBatch: per.slice(0, MAX_BATCH_ROWS).map((r) => ({ batchId: r.batch_id as string, batchName: r.batch_name as string, attempts: r.cur_n, avgPercent: avg(num(r.cur_sum), r.cur_n), previousAvgPercent: avg(num(r.prev_sum), r.prev_n) })),
    };
    return {
      ok: true, value,
      provenance: provenance(env, a, { metric: "test_score_trend", version: 2, window: windowOf({ from: prevFrom, to: env.today }), sources: [sample("attempts", cn + pn, grand?.ids)], definition: `Mean of attempt scores (as % of the test's total marks) for submitted attempts on published tests made while enrolled, by IST submission date: last ${days} days vs the ${days} days before; delta in percentage points.` }),
    };
  });
}

export type LowScoreRow = { studentId: string; studentName: string; batchId: string; batchName: string; testTitle: string; percent: number; submittedOn: string };
export type LowScores = { thresholdPercent: number; windowDays: number; total: number; rows: LowScoreRow[] };
/** Students whose LATEST submitted attempt (by exact submission time) in the window scored below the threshold. */
export function lowScores(env: MetricEnv, o: { days?: number; thresholdPercent?: number; batchId?: string; limit?: number } = {}): Promise<MetricOutcome<LowScores>> {
  const days = o.days ?? 30, threshold = o.thresholdPercent ?? LOW_SCORE_PERCENT;
  if (!Number.isInteger(days) || days < 1 || days > 180) return Promise.resolve(invalid("days must be a whole number from 1 to 180."));
  if (!(threshold > 0 && threshold <= 100)) return Promise.resolve(invalid("thresholdPercent must be above 0 and at most 100."));
  const limit = Math.min(Math.max(o.limit ?? LIST_CAP, 1), 100);
  return gate(env, "tests", o.batchId, async (a) => {
    const from = addDays(env.today, -(days - 1));
    const rows = await run<{ attempt_id: string; student_id: string; student_name: string; batch_id: string; batch_name: string; test_title: string; pct: number; on_day: string; total: number }>(
      env.db,
      sql`with ${attemptCte(a, from, env.today)}, latest as (
          select distinct on (student_id, batch_id) * from att where pct is not null order by student_id, batch_id, submitted_at desc, attempt_id desc
        )
        select attempt_id::text, student_id::text, student_name, batch_id::text, batch_name, test_title, round(pct::numeric, 1)::float8 as pct, on_day::text, (count(*) over ())::int as total
        from latest where pct < ${threshold} order by pct, student_name, student_id limit ${limit}`,
    );
    const total = rows[0]?.total ?? 0;
    const value: LowScores = { thresholdPercent: threshold, windowDays: days, total, rows: rows.map((r) => ({ studentId: r.student_id, studentName: r.student_name, batchId: r.batch_id, batchName: r.batch_name, testTitle: r.test_title, percent: num(r.pct), submittedOn: r.on_day })) };
    return {
      ok: true, value,
      provenance: provenance(env, a, { metric: "low_scores", version: 2, window: windowOf({ from, to: env.today }), sources: [sample("attempts", total, rows.map((r) => r.attempt_id))], definition: `Active students whose most recent submitted attempt (exact submission time; published tests, made while enrolled, last ${days} days, IST) scored below ${threshold}% of total marks.` }),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// batch_fill
// ---------------------------------------------------------------------------------------------
export type BatchFill = { batchesTruncated: boolean; batches: { batchId: string; batchName: string; capacity: number; enrolled: number; fillPercent: number | null }[]; totalCapacity: number; totalEnrolled: number; fillPercent: number | null };
export const batchFill = (env: MetricEnv, o: { batchId?: string } = {}): Promise<MetricOutcome<BatchFill>> =>
  gate(env, "batches", o.batchId, async (a) => {
    const rows = await run<{ id: string; name: string; capacity: number; enrolled: number; n_all: number; cap_all: number; enr_all: number }>(
      env.db,
      sql`select b.id::text, b.name, b.capacity, x.enrolled, (count(*) over ())::int as n_all, (sum(b.capacity) over ())::float8 as cap_all, (sum(x.enrolled) over ())::float8 as enr_all
        from batches b
        cross join lateral (select count(*)::int as enrolled from enrolments e join students s on s.id = e.student_id and s.branch_id = e.branch_id and s.active and s.deleted_at is null where e.batch_id = b.id and e.branch_id = b.branch_id and e.status = 'active') x
        where b.deleted_at is null and b.active and ${audienceCond(a, "b.branch_id", "b.id")} order by b.name, b.id limit ${MAX_BATCH_ROWS}`,
    );
    const batches = rows.map((r) => ({ batchId: r.id, batchName: r.name, capacity: r.capacity, enrolled: r.enrolled, fillPercent: r.capacity > 0 ? round1((r.enrolled * 100) / r.capacity) : null }));
    const totalCapacity = num(rows[0]?.cap_all), totalEnrolled = num(rows[0]?.enr_all), all = rows[0]?.n_all ?? 0;
    const value: BatchFill = { batchesTruncated: all > batches.length, batches, totalCapacity, totalEnrolled, fillPercent: totalCapacity > 0 ? round1((totalEnrolled * 100) / totalCapacity) : null };
    return {
      ok: true, value,
      provenance: provenance(env, a, { metric: "batch_fill", version: 2, window: null, sources: [sample("batches", all, batches.map((b) => b.batchId))], definition: "Per live, active batch: active enrolments of active students divided by capacity. Totals cover every batch; the list is capped." }),
    };
  });

export type { Window };
