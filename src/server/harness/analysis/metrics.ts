/**
 * Vetted metric catalogue (M-03): each metric is typed code with a fixed definition, a version and a fixed SQL shape. There is no free
 * query language: callers pick a metric id and typed parameters. Every answer carries provenance (rows, window, as-of, scope).
 *
 * Shared eligibility ("inactive students excluded"): student.active and not deleted, enrolment.status = 'active', batch not deleted.
 * Money is exact integer paise. All dates are IST calendar dates. Collections are a ledger of money actually received, so they are
 * NOT filtered by the payer's current active flag (money received from a student who later left is still money received).
 */
import { sql, type SQL } from "drizzle-orm";
import { attendancePercent } from "@/lib/attendance-rules";
import { addDays } from "@/lib/money";
import { audienceCond, resolveAudience, type Audience, type Category } from "./access";
import { checkWindow, denied, invalid, num, provenance, round1, run, sample, windowOf, type MetricEnv, type MetricOutcome, type Window } from "./types";

export const OVERDUE_REMINDER_GRACE_DAYS = 3;
export const LOW_SCORE_PERCENT = 40;
export const ABSENCE_STREAK_DAYS = 3;
export const ABSENCE_LOOKBACK_DAYS = 60;
export const LIST_CAP = 20;

/** Active, in-audience enrolments of active students in live batches. Aliases: e (enrolments), s (students), b (batches). */
export const eligible = (a: Audience): SQL => sql`
  from enrolments e
  join students s on s.id = e.student_id and s.active and s.deleted_at is null and ${audienceCond(a, "s.branch_id", null)}
  join batches b on b.id = e.batch_id and b.deleted_at is null and ${audienceCond(a, "b.branch_id", "b.id")}
  where e.status = 'active' and ${audienceCond(a, "e.branch_id", "e.batch_id")}`;

/** Per-enrolment money position using the same rules as src/server/fees.ts (payments fill instalments oldest-first). */
export const feeCte = (a: Audience, today: string): SQL => sql`
  base as (
    select e.id as enrolment_id, e.student_id, e.batch_id, e.branch_id, b.name as batch_name, s.name as student_name, e.total_fee_paise as total,
      coalesce((select sum(p.amount_paise) from payments p where p.enrolment_id = e.id), 0) as paid,
      coalesce((select sum(r.amount_paise) from refunds r where r.enrolment_id = e.id), 0) as refunded,
      coalesce((select sum(fi.amount_paise) from fee_instalments fi where fi.enrolment_id = e.id and fi.due_on < ${today}::date), 0) as due_amt
    ${eligible(a)} and e.total_fee_paise > 0
  ), calc as (
    select *, total - (paid - refunded) as balance, greatest(0, due_amt - greatest(paid - refunded, 0)) as overdue from base
  )`;

