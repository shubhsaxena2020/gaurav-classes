/**
 * LOCAL-ONLY seed for phase K (concurrency rehearsal). Run after seed-scale, -attendance, -year and -notifications. It adds the R2/R3 and phase J data at the
 * volume of one academic year, with set-based SQL, and publishes a year of notices through the real server function:
 *   homework (60 per batch) and who ticked it done, teacher remarks (3 per student), wins, uploaded-document rows (2 per student),
 *   a 48-unit syllabus per batch, session feedback on 40% of every sheet's roster, 345 notices (300 to one batch, 40 to one branch, 5 to every branch).
 *
 *   SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55450/gc_scale npx tsx scripts/seed-scale-k.ts
 *
 * Refuses to run against anything but localhost: it must never touch the live database. Safe to run once; a second run stops.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { DEMO_IDS } from "../src/db/seed";
import { loadAuthedUser } from "../src/server/auth-core";
import { makeScope } from "../src/server/scope";
import { createAnnouncement } from "../src/server/announcements";
import { todayIST } from "../src/lib/money";

const url = process.env.SCALE_PG_URL;
if (!url) throw new Error("Set SCALE_PG_URL to a LOCAL Postgres (never the live database).");
const host = new URL(url).hostname;
if (!["localhost", "127.0.0.1", "::1"].includes(host)) throw new Error(`Refusing to seed bulk data on non-local host ${host}.`);

async function main() {
  const sql = postgres(url!, { max: 2, max_pipeline: 1, prepare: false, onnotice: () => {} });
  const db = drizzle(sql, { schema }) as unknown as DB;
  const [have] = await sql`select (select count(*) from homework)::int hw, (select count(*) from students)::int st`;
  if (have.st < 1000) throw new Error("Run scripts/seed-scale.ts first.");
  if (have.hw > 0) throw new Error("Phase K data is already there.");
  const today = todayIST();
  const t0 = Date.now();

  await sql`
    insert into syllabus_units (branch_id, batch_id, subject, title, position, target_date, covered_at, covered_by_name)
    select b.branch_id, b.id, (array['Maths','Science','English','Social'])[1 + (g % 4)], 'Unit ' || g, 1 + (g / 4), (${today}::date - 60 + ((g * 3 + abs(hashtext(b.id::text))) % 150)),
           case when abs(hashtext(b.id::text || g)) % 100 < 45 then now() - interval '5 days' end, case when abs(hashtext(b.id::text || g)) % 100 < 45 then 'Scale Seed' else '' end
    from batches b cross join generate_series(0, 47) g where b.name like 'Scale Batch%'`;
  await sql`
    insert into session_feedback (sheet_id, student_id, branch_id, batch_id, teacher_id, subject, rating, comment, created_at)
    select sh.id, e.student_id, sh.branch_id, sh.batch_id, coalesce(o.teacher_id, sh.marked_by), coalesce(o.subject, ''), 1 + (abs(hashtext(sh.id::text || e.student_id::text)) % 5), '', sh.created_at
    from attendance_sheets sh join enrolments e on e.batch_id = sh.batch_id and e.status = 'active' and e.joined_on <= sh.sheet_date
    left join timetable_occurrences o on o.id = sh.occurrence_id
    where abs(hashtext(sh.id::text || e.student_id::text)) % 100 < 40
    on conflict do nothing`;
  // Homework: 60 per scale batch, due between 200 days ago and 14 days ahead; a teacher of the batch's branch is the author.
  await sql`
    insert into homework (id, branch_id, batch_id, subject, title, details, due_on, link_url, created_by, created_by_name, created_at)
    select ('00000000-0000-4000-8000-' || lpad((700000 + row_number() over (order by b.id, g))::text, 12, '0'))::uuid,
           b.branch_id, b.id, (array['Maths','Science','English','Social'])[1 + (g % 4)], 'Worksheet ' || g || ' for ' || b.name,
           'Do questions 1 to 20 of the worksheet and bring the copy. ' || repeat('Show the working. ', 4), ${today}::date - 200 + ((g * 7 + abs(hashtext(b.id::text))) % 214), '',
           t.id, t.name, now() - ((200 - ((g * 7 + abs(hashtext(b.id::text))) % 214)) || ' days')::interval
    from batches b cross join generate_series(0, 59) g
    join lateral (select u.id, u.name from users u join user_branches ub on ub.user_id = u.id and ub.branch_id = b.branch_id where u.role = 'teacher' order by u.id limit 1) t on true
    where b.name like 'Scale Batch%'`;
  // About half of every batch's students ticked each past homework done.
  await sql`
    insert into homework_done (homework_id, student_id, done_at)
    select h.id, e.student_id, h.created_at + interval '1 day'
    from homework h join enrolments e on e.batch_id = h.batch_id and e.status = 'active'
    where h.due_on < ${today}::date and abs(hashtext(h.id::text || e.student_id::text)) % 100 < 50
    on conflict do nothing`;
  // Three remarks per student over the year.
  await sql`
    insert into teacher_remarks (branch_id, student_id, teacher_id, teacher_name, body, created_at)
    select s.branch_id, s.id, t.id, t.name, (array['Good effort this week.','Needs to revise the last chapter.','Attendance is dropping, please talk to the family.'])[1 + (g % 3)], now() - (((g * 53 + abs(hashtext(s.id::text))) % 300) || ' days')::interval
    from students s cross join generate_series(1, 3) g
    join lateral (select u.id, u.name from users u join user_branches ub on ub.user_id = u.id and ub.branch_id = s.branch_id where u.role = 'teacher' order by u.id limit 1) t on true
    where s.name like '% %' and s.id::text like '00000000-0000-4000-8000-0000001%'`;
  await sql`
    insert into wins (branch_id, student_name, show_name, exam, result, show_public, created_by, created_by_name, created_at)
    select (array[${DEMO_IDS.geeta}, ${DEMO_IDS.kalyanpur}, ${DEMO_IDS.kakadeo}]::uuid[])[1 + (g % 3)], 'Scale Topper ' || g, g % 2 = 0, (array['JEE Main','NEET','Class 10 boards','Class 12 boards'])[1 + (g % 4)], 'Scored ' || (80 + g % 20) || ' percent', g % 3 = 0, ${DEMO_IDS.owner}, 'Demo Owner', now() - (g || ' days')::interval
    from generate_series(1, 300) g`;
  // Two uploaded-document rows per student (the files themselves live in object storage, only the row is in the database).
  await sql`
    insert into student_documents (branch_id, student_id, category, filename, content_type, size_bytes, storage_kind, storage_key, status, uploaded_by, created_at)
    select s.branch_id, s.id, (array['aadhaar','marksheet'])[g], 'scan-' || g || '.jpg', 'image/jpeg', 180000 + (abs(hashtext(s.id::text)) % 200000), 'blob', 'scale/' || s.id || '/' || g, (array['pending','verified','verified'])[1 + (abs(hashtext(s.id::text || g)) % 3)]::document_status, ${DEMO_IDS.owner}, now() - (abs(hashtext(s.id::text)) % 300 || ' days')::interval
    from students s cross join generate_series(1, 2) g where s.id::text like '00000000-0000-4000-8000-0000001%'`;
  console.log("rows done", Date.now() - t0, "ms");

  // A year of notices through the real server function (so the recipient rows are exactly what production writes).
  const owner = makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!);
  const batches = await sql`select id from batches where name like 'Scale Batch%' order by id limit 300`;
  for (let i = 0; i < batches.length; i++) await createAnnouncement(db, owner, { target: "batch", batchId: batches[i].id as string, title: `Batch notice ${i}`, body: "Class test on Monday, bring your admit slip." });
  for (const [i, br] of [DEMO_IDS.geeta, DEMO_IDS.kalyanpur, DEMO_IDS.kakadeo].entries())
    for (let j = 0; j < 13; j++) await createAnnouncement(db, owner, { target: "branch", branchId: br, title: `Branch notice ${i}-${j}`, body: "Fee reminder for the month." });
  for (let j = 0; j < 5; j++) await createAnnouncement(db, owner, { target: "all", title: `Every branch notice ${j}`, body: "Holiday on Sunday.", category: "holiday" });
  await sql`update notification_events set created_at = now() - ((abs(hashtext(id::text)) % 280) || ' days')::interval, version = version where title ~ '^(Batch|Branch|Every branch) notice'`;
  await sql`update notification_recipients r set created_at = e.created_at from notification_events e where e.id = r.event_id and e.title ~ '^(Batch|Branch|Every branch) notice'`;
  await sql`update announcements set created_at = e.created_at from notification_events e where e.announcement_id = announcements.id and e.title ~ '^(Batch|Branch|Every branch) notice'`;
  await sql`analyze`;
  const [c] = await sql`select (select count(*) from students)::int students, (select count(*) from batches)::int batches, (select count(*) from enrolments)::int enrolments,
    (select count(*) from homework)::int homework, (select count(*) from homework_done)::int homework_done, (select count(*) from teacher_remarks)::int remarks,
    (select count(*) from wins)::int wins, (select count(*) from student_documents)::int documents, (select count(*) from syllabus_units)::int units,
    (select count(*) from session_feedback)::int feedback, (select count(*) from announcements)::int announcements, (select count(*) from notification_recipients)::int recipients`;
  console.log(JSON.stringify(c), `${Date.now() - t0} ms`);
  await sql.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
