/**
 * LOCAL-ONLY scale seed: 10,000 students, 240 batches, ~15,000 enrolments, ~45,000 instalments, ~30,000 payments,
 * 60 teachers and ~1,000 weekly timetable slots, written with set-based SQL in a few seconds.
 *
 *   SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55432/gc_scale npx tsx scripts/seed-scale.ts
 *
 * Refuses to run against anything but localhost: it must never touch the live database.
 * The database must already be migrated (MIGRATE_DATABASE_URL=... npm run db:migrate).
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { seed, DEMO_IDS } from "../src/db/seed";
import type { DB } from "../src/db";
import * as schema from "../src/db/schema";

const url = process.env.SCALE_PG_URL;
if (!url) throw new Error("Set SCALE_PG_URL to a LOCAL Postgres (never the live database).");
const host = new URL(url).hostname;
if (!["localhost", "127.0.0.1", "::1"].includes(host)) throw new Error(`Refusing to seed bulk data on non-local host ${host}.`);

const STUDENTS = Number(process.env.SCALE_STUDENTS ?? 10_000);

async function main() {
  const sql = postgres(url!, { max: 1, onnotice: () => {} });
  const db = drizzle(sql, { schema }) as unknown as DB;
  const [{ n }] = await sql`select count(*)::int as n from students`;
  if (n > 0) throw new Error("This database already has students. Use a fresh database.");
  await seed(db, { multiBranch: true });
  console.log("demo base seeded");

  const t0 = Date.now();
  // Teachers: 60, spread over the three branches.
  await sql`
    insert into users (id, role, name, phone, password_hash)
    select ('00000000-0000-4000-8000-' || lpad((5000 + g)::text, 12, '0'))::uuid, 'teacher', 'Scale Teacher ' || g, '97' || lpad(g::text, 8, '0'), 'x'
    from generate_series(1, 60) g`;
  await sql`
    insert into user_branches (user_id, branch_id)
    select ('00000000-0000-4000-8000-' || lpad((5000 + g)::text, 12, '0'))::uuid,
           (array[${DEMO_IDS.geeta}, ${DEMO_IDS.kalyanpur}, ${DEMO_IDS.kakadeo}]::uuid[])[1 + (g % 3)]
    from generate_series(1, 60) g`;
  // 240 batches, 80 per branch.
  await sql`
    insert into batches (id, branch_id, programme_id, name, capacity, active)
    select ('00000000-0000-4000-8000-' || lpad((10000 + g)::text, 12, '0'))::uuid,
           (array[${DEMO_IDS.geeta}, ${DEMO_IDS.kalyanpur}, ${DEMO_IDS.kakadeo}]::uuid[])[1 + (g % 3)],
           (array[${DEMO_IDS.progJunior}, ${DEMO_IDS.progCommerce}, ${DEMO_IDS.progScience}, ${DEMO_IDS.progBank}]::uuid[])[1 + (g % 4)],
           'Scale Batch ' || lpad(g::text, 3, '0') || ' ' || (array['Maths','Science','Commerce','English','Physics','Chemistry'])[1 + (g % 6)],
           300, true
    from generate_series(1, 240) g`;
  // Students: realistic-looking names, unique phones, 3 branches.
  await sql`
    insert into students (id, branch_id, name, phone, guardian_name, guardian_phone, class_name, school, active)
    select ('00000000-0000-4000-8000-' || lpad((100000 + g)::text, 12, '0'))::uuid,
           (array[${DEMO_IDS.geeta}, ${DEMO_IDS.kalyanpur}, ${DEMO_IDS.kakadeo}]::uuid[])[1 + (g % 3)],
           (array['Aarav','Vivaan','Aditya','Diya','Ananya','Ishita','Kabir','Meera','Rohan','Sana','Neha','Arjun','Priya','Riya','Yash','Tanvi','Harsh','Pooja','Saurabh','Nidhi'])[1 + (g % 20)]
             || ' ' || (array['Sharma','Verma','Gupta','Mishra','Yadav','Tiwari','Singh','Pandey','Srivastava','Dubey','Agarwal','Saxena','Rathore','Chauhan'])[1 + ((g / 20) % 14)]
             || ' ' || g,
           '9' || lpad((100000000 + g)::text, 9, '0'),
           'Guardian ' || g, '8' || lpad((100000000 + g)::text, 9, '0'),
           (5 + (g % 8))::text, 'Scale School ' || (g % 40), (g % 25) <> 0
    from generate_series(1, ${STUDENTS}) g`;
  // Enrolments: everyone in one batch of their own branch, every third student in a second one. Fee Rs 8,000-48,000.
  await sql`
    with pick as (
      select s.id as student_id, s.branch_id, g.k,
             (select b.id from batches b where b.branch_id = s.branch_id and b.name like 'Scale Batch%'
              order by b.id offset ((abs(hashtext(s.id::text || g.k::text))) % 80) limit 1) as batch_id
      from students s cross join lateral (select k from generate_series(1, case when (abs(hashtext(s.id::text)) % 3) = 0 then 2 else 1 end) k) g
      where s.name like '% %' and s.phone like '9%'
    )
    insert into enrolments (student_id, batch_id, branch_id, status, joined_on, base_fee_paise, total_fee_paise)
    select distinct on (student_id, batch_id) student_id, batch_id, branch_id, 'active', (current_date - (abs(hashtext(student_id::text)) % 120)), f, f
    from (select p.*, (800000 + (abs(hashtext(p.student_id::text || p.k::text)) % 41) * 100000) as f from pick p) p
    where batch_id is not null`;
  console.log("enrolments", (await sql`select count(*)::int n from enrolments`)[0].n);
  // Three instalments per enrolment, 30 days apart starting 20 to 90 days ago (some overdue).
  await sql`
    insert into fee_instalments (enrolment_id, branch_id, seq, due_on, amount_paise)
    select e.id, e.branch_id, g, (current_date - 90 + (abs(hashtext(e.id::text)) % 70) + (g - 1) * 30), e.total_fee_paise / 3 + case when g = 1 then e.total_fee_paise % 3 else 0 end
    from enrolments e join batches b on b.id = e.batch_id cross join generate_series(1, 3) g
    where b.name like 'Scale Batch%'`;
  // Payments: about 2 of 3 instalments paid for 70% of enrolments. Receipt numbers are gap-free per branch.
  await sql`
    insert into payments (branch_id, enrolment_id, student_id, amount_paise, mode, reference, received_on, receipt_no, received_by_name)
    select branch_id, enrolment_id, student_id, amount, mode, '', received_on,
           coalesce((select max(receipt_no) from payments p0 where p0.branch_id = x.branch_id), 0) + row_number() over (partition by branch_id order by received_on, enrolment_id, seq), 'Scale Seed'
    from (
      select i.branch_id, i.enrolment_id, e.student_id, i.amount_paise as amount, i.seq,
             (array['cash','upi','bank','cheque'])[1 + (abs(hashtext(i.id::text)) % 4)]::payment_mode as mode,
             (current_date - (abs(hashtext(i.id::text)) % 60)) as received_on
      from fee_instalments i join enrolments e on e.id = i.enrolment_id join batches b on b.id = e.batch_id
      where b.name like 'Scale Batch%' and i.seq <= 2 and (abs(hashtext(e.id::text)) % 10) < 7
    ) x`;
  await sql`
    insert into branch_counters (branch_id, kind, value)
    select branch_id, 'receipt', max(receipt_no) from payments group by branch_id
    on conflict (branch_id, kind) do update set value = excluded.value`;
  // A few refunds.
  await sql`
    insert into refunds (branch_id, payment_id, enrolment_id, amount_paise, mode, reason, refunded_on, refunded_by_name)
    select branch_id, id, enrolment_id, amount_paise / 4, mode, 'scale seed', received_on, 'Scale Seed'
    from payments where (abs(hashtext(id::text)) % 50) = 0`;
  // Timetable: 4 weekly slots per batch, batch teachers, teacher chosen from the batch's branch so there are no teacher clashes by construction.
  await sql`
    insert into batch_teachers (batch_id, teacher_id)
    select b.id, t.id
    from batches b
    join lateral (select u.id from users u join user_branches ub on ub.user_id = u.id where u.name like 'Scale Teacher%' and ub.branch_id = b.branch_id order by u.id offset (abs(hashtext(b.id::text)) % 20) limit 1) t on true
    where b.name like 'Scale Batch%'`;
  await sql`
    insert into timetable_slots (branch_id, batch_id, weekday, start_min, end_min, room, teacher_id, subject)
    select b.branch_id, b.id, 1 + ((n + (abs(hashtext(b.id::text)) % 3)) % 6), 540 + (abs(hashtext(b.id::text || n::text)) % 8) * 60, 600 + (abs(hashtext(b.id::text || n::text)) % 8) * 60,
           'R' || (abs(hashtext(b.id::text || n::text)) % 40), bt.teacher_id, 'Scale'
    from batches b join batch_teachers bt on bt.batch_id = b.id cross join generate_series(1, 4) n
    where b.name like 'Scale Batch%'
    on conflict do nothing`;
  const counts = await sql`
    select (select count(*) from students)::int students, (select count(*) from batches)::int batches, (select count(*) from enrolments)::int enrolments,
           (select count(*) from payments)::int payments, (select count(*) from fee_instalments)::int instalments, (select count(*) from timetable_slots)::int slots`;
  console.log(JSON.stringify(counts[0]), `${Date.now() - t0} ms`);
  await sql`analyze`;
  await sql.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