async function gate<T>(env: MetricEnv, category: Category, batchId: string | undefined, fn: (a: Audience) => Promise<MetricOutcome<T>>): Promise<MetricOutcome<T>> {
  const acc = await resolveAudience(env.db, env.principal, category, batchId);
  if (!acc.ok) return denied(acc.reason);
  return fn(acc.audience);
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
        count(*) filter (where balance > 0)::int as enrolments, (array_agg(enrolment_id order by enrolment_id) filter (where balance > 0))[1:50] as ids from calc`,
    );
    const value = { outstandingPaise: num(r?.outstanding), studentsWithBalance: num(r?.students), enrolmentsWithBalance: num(r?.enrolments) };
    return {
      ok: true,
      value,
      provenance: provenance(env, a, { metric: "fees_due", version: 1, window: null, sources: [sample("enrolments", value.enrolmentsWithBalance, r?.ids)], definition: "Sum over active enrolments with a fee of (total fee - (payments - refunds)) where that is above zero." }),
    };
  });

export type FeesOverdue = { overduePaise: number; studentsOverdue: number; enrolmentsOverdue: number };
export const feesOverdue = (env: MetricEnv, o: { batchId?: string } = {}): Promise<MetricOutcome<FeesOverdue>> =>
  gate(env, "fees", o.batchId, async (a) => {
    const [r] = await run<{ overdue: number; students: number; enrolments: number; ids: string[] | null }>(
      env.db,
      sql`with ${feeCte(a, env.today)} select coalesce(sum(overdue), 0)::float8 as overdue, count(distinct student_id) filter (where overdue > 0)::int as students,
        count(*) filter (where overdue > 0)::int as enrolments, (array_agg(enrolment_id order by enrolment_id) filter (where overdue > 0))[1:50] as ids from calc`,
    );
    const value = { overduePaise: num(r?.overdue), studentsOverdue: num(r?.students), enrolmentsOverdue: num(r?.enrolments) };
    return {
      ok: true,
      value,
      provenance: provenance(env, a, { metric: "fees_overdue", version: 1, window: null, sources: [sample("enrolments", value.enrolmentsOverdue, r?.ids)], definition: "Per active enrolment: instalments due strictly before today (IST) minus net money received (payments - refunds), never below zero; then summed." }),
    };
  });

// ---------------------------------------------------------------------------------------------
// collections (window)
// ---------------------------------------------------------------------------------------------
export type Collections = { receivedPaise: number; refundedPaise: number; netPaise: number; paymentCount: number; refundCount: number; byMode: { mode: string; netPaise: number }[]; byDay: { day: string; receivedPaise: number; refundedPaise: number; netPaise: number }[] };
export function collections(env: MetricEnv, o: { from: string; to: string; batchId?: string }): Promise<MetricOutcome<Collections>> {
  const bad = checkWindow(o);
  if (bad) return Promise.resolve(invalid(bad));
  return gate(env, "fees", o.batchId, async (a) => {
    // Payments and refunds reach the audience through their own branch column AND through the enrolment's batch (the batch narrowing).
    const payScope = sql`${audienceCond(a, "p.branch_id", null)} and ${audienceCond(a, "pe.branch_id", "pe.batch_id")}`;
    const refScope = sql`${audienceCond(a, "r.branch_id", null)} and ${audienceCond(a, "re.branch_id", "re.batch_id")}`;
    const pays = await run<{ day: string; mode: string; amt: number; n: number; ids: string[] | null }>(
      env.db,
      sql`select p.received_on::text as day, p.mode::text as mode, sum(p.amount_paise)::float8 as amt, count(*)::int as n, (array_agg(p.id::text order by p.id))[1:50] as ids
        from payments p join enrolments pe on pe.id = p.enrolment_id where p.received_on between ${o.from}::date and ${o.to}::date and ${payScope} group by 1, 2`,
    );
    const refs = await run<{ day: string; mode: string; amt: number; n: number; ids: string[] | null }>(
      env.db,
      sql`select r.refunded_on::text as day, r.mode::text as mode, sum(r.amount_paise)::float8 as amt, count(*)::int as n, (array_agg(r.id::text order by r.id))[1:50] as ids
        from refunds r join enrolments re on re.id = r.enrolment_id where r.refunded_on between ${o.from}::date and ${o.to}::date and ${refScope} group by 1, 2`,
    );
    const days = new Map<string, { receivedPaise: number; refundedPaise: number }>();
    const modes = new Map<string, number>();
    let received = 0, refunded = 0, pn = 0, rn = 0;
    const pids: string[] = [], rids: string[] = [];
    for (const x of pays) {
      const d = days.get(x.day) ?? { receivedPaise: 0, refundedPaise: 0 };
      d.receivedPaise += num(x.amt); days.set(x.day, d);
      modes.set(x.mode, (modes.get(x.mode) ?? 0) + num(x.amt));
      received += num(x.amt); pn += num(x.n); pids.push(...(x.ids ?? []));
    }
    for (const x of refs) {
      const d = days.get(x.day) ?? { receivedPaise: 0, refundedPaise: 0 };
      d.refundedPaise += num(x.amt); days.set(x.day, d);
      modes.set(x.mode, (modes.get(x.mode) ?? 0) - num(x.amt));
      refunded += num(x.amt); rn += num(x.n); rids.push(...(x.ids ?? []));
    }
    const value: Collections = {
      receivedPaise: received, refundedPaise: refunded, netPaise: received - refunded, paymentCount: pn, refundCount: rn,
      byMode: [...modes].sort(([x], [y]) => x.localeCompare(y)).map(([mode, netPaise]) => ({ mode, netPaise })),
      byDay: [...days].sort(([x], [y]) => x.localeCompare(y)).map(([day, d]) => ({ day, ...d, netPaise: d.receivedPaise - d.refundedPaise })),
    };
    return {
      ok: true, value,
      provenance: provenance(env, a, { metric: "collections", version: 1, window: windowOf(o), sources: [sample("payments", pn, pids.sort()), sample("refunds", rn, rids.sort())], definition: "Payments by received_on and refunds by refunded_on, both inclusive IST dates; net = received - refunded. Includes every payer, active or not." }),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// attendance_rate (window) : rule from src/lib/attendance-rules.ts
// ---------------------------------------------------------------------------------------------
export type AttendanceRate = { classes: number; absent: number; late: number; leave: number; medical: number; ratePercent: number | null; students: number; perBatch: { batchId: string; batchName: string; classes: number; absent: number; ratePercent: number | null }[] };
export function attendanceRate(env: MetricEnv, o: { from: string; to: string; batchId?: string }): Promise<MetricOutcome<AttendanceRate>> {
  const bad = checkWindow(o);
  if (bad) return Promise.resolve(invalid(bad));
  const to = o.to > env.today ? env.today : o.to;
  return gate(env, "attendance", o.batchId, async (a) => {
    const rows = await run<{ batch_id: string; batch_name: string; classes: number; absent: number; late: number; leave: number; medical: number; students: number; ids: string[] | null }>(
      env.db,
      sql`select e.batch_id::text, b.name as batch_name, count(*)::int as classes, count(*) filter (where ex.code = 'absent')::int as absent, count(*) filter (where ex.code = 'late')::int as late,
          count(*) filter (where ex.code = 'leave')::int as "leave", count(*) filter (where ex.code = 'medical')::int as medical, count(distinct e.student_id)::int as students,
          (array_agg(sh.id::text order by sh.id))[1:50] as ids
        from enrolments e
          join students s on s.id = e.student_id and s.active and s.deleted_at is null and ${audienceCond(a, "s.branch_id", null)}
          join batches b on b.id = e.batch_id and b.deleted_at is null and ${audienceCond(a, "b.branch_id", "b.id")}
          join attendance_sheets sh on sh.batch_id = e.batch_id and sh.counts and sh.sheet_date between ${o.from}::date and ${to}::date and sh.sheet_date >= e.joined_on and ${audienceCond(a, "sh.branch_id", "sh.batch_id")}
          left join attendance_exceptions ex on ex.sheet_id = sh.id and ex.student_id = e.student_id
          where e.status = 'active' and ${audienceCond(a, "e.branch_id", "e.batch_id")}
        group by e.batch_id, b.name order by b.name, e.batch_id`,
    );
    const tot = { classes: 0, absent: 0, late: 0, leave: 0, medical: 0 };
    const ids: string[] = [];
    let students = 0;
    for (const r of rows) {
      tot.classes += r.classes; tot.absent += r.absent; tot.late += r.late; tot.leave += r.leave; tot.medical += r.medical; students += r.students; ids.push(...(r.ids ?? []));
    }
    const pct = (c: { classes: number; absent: number; late: number; leave: number; medical: number }) => attendancePercent(c.classes - c.absent - c.late - c.leave - c.medical, c.late, c.absent, c.leave, c.medical);
    const value: AttendanceRate = {
      ...tot, ratePercent: pct(tot), students,
      perBatch: rows.map((r) => ({ batchId: r.batch_id, batchName: r.batch_name, classes: r.classes, absent: r.absent, ratePercent: pct(r) })),
    };
    return {
      ok: true, value,
      provenance: provenance(env, a, { metric: "attendance_rate", version: 1, window: windowOf({ from: o.from, to }), sources: [sample("attendance_sheets", tot.classes, ids.sort())], definition: "Per active enrolment, every counted class sheet of its batch dated on or after the join date within the window; rate = (classes - absent) / classes (late, leave and medical count as attended). Rows are student-class pairs." }),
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
    // A class day is "absent" only if the student was marked absent on every counted sheet of that day; any other day breaks the streak.
    const rows = await run<{ enrolment_id: string; student_id: string; student_name: string; batch_id: string; batch_name: string; streak: number; last_on: string; total: number }>(
      env.db,
      sql`with days as (
          select e.id as enrolment_id, e.student_id, e.batch_id, b.name as batch_name, s.name as student_name, sh.sheet_date,
            bool_and(ex.code = 'absent') as all_absent
          from enrolments e
          join students s on s.id = e.student_id and s.active and s.deleted_at is null and ${audienceCond(a, "s.branch_id", null)}
          join batches b on b.id = e.batch_id and b.deleted_at is null and ${audienceCond(a, "b.branch_id", "b.id")}
          join attendance_sheets sh on sh.batch_id = e.batch_id and sh.counts and sh.sheet_date between ${since}::date and ${env.today}::date and sh.sheet_date >= e.joined_on and ${audienceCond(a, "sh.branch_id", "sh.batch_id")}
          left join attendance_exceptions ex on ex.sheet_id = sh.id and ex.student_id = e.student_id
          where e.status = 'active' and ${audienceCond(a, "e.branch_id", "e.batch_id")}
          group by e.id, e.student_id, e.batch_id, b.name, s.name, sh.sheet_date
        ), ranked as (
          select *, row_number() over (partition by enrolment_id order by sheet_date desc) as rn, coalesce(all_absent, false) as abs_day from days
        ), streaks as (
          select enrolment_id, student_id, student_name, batch_id, batch_name, coalesce(min(rn) filter (where not abs_day) - 1, count(*))::int as streak, max(sheet_date)::text as last_on from ranked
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
      provenance: provenance(env, a, { metric: "absence_streaks", version: 1, window: windowOf({ from: since, to: env.today }), sources: [sample("enrolments", total, value.rows.map((r) => r.enrolmentId))], definition: `Active enrolments whose most recent counted class days (distinct dates, last ${ABSENCE_LOOKBACK_DAYS} days, since joining) are all absent for at least ${minDays} days in a row; a present, late, leave or medical day ends the streak.` }),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// test_score_trend and low scores
// ---------------------------------------------------------------------------------------------
/** Submitted attempts on published tests, as a percentage of the test's total marks, with the IST date submitted. */
const attemptCte = (a: Audience): SQL => sql`
  att as (
    select at.id as attempt_id, at.student_id, at.batch_id, at.test_id, (at.submitted_at at time zone 'Asia/Kolkata')::date as on_day,
      (at.score_hundredths / 100.0) * 100.0 / nullif((select sum(tq.marks) from test_questions tq where tq.test_id = at.test_id), 0) as pct,
      s.name as student_name, b.name as batch_name, t.title as test_title
    from attempts at
    join tests t on t.id = at.test_id and t.status = 'published' and t.deleted_at is null and ${audienceCond(a, "t.branch_id", "t.batch_id")}
    join enrolments e on e.student_id = at.student_id and e.batch_id = at.batch_id and e.status = 'active' and ${audienceCond(a, "e.branch_id", "e.batch_id")}
    join students s on s.id = at.student_id and s.active and s.deleted_at is null and ${audienceCond(a, "s.branch_id", null)}
    join batches b on b.id = at.batch_id and b.deleted_at is null and ${audienceCond(a, "b.branch_id", "b.id")}
    where at.submitted_at is not null and at.score_hundredths is not null and ${audienceCond(a, "at.branch_id", "at.batch_id")}
  )`;

export type ScoreTrend = { current: { attempts: number; avgPercent: number | null }; previous: { attempts: number; avgPercent: number | null }; deltaPoints: number | null; perBatch: { batchId: string; batchName: string; attempts: number; avgPercent: number | null; previousAvgPercent: number | null }[] };
export function testScoreTrend(env: MetricEnv, o: { days?: number; batchId?: string } = {}): Promise<MetricOutcome<ScoreTrend>> {
  const days = o.days ?? 30;
  if (!Number.isInteger(days) || days < 1 || days > 180) return Promise.resolve(invalid("days must be a whole number from 1 to 180."));
  return gate(env, "tests", o.batchId, async (a) => {
    const curFrom = addDays(env.today, -(days - 1));
    const prevFrom = addDays(curFrom, -days);
    const prevTo = addDays(curFrom, -1);
    const rows = await run<{ batch_id: string; batch_name: string; cur_n: number; cur_sum: number; prev_n: number; prev_sum: number; ids: string[] | null }>(
      env.db,
      sql`with ${attemptCte(a)} select batch_id::text, batch_name, count(*) filter (where on_day between ${curFrom}::date and ${env.today}::date and pct is not null)::int as cur_n,
          coalesce(sum(pct) filter (where on_day between ${curFrom}::date and ${env.today}::date), 0)::float8 as cur_sum,
          count(*) filter (where on_day between ${prevFrom}::date and ${prevTo}::date and pct is not null)::int as prev_n,
          coalesce(sum(pct) filter (where on_day between ${prevFrom}::date and ${prevTo}::date), 0)::float8 as prev_sum,
          (array_agg(attempt_id::text order by attempt_id) filter (where on_day between ${prevFrom}::date and ${env.today}::date and pct is not null))[1:50] as ids
        from att group by batch_id, batch_name order by batch_name, batch_id`,
    );
    const avg = (s: number, n: number) => (n ? round1(s / n) : null);
    let cn = 0, cs = 0, pn = 0, ps = 0;
    const ids: string[] = [];
    for (const r of rows) { cn += r.cur_n; cs += num(r.cur_sum); pn += r.prev_n; ps += num(r.prev_sum); ids.push(...(r.ids ?? [])); }
    const cur = cn ? round1(cs / cn) : null, prev = pn ? round1(ps / pn) : null;
    const value: ScoreTrend = {
      current: { attempts: cn, avgPercent: cur }, previous: { attempts: pn, avgPercent: prev }, deltaPoints: cur !== null && prev !== null ? round1(cur - prev) : null,
      perBatch: rows.map((r) => ({ batchId: r.batch_id, batchName: r.batch_name, attempts: r.cur_n, avgPercent: avg(num(r.cur_sum), r.cur_n), previousAvgPercent: avg(num(r.prev_sum), r.prev_n) })),
    };
    return {
      ok: true, value,
      provenance: provenance(env, a, { metric: "test_score_trend", version: 1, window: windowOf({ from: prevFrom, to: env.today }), sources: [sample("attempts", cn + pn, ids.sort())], definition: `Mean of attempt scores (as % of the test's total marks) for submitted attempts on published tests, by IST submission date: last ${days} days vs the ${days} days before; delta in percentage points.` }),
    };
  });
}

export type LowScoreRow = { studentId: string; studentName: string; batchId: string; batchName: string; testTitle: string; percent: number; submittedOn: string };
export type LowScores = { thresholdPercent: number; windowDays: number; total: number; rows: LowScoreRow[] };
/** Students whose LATEST submitted attempt in the window scored below the threshold. */
export function lowScores(env: MetricEnv, o: { days?: number; thresholdPercent?: number; batchId?: string; limit?: number } = {}): Promise<MetricOutcome<LowScores>> {
  const days = o.days ?? 30, threshold = o.thresholdPercent ?? LOW_SCORE_PERCENT;
  if (!Number.isInteger(days) || days < 1 || days > 180) return Promise.resolve(invalid("days must be a whole number from 1 to 180."));
  if (!(threshold > 0 && threshold <= 100)) return Promise.resolve(invalid("thresholdPercent must be above 0 and at most 100."));
  const limit = Math.min(Math.max(o.limit ?? LIST_CAP, 1), 100);
  return gate(env, "tests", o.batchId, async (a) => {
    const from = addDays(env.today, -(days - 1));
    const rows = await run<{ attempt_id: string; student_id: string; student_name: string; batch_id: string; batch_name: string; test_title: string; pct: number; on_day: string; total: number }>(
      env.db,
      sql`with ${attemptCte(a)}, latest as (
          select distinct on (student_id, batch_id) * from att where pct is not null and on_day between ${from}::date and ${env.today}::date order by student_id, batch_id, on_day desc, attempt_id desc
        )
        select attempt_id::text, student_id::text, student_name, batch_id::text, batch_name, test_title, round(pct::numeric, 1)::float8 as pct, on_day::text, (count(*) over ())::int as total
        from latest where pct < ${threshold} order by pct, student_name, student_id limit ${limit}`,
    );
    const total = rows[0]?.total ?? 0;
    const value: LowScores = { thresholdPercent: threshold, windowDays: days, total, rows: rows.map((r) => ({ studentId: r.student_id, studentName: r.student_name, batchId: r.batch_id, batchName: r.batch_name, testTitle: r.test_title, percent: num(r.pct), submittedOn: r.on_day })) };
    return {
      ok: true, value,
      provenance: provenance(env, a, { metric: "low_scores", version: 1, window: windowOf({ from, to: env.today }), sources: [sample("attempts", total, rows.map((r) => r.attempt_id))], definition: `Active students whose most recent submitted attempt (published tests, last ${days} days, IST) scored below ${threshold}% of total marks.` }),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// batch_fill
// ---------------------------------------------------------------------------------------------
export type BatchFill = { batches: { batchId: string; batchName: string; capacity: number; enrolled: number; fillPercent: number | null }[]; totalCapacity: number; totalEnrolled: number; fillPercent: number | null };
export const batchFill = (env: MetricEnv, o: { batchId?: string } = {}): Promise<MetricOutcome<BatchFill>> =>
  gate(env, "batches", o.batchId, async (a) => {
    const rows = await run<{ id: string; name: string; capacity: number; enrolled: number }>(
      env.db,
      sql`select b.id::text, b.name, b.capacity, (select count(*) from enrolments e join students s on s.id = e.student_id and s.active and s.deleted_at is null where e.batch_id = b.id and e.status = 'active')::int as enrolled
        from batches b where b.deleted_at is null and b.active and ${audienceCond(a, "b.branch_id", "b.id")} order by b.name, b.id`,
    );
    const batches = rows.map((r) => ({ batchId: r.id, batchName: r.name, capacity: r.capacity, enrolled: r.enrolled, fillPercent: r.capacity > 0 ? round1((r.enrolled * 100) / r.capacity) : null }));
    const totalCapacity = batches.reduce((x, b) => x + b.capacity, 0), totalEnrolled = batches.reduce((x, b) => x + b.enrolled, 0);
    const value: BatchFill = { batches, totalCapacity, totalEnrolled, fillPercent: totalCapacity > 0 ? round1((totalEnrolled * 100) / totalCapacity) : null };
    return {
      ok: true, value,
      provenance: provenance(env, a, { metric: "batch_fill", version: 1, window: null, sources: [sample("batches", batches.length, batches.map((b) => b.batchId))], definition: "Per live, active batch: active enrolments of active students divided by capacity." }),
    };
  });

export type { Window };
