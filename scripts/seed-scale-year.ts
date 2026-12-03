/**
 * LOCAL-ONLY "a year of activity" seed on top of scripts/seed-scale.ts (+ seed-scale-attendance.ts): about 25,000 completed past enrolments with their
 * receipts spread over the last 365 days (and some refunds), 11 months of monthly attendance for every active enrolment, and ~1,000 closed tests
 * with ~60,000 submitted attempts. Then it builds the summary tables the way the backfill script does.
 *
 *   SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55439/gc_scale npx tsx scripts/seed-scale-year.ts
 *
 * Refuses to run against anything but localhost. The database must be migrated (0014) and already hold the phase A seed.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { rebuildCollectionsDaily, rebuildTestStats } from "../src/server/summaries";

const url = process.env.SCALE_PG_URL;
if (!url) throw new Error("Set SCALE_PG_URL to a LOCAL Postgres (never the live database).");
if (!["localhost", "127.0.0.1", "::1"].includes(new URL(url).hostname)) throw new Error("Refusing to seed bulk data on a non-local host.");

async function main() {
  const sql = postgres(url!, { max: 1, max_pipeline: 1, prepare: false, onnotice: () => {} });
  const db = drizzle(sql, { schema }) as unknown as DB;
  const t0 = Date.now();
  const [{ n: done }] = await sql`select count(*)::int n from enrolments where status = 'completed'`;
  if (done > 0) throw new Error("A year of history is already there. Use a fresh database.");

  // 1. Completed past enrolments: every student takes a second and (a third of them) a third batch of their branch, joined 120-365 days ago, three receipts each.
  await sql`
    insert into enrolments (student_id, batch_id, branch_id, status, joined_on, base_fee_paise, total_fee_paise)
    select s.id, b.id, s.branch_id, 'completed', current_date - (120 + abs(hashtext(s.id::text || k::text)) % 245), f, f
    from students s cross join generate_series(1, 3) k
    cross join lateral (select 600000 + (abs(hashtext(s.id::text || 'f' || k::text)) % 31) * 100000 as f) ff
    cross join lateral (select bb.id from batches bb where bb.branch_id = s.branch_id and bb.name like 'Scale Batch%' order by bb.id offset (abs(hashtext(s.id::text || 'h' || k::text)) % 80) limit 1) b
    where s.name ~ ' [0-9]+$' and (k < 3 or abs(hashtext(s.id::text)) % 3 = 0)
      and not exists (select 1 from enrolments e where e.student_id = s.id and e.batch_id = b.id)
    on conflict (student_id, batch_id) do nothing`;
  await sql`
    insert into payments (branch_id, enrolment_id, student_id, amount_paise, mode, reference, received_on, receipt_no, received_by_name)
    select branch_id, id, student_id, amt, mode, '', received_on,
           coalesce((select max(receipt_no) from payments p0 where p0.branch_id = x.branch_id), 0) + row_number() over (partition by branch_id order by received_on, id, seq), 'Scale Year'
    from (
      select e.branch_id, e.id, e.student_id, g as seq, e.total_fee_paise / 3 + case when g = 1 then e.total_fee_paise % 3 else 0 end as amt,
             (array['cash','upi','bank','cheque'])[1 + (abs(hashtext(e.id::text || g::text)) % 4)]::payment_mode as mode,
             least(current_date, e.joined_on + ((g - 1) * 30) + (abs(hashtext(e.id::text || 'd' || g::text)) % 20)) as received_on
      from enrolments e cross join generate_series(1, 3) g where e.status = 'completed'
    ) x`;
  await sql`
    insert into branch_counters (branch_id, kind, value) select branch_id, 'receipt', max(receipt_no) from payments group by branch_id
    on conflict (branch_id, kind) do update set value = excluded.value`;
  await sql`
    insert into refunds (branch_id, payment_id, enrolment_id, amount_paise, mode, reason, refunded_on, refunded_by_name)
    select branch_id, id, enrolment_id, amount_paise / 5, mode, 'scale year', least(current_date, received_on + 3), 'Scale Year'
    from payments where received_by_name = 'Scale Year' and (abs(hashtext(id::text)) % 60) = 0`;
  console.log("receipts done", Date.now() - t0, "ms");

  // 2. Eleven months of monthly attendance for every active enrolment (the current and previous month already exist from seed-scale-attendance).
  await sql`
    insert into attendance_monthly (batch_id, student_id, branch_id, month, classes, present, late, absent, leave, medical)
    select e.batch_id, e.student_id, e.branch_id, to_char(date_trunc('month', current_date) - (m || ' month')::interval, 'YYYY-MM'),
           c, c - a - lt - lv - md, lt, a, lv, md
    from enrolments e cross join generate_series(2, 12) m
    cross join lateral (select 18 + (abs(hashtext(e.id::text || m::text)) % 9) as c, (abs(hashtext(e.id::text || 'a' || m::text)) % 6) as a, (abs(hashtext(e.id::text || 'l' || m::text)) % 3) as lt,
                               (abs(hashtext(e.id::text || 'v' || m::text)) % 2) as lv, (abs(hashtext(e.id::text || 'm' || m::text)) % 2) as md) x
    where e.status = 'active'
    on conflict do nothing`;
  console.log("attendance done", Date.now() - t0, "ms");

  // 3. About 1,000 closed tests (four per batch spread over the year) with ten questions each and a submitted attempt for most of the batch's students.
  await sql`
    insert into tests (id, branch_id, batch_id, title, status, starts_at, ends_at, duration_min, results_published_at)
    select gen_random_uuid(), b.branch_id, b.id, 'Scale Test ' || row_number() over (order by b.id, k), 'published',
           now() - ((k * 70 + abs(hashtext(b.id::text)) % 40) || ' days')::interval, now() - ((k * 70 + abs(hashtext(b.id::text)) % 40) || ' days')::interval + interval '3 hours', 60, now()
    from batches b cross join generate_series(0, 4) k where b.name like 'Scale Batch%'`;
  await sql`
    insert into test_questions (test_id, branch_id, ord, type, body, options, answer, marks, negative, subject_name, chapter)
    select t.id, t.branch_id, g, 'mcq_single', 'Scale question ' || g, '["A","B","C","D"]'::jsonb, '{"options":[1]}'::jsonb, 400, 100, 'Physics', 'Chapter ' || (g % 4)
    from tests t cross join generate_series(1, 10) g where t.title like 'Scale Test%'`;
  await sql`
    insert into attempts (test_id, student_id, batch_id, branch_id, started_at, deadline_at, submitted_at, auto_submitted, score_hundredths, correct, wrong, skipped)
    select t.id, e.student_id, t.batch_id, t.branch_id, t.starts_at + interval '5 minutes', t.starts_at + interval '65 minutes', t.starts_at + interval '50 minutes', false,
           (q.c * 400 - q.w * 100), q.c, q.w, 10 - q.c - q.w
    from tests t join enrolments e on e.batch_id = t.batch_id and e.status = 'active'
    cross join lateral (select (abs(hashtext(e.id::text || t.id::text)) % 10) as c, (abs(hashtext(t.id::text || e.id::text)) % 3) as w) q
    where t.title like 'Scale Test%' and (abs(hashtext(e.id::text || 'p' || t.id::text)) % 100) < 88 and q.c + q.w <= 10`;
  console.log("tests done", Date.now() - t0, "ms");

  const c = await rebuildCollectionsDaily(db);
  const t = await rebuildTestStats(db);
  await sql`analyze`;
  const [x] = await sql`select (select count(*) from payments)::int payments, (select count(*) from refunds)::int refunds, (select count(*) from enrolments)::int enrolments, (select count(*) from attendance_monthly)::int monthly,
                               (select count(*) from tests where title like 'Scale Test%')::int tests, (select count(*) from attempts)::int attempts`;
  console.log(JSON.stringify({ ...x, collections_daily: c, test_stats: t }), Date.now() - t0, "ms");
  await sql.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
