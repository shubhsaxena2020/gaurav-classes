import { sql, type SQL } from "drizzle-orm";
import type { DB } from "@/db";
import { addDays, todayIST } from "@/lib/money";
import { attendedPercent, fillDays, lastMonths } from "@/lib/dashboard-math";
import { rowsOf } from "./rows";
import type { Scope } from "./scope";

/**
 * Chart data for the owner and branch-admin dashboards and /reports (R4a). Every function takes the caller's Scope and filters by it IN SQL
 * (a teacher, student or parent gets nothing), reads a summary table wherever one exists (collections_daily, test_stats) and aggregates on the
 * server, so a chart is a few hundred numbers however many students there are. `branchId` narrows further inside the caller's scope.
 */
export type Range = 7 | 30 | 90 | 365;
export const RANGES: Range[] = [7, 30, 90, 365];
export const parseRange = (v: unknown): Range => (RANGES.includes(Number(v) as Range) ? (Number(v) as Range) : 30);

const ADMIN = ["super_admin", "branch_admin"];
const allowed = (s: Scope) => ADMIN.includes(s.role);
const uuids = (ids: string[]) => sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `);
const inBranches = (s: Scope, col: string, only?: string): SQL => {
  const base = s.all ? sql`true` : s.branchIds.length ? sql`${sql.raw(col)} in (${uuids(s.branchIds)})` : sql`false`;
  return only ? sql`(${base} and ${sql.raw(col)} = ${only}::uuid)` : base;
};

export type Point = { key: string; label: string; value: number | null };

const monthFormat = new Intl.DateTimeFormat("en-IN", { month:"short", year:"2-digit", timeZone:"UTC" });
const dayFormat = new Intl.DateTimeFormat("en-IN", { day:"numeric", month:"short", timeZone:"UTC" });
const monthLabel = (ym:string) => monthFormat.format(new Date(ym+"-01T00:00:00Z"));
const dayLabel = (iso:string) => dayFormat.format(new Date(iso+"T00:00:00Z"));

export function dailySeries(days:{day:string;value:number}[]) {
  return {granularity:"day" as const,points:days.map(p=>({key:p.day,label:dayLabel(p.day),value:p.value/100}))};
}

/** Net collections in rupees: one point per day for 7/30/90 days, one per month (12 months) for 365. */
export async function collectionsSeries(db: DB, scope: Scope, o: { range: Range; branchId?: string; today?: string }): Promise<{ granularity: "day" | "month"; points: Point[] }> {
  const today = o.today ?? todayIST();
  if (!allowed(scope)) return { granularity: "day", points: [] };
  if (o.range === 365) {
    const months = lastMonths(today, 12);
    const rows = rowsOf<{ m: string; net: string }>(
      await db.execute(sql`select to_char(day, 'YYYY-MM') as m, sum(received_paise - refunded_paise)::text as net from collections_daily where day >= ${months[0] + "-01"}::date and day <= ${today}::date and ${inBranches(scope, "branch_id", o.branchId)} group by 1`),
    );
    const by = new Map(rows.map((r) => [r.m, Number(r.net) / 100]));
    return { granularity: "month", points: months.map((m) => ({ key: m, label: monthLabel(m), value: by.get(m) ?? 0 })) };
  }
  const rows = rowsOf<{ d: string; net: string }>(
    await db.execute(sql`select day::text as d, sum(received_paise - refunded_paise)::text as net from collections_daily where day between ${addDays(today, 1 - o.range)}::date and ${today}::date and ${inBranches(scope, "branch_id", o.branchId)} group by day`),
  );
  return dailySeries(fillDays(today,o.range,new Map(rows.map(r=>[r.d, Number(r.net)]))));
}

export type AgeingBucket = { key: string; label: string; paise: number; students: number };

/**
 * Outstanding fees by how late they are. "Not yet due" is the part of every balance that has no due date passed; the rest is each
 * student's overdue amount, placed in a bucket by the age of their OLDEST unpaid overdue instalment (days past due: 1-30, 31-60, 61-90, over 90).
 */
export async function duesAgeing(db: DB, scope: Scope, o: { branchId?: string; today?: string } = {}): Promise<AgeingBucket[]> {
  const today = o.today ?? todayIST();
  const empty: AgeingBucket[] = [
    { key: "upcoming", label: "Not yet due", paise: 0, students: 0 },
    { key: "d30", label: "1-30 days", paise: 0, students: 0 },
    { key: "d60", label: "31-60 days", paise: 0, students: 0 },
    { key: "d90", label: "61-90 days", paise: 0, students: 0 },
    { key: "d90p", label: "Over 90 days", paise: 0, students: 0 },
  ];
  if (!allowed(scope)) return empty;
  const [r] = rowsOf<Record<string, string | number | null>>(
    await db.execute(sql`
      with pa as (select enrolment_id, sum(amount_paise) as paid from payments where ${inBranches(scope, "branch_id", o.branchId)} group by enrolment_id),
           rf as (select enrolment_id, sum(amount_paise) as refunded from refunds where ${inBranches(scope, "branch_id", o.branchId)} group by enrolment_id),
           schedule as (
             select enrolment_id, due_on, sum(amount_paise) over(partition by enrolment_id order by seq) as running_due
             from fee_instalments where ${inBranches(scope, "branch_id", o.branchId)} and due_on < ${today}::date
           ), da as (
             select i.enrolment_id, max(running_due) due_amt,
                    min(due_on) filter(where running_due > coalesce(pa.paid,0)-coalesce(rf.refunded,0)) oldest
             from schedule i left join pa using(enrolment_id) left join rf using(enrolment_id) group by i.enrolment_id
           ),
           x as (
             select e.total_fee_paise - (coalesce(pa.paid, 0) - coalesce(rf.refunded, 0)) as balance,
                    greatest(0, coalesce(da.due_amt, 0) - greatest(coalesce(pa.paid, 0) - coalesce(rf.refunded, 0), 0)) as overdue,
                    (${today}::date - da.oldest) as age
             from enrolments e left join pa on pa.enrolment_id = e.id left join rf on rf.enrolment_id = e.id left join da on da.enrolment_id = e.id
             where e.status = 'active' and e.total_fee_paise > 0 and ${inBranches(scope, "e.branch_id", o.branchId)})
      select
        coalesce(sum(balance - overdue) filter (where balance > 0), 0)::text as up_p, (count(*) filter (where balance - overdue > 0 and balance > 0))::int as up_n,
        coalesce(sum(overdue) filter (where overdue > 0 and age <= 30), 0)::text as a_p, (count(*) filter (where overdue > 0 and age <= 30))::int as a_n,
        coalesce(sum(overdue) filter (where overdue > 0 and age between 31 and 60), 0)::text as b_p, (count(*) filter (where overdue > 0 and age between 31 and 60))::int as b_n,
        coalesce(sum(overdue) filter (where overdue > 0 and age between 61 and 90), 0)::text as c_p, (count(*) filter (where overdue > 0 and age between 61 and 90))::int as c_n,
        coalesce(sum(overdue) filter (where overdue > 0 and age > 90), 0)::text as d_p, (count(*) filter (where overdue > 0 and age > 90))::int as d_n
      from x where balance > 0`),
  );
  if (!r) return empty;
  const v = (k: string) => Number(r[k] ?? 0);
  const pairs: [string, string][] = [["up_p", "up_n"], ["a_p", "a_n"], ["b_p", "b_n"], ["c_p", "c_n"], ["d_p", "d_n"]];
  return empty.map((b, i) => ({ ...b, paise: v(pairs[i][0]), students: v(pairs[i][1]) }));
}

/** Attendance percentage (only absences count against a student). Daily for 7/30/90 days (days without a class are null and skipped), monthly for 365. */
export async function attendanceSeries(db: DB, scope: Scope, o: { range: Range; branchId?: string; today?: string }): Promise<{ granularity: "day" | "month"; points: Point[] }> {
  const today = o.today ?? todayIST();
  if (!allowed(scope)) return { granularity: "day", points: [] };
  const monthly = o.range === 365;
  const months = monthly ? lastMonths(today, 12) : [];
  const from = monthly ? `${months[0]}-01` : addDays(today, 1 - o.range);
  const rows = rowsOf<{ k: string; roster: number; absent: number }>(
    await db.execute(sql`
      select ${monthly ? sql`to_char(s.sheet_date, 'YYYY-MM')` : sql`s.sheet_date::text`} as k, sum(s.roster_size)::int as roster, coalesce(sum(x.n), 0)::int as absent
      from attendance_sheets s
      left join lateral (select count(*) as n from attendance_exceptions e where e.sheet_id = s.id and e.code = 'absent') x on true
      where s.counts and s.sheet_date between ${from}::date and ${today}::date and ${inBranches(scope, "s.branch_id", o.branchId)}
      group by 1`),
  );
  const by = new Map(rows.map((r) => [r.k, attendedPercent(r.roster, r.absent)]));
  const points: Point[] = monthly
    ? months.map((m) => ({ key: m, label: monthLabel(m), value: by.get(m) ?? null }))
    : fillDays(today, o.range, new Map()).map((p) => ({ key: p.day, label: dayLabel(p.day), value: by.get(p.day) ?? null }));
  return { granularity: monthly ? "month" : "day", points };
}

export type AdmissionPoint = { key: string; label: string; students: number; enrolments: number };

/** New students on file and new enrolments per month, last 12 months. */
export async function admissionsByMonth(db: DB, scope: Scope, o: { branchId?: string; today?: string } = {}): Promise<AdmissionPoint[]> {
  const today = o.today ?? todayIST();
  if (!allowed(scope)) return [];
  const months = lastMonths(today, 12);
  const from = `${months[0]}-01`;
  const branch = inBranches(scope,"branch_id",o.branchId);
  const rows = rowsOf<{m:string; students:number; enrolments:number}>(await db.execute(sql`
    select m, count(*) filter(where student)::int students, count(*) filter(where not student)::int enrolments from (
      select to_char(created_at at time zone 'Asia/Kolkata','YYYY-MM') m, true student from students
        where deleted_at is null and created_at >= (${from}::date::timestamp at time zone 'Asia/Kolkata') and ${branch}
      union all select to_char(joined_on,'YYYY-MM'),false from enrolments where joined_on>=${from}::date and ${branch}
    ) a group by m`));
  const by = new Map(rows.map(r=>[r.m,r]));
  return months.map(m=>({key:m,label:monthLabel(m),students:by.get(m)?.students ?? 0,enrolments:by.get(m)?.enrolments ?? 0}));
}

export type FillRow = { batchId: string; name: string; branchName: string; enrolled: number; capacity: number; percent: number };

/** Active batches with seats taken against capacity, fullest first (at most `limit`). */
export async function batchFill(db: DB, scope: Scope, o: { branchId?: string; limit?: number } = {}): Promise<FillRow[]> {
  if (!allowed(scope)) return [];
  const rows = rowsOf<{ id: string; name: string; branch_name: string; enrolled: number; capacity: number }>(
    await db.execute(sql`
      select b.id, b.name, br.name as branch_name, b.capacity, (select count(*)::int from enrolments e where e.batch_id = b.id and e.status = 'active') as enrolled
      from batches b join branches br on br.id = b.branch_id
      where b.deleted_at is null and b.active and b.capacity > 0 and ${inBranches(scope, "b.branch_id", o.branchId)}
      order by (select count(*) from enrolments e where e.batch_id = b.id and e.status = 'active')::float / b.capacity desc, b.name limit ${Math.min(o.limit ?? 10, 30)}`),
  );
  return rows.map((r) => ({ batchId: r.id, name: r.name, branchName: r.branch_name, enrolled: r.enrolled, capacity: r.capacity, percent: Math.round((r.enrolled * 100) / r.capacity) }));
}

export type ScoreBand = { key: string; label: string; students: number };

/** Submitted attempts on tests that closed in the range, in ten percentage bands of the test's total marks (0-10 ... 90-100). */
export async function scoreDistribution(db: DB, scope: Scope, o: { range: Range; branchId?: string; today?: string }): Promise<ScoreBand[]> {
  const today = o.today ?? todayIST();
  const bands: ScoreBand[] = Array.from({ length: 10 }, (_, i) => ({ key: String(i), label: `${i * 10}-${i * 10 + 10}%`, students: 0 }));
  if (!allowed(scope)) return bands;
  const rows = rowsOf<{ b: number; n: number }>(
    await db.execute(sql`
      select greatest(0,least(9, floor(a.score_hundredths * 10.0 / ts.max_marks)))::int as b, count(*)::int as n
      from attempts a join tests t on t.id = a.test_id join test_stats ts on ts.test_id = t.id
      where a.submitted_at is not null and a.score_hundredths is not null and ts.max_marks > 0 and t.deleted_at is null
        and t.ends_at >= (${addDays(today, 1 - o.range)}::date::timestamp at time zone 'Asia/Kolkata') and t.ends_at < ((${today}::date + 1)::timestamp at time zone 'Asia/Kolkata') and ${inBranches(scope, "a.branch_id", o.branchId)}
      group by 1`),
  );
  for (const r of rows) if (r.b >= 0 && r.b <= 9) bands[r.b].students = r.n;
  return bands;
}
