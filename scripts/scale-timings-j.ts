/**
 * LOCAL-ONLY timings for phase J (notices with targeting, session feedback, syllabus plan) against the 10,000-student scale seed
 * (scripts/seed-scale.ts, seed-scale-attendance.ts, seed-scale-notifications.ts). It first adds its own phase J data with set-based SQL (a syllabus of 48
 * units per batch, feedback for part of every recent sheet), then calls the same server functions the pages call, through postgres.js with max_pipeline 1.
 *   SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55440/gc_scale npx tsx scripts/scale-timings-j.ts
 * It PUBLISHES real notices into the local database, so use a throw-away one. Refuses any host except localhost.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { DEMO_IDS } from "../src/db/seed";
import { loadAuthedUser } from "../src/server/auth-core";
import { makeScope, type Scope } from "../src/server/scope";
import { studentContext } from "../src/server/access";
import { announcementsFor, createAnnouncement, listStaffAnnouncements, readCountsFor } from "../src/server/announcements";
import { markRead } from "../src/server/notifications";
import { feedbackDue, feedbackSummary, submitFeedback, teacherFeedback } from "../src/server/feedback";
import { getPlan, planOverview, syllabusForBatches } from "../src/server/syllabus";
import { todayIST } from "../src/lib/money";

const url = process.env.SCALE_PG_URL;
if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname)) throw new Error("SCALE_PG_URL must be a LOCAL Postgres.");

const captured: { query: string; params: unknown[] }[] = [];
const sqlc = postgres(url, { max: 5, prepare: false, max_pipeline: 1, onnotice: () => {}, debug: (_c, query, params) => void captured.push({ query, params: params as unknown[] }) });
const db = drizzle(sqlc, { schema }) as unknown as DB;

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const p95 = (a: number[]) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.ceil(a.length * 0.95) - 1)];
const rows: string[] = [];
const explains: string[] = [];
/** Median and p95 of `runs` runs of the whole server function; `statements` is how many SQL statements one run sent. */
async function measure(label: string, fn: () => Promise<unknown>, opts: { explain?: RegExp; runs?: number } = {}) {
  const ms: number[] = [];
  let last: unknown;
  await fn();
  captured.length = 0;
  for (let i = 0; i < (opts.runs ?? 9); i++) {
    if (i === 1) captured.length = 0;
    const t = performance.now();
    last = await fn();
    ms.push(performance.now() - t);
  }
  const statements = captured.length;
  const n = Array.isArray(last) ? last.length : ((last as { rows?: unknown[] })?.rows?.length ?? "-");
  rows.push(`| ${label} | ${n} | ${opts.runs === 1 ? statements : Math.round(statements / Math.max(1, (opts.runs ?? 9) - 1))} | ${median(ms).toFixed(0)} | ${p95(ms).toFixed(0)} |`);
  if (opts.explain) {
    captured.length = 0;
    await fn();
    const q = captured.filter((c) => opts.explain!.test(c.query)).sort((a, b) => b.query.length - a.query.length)[0];
    if (q) {
      const out = await sqlc.unsafe(`explain (analyze, buffers, costs off, timing off) ${q.query}`, q.params as never[]);
      explains.push(`#### ${label}\n\n\`\`\`\n${out.map((x) => (x as Record<string, string>)["QUERY PLAN"]).join("\n")}\n\`\`\`\n`);
    }
  }
}
async function once(label: string, fn: () => Promise<unknown>, recipientsOf: () => Promise<number>) {
  const t = performance.now();
  await fn();
  const ms = performance.now() - t;
  rows.push(`| ${label} | ${await recipientsOf()} | ${ms.toFixed(0)} |`);
}
const scopeOf = async (id: string): Promise<Scope> => makeScope((await loadAuthedUser(db, id))!);

async function main() {
  const owner = await scopeOf(DEMO_IDS.owner);
  const geeta = await scopeOf(DEMO_IDS.adminGeeta);
  const today = todayIST();

  // ---- the phase J data -------------------------------------------------------------------------------------------------------
  const [have] = await sqlc`select (select count(*) from syllabus_units)::int u, (select count(*) from session_feedback)::int f`;
  if (have.u === 0) {
    await sqlc`
      insert into syllabus_units (branch_id, batch_id, subject, title, position, target_date, covered_at, covered_by_name)
      select b.branch_id, b.id, (array['Maths','Science','English','Social'])[1 + (g % 4)], 'Unit ' || g, 1 + (g / 4), (${today}::date - 60 + ((g * 3 + abs(hashtext(b.id::text))) % 150)),
             case when abs(hashtext(b.id::text || g)) % 100 < 45 then now() - interval '5 days' end, case when abs(hashtext(b.id::text || g)) % 100 < 45 then 'Scale Seed' else '' end
      from batches b cross join generate_series(0, 47) g where b.name like 'Scale Batch%'`;
  }
  if (have.f === 0) {
    // About 40% of the roster of each recent sheet rated it (attended and inside no window: the rows are seeded, the window is checked by submitFeedback).
    await sqlc`
      insert into session_feedback (sheet_id, student_id, branch_id, batch_id, teacher_id, subject, rating, comment, created_at)
      select sh.id, e.student_id, sh.branch_id, sh.batch_id, coalesce(o.teacher_id, sh.marked_by), coalesce(o.subject, ''), 1 + (abs(hashtext(sh.id::text || e.student_id::text)) % 5), case when abs(hashtext(e.student_id::text)) % 4 = 0 then 'ok' else '' end, sh.created_at + interval '1 hour'
      from attendance_sheets sh join enrolments e on e.batch_id = sh.batch_id and e.status = 'active' and e.joined_on <= sh.sheet_date
      left join timetable_occurrences o on o.id = sh.occurrence_id
      where abs(hashtext(sh.id::text || e.student_id::text)) % 100 < 40
      on conflict do nothing`;
  }
  const [c] = await sqlc`select (select count(*) from students)::int students, (select count(*) from batches)::int batches, (select count(*) from attendance_sheets)::int sheets, (select count(*) from syllabus_units)::int units, (select count(*) from session_feedback)::int feedback, (select count(*) from users where role = 'student')::int student_logins, (select count(*) from parent_links)::int parent_links`;
  console.log(`Dataset: ${JSON.stringify(c)}.\n`);

  // ---- 1. notice fan-out with targeting --------------------------------------------------------------------------------------
  const big = (await sqlc`select e.batch_id as id, b.programme_id, b.branch_id, count(*)::int n from enrolments e join batches b on b.id = e.batch_id where b.name like 'Scale Batch%' and e.status = 'active' group by e.batch_id, b.programme_id, b.branch_id order by n desc limit 1`)[0];
  const recipients = (title: string) => async () => (await sqlc`select count(*)::int n from notification_recipients r join notification_events e on e.id = r.event_id where e.title = ${title}`)[0].n as number;
  const post = (sc: Scope, input: Parameters<typeof createAnnouncement>[2]) => () => createAnnouncement(db, sc, input);
  console.log("| Notice | Recipient rows | ms |\n|---|---|---|");
  const notices: [string, Scope, Parameters<typeof createAnnouncement>[2]][] = [
    ["To the largest batch, everyone", owner, { target: "batch", batchId: big.id, title: "J batch all", body: "Test on Monday." }],
    ["To one course in one branch, everyone", owner, { target: "course", branchId: big.branch_id, programmeId: big.programme_id, title: "J course branch", body: "Course notice." }],
    ["To one course in every branch, everyone", owner, { target: "course", programmeId: big.programme_id, title: "J course all", body: "Course notice.", category: "exam" }],
    ["To one branch, students only", geeta, { target: "branch", branchId: DEMO_IDS.geeta, title: "J branch students", body: "Notice.", audience: { students: true, parents: false, teachers: false } }],
    ["To one branch, parents only", geeta, { target: "branch", branchId: DEMO_IDS.geeta, title: "J branch parents", body: "Notice.", audience: { students: false, parents: true, teachers: false }, category: "fee" }],
    ["To every branch, everyone (10,050 students, parents, teachers)", owner, { target: "all", title: "J every branch", body: "Closed on Sunday.", category: "holiday", pinned: true }],
    ["To every branch, teachers only", owner, { target: "all", title: "J every branch teachers", body: "Staff meeting.", audience: { students: false, parents: false, teachers: true } }],
  ];
  for (const [label, sc, input] of notices) {
    await once(label, post(sc, input), recipients(input.title));
    const r = rows.pop()!;
    console.log(r);
  }
  // A realistic backlog: 30 more every-branch notices, so the student list has something to sort.
  for (let i = 0; i < 30; i++) await createAnnouncement(db, owner, { target: "all", title: `J backlog ${i}`, body: "Old notice.", expiresOn: i % 3 === 0 ? today : undefined });
  await sqlc`update announcements set expires_at = now() - interval '1 hour' where title like 'J backlog%' and expires_at is not null`;

  // ---- 2. the pages ---------------------------------------------------------------------------------------------------------
  const stu = (await sqlc`select s.user_id, s.id from students s join enrolments e on e.student_id = s.id and e.status = 'active' where s.user_id is not null and e.batch_id = ${big.id} order by s.id limit 1`)[0];
  const ctx = (await studentContext(db, stu.user_id as string))!;
  const par = (await sqlc`select pl.parent_user_id as user_id, pl.student_id from parent_links pl join enrolments e on e.student_id = pl.student_id and e.status = 'active' where e.batch_id = ${big.id} limit 1`)[0];
  const parCtx = { ...ctx, studentId: par.student_id as string };
  console.log("\n| Read | Rows | SQL statements | Median ms | p95 ms |\n|---|---|---|---|---|");
  await measure("Student notice list (home: 5 notices, with the login's read receipt)", () => announcementsFor(db, ctx, 5, { userId: stu.user_id as string, role: "student" }), { explain: /"announcements"/ });
  await measure("Parent notice list (home: 5 notices)", () => announcementsFor(db, parCtx, 5, { userId: par.user_id as string, role: "parent" }));
  await measure("Staff notices list, owner (50) + read counts for them", async () => {
    const l = await listStaffAnnouncements(db, owner, { limit: 50 });
    return { rows: [l, await readCountsFor(db, l.map((a) => a.id))] };
  }, { explain: /group by "notification_events"."announcement_id"/ });
  await measure("Staff notices list, Geeta admin (50) + read counts", async () => {
    const l = await listStaffAnnouncements(db, geeta, { limit: 50 });
    return { rows: [l, await readCountsFor(db, l.map((a) => a.id))] };
  });
  await measure("Read counts for the every-branch notice alone (10,050 + parents + teachers rows)", async () => {
    const id = (await sqlc`select id from announcements where title = 'J every branch'`)[0].id as string;
    return { rows: [await readCountsFor(db, [id])] };
  });
  const unread = (await sqlc`select r.id from notification_recipients r join notification_events e on e.id = r.event_id where r.user_id = ${stu.user_id}::uuid and r.read_at is null and e.announcement_id is not null limit 12`).map((r) => r.id as string);
  let o = 0;
  await measure("Open one notice (mark this login's row read; also sets the family's seen flag)", async () => ({ rows: [await markRead(db, stu.user_id as string, [unread[o++ % unread.length]])] }), { runs: Math.max(1, Math.min(8, unread.length - 1)) });

  // ---- 3. feedback ------------------------------------------------------------------------------------------------------------
  const top = (await sqlc`select teacher_id, count(*)::int n from session_feedback where teacher_id is not null group by teacher_id order by n desc limit 1`)[0];
  await measure("Feedback: classes a student can still rate (48 h window)", () => feedbackDue(db, ctx), { explain: /from enrolments e\s+join attendance_sheets/ });
  await measure(`Teacher's own feedback, 90 days (${top.n} answers, by batch and subject)`, () => teacherFeedback(db, top.teacher_id as string, 90), { explain: /group by f.batch_id/ });
  await measure("Admin feedback summary, owner, 30 days (by batch + by teacher)", async () => ({ rows: [await feedbackSummary(db, owner, 30)] }), { explain: /group by b.id/ });
  await measure("Admin feedback summary, Geeta admin, 30 days", async () => ({ rows: [await feedbackSummary(db, geeta, 30)] }));
  const sheets = (await sqlc`select sh.id from attendance_sheets sh join enrolments e on e.batch_id = sh.batch_id and e.student_id = ${ctx.studentId}::uuid and e.status = 'active' left join attendance_exceptions x on x.sheet_id = sh.id and x.student_id = e.student_id where x.code is null and not exists (select 1 from session_feedback f where f.sheet_id = sh.id and f.student_id = e.student_id) order by sh.created_at desc limit 12`).map((r) => r.id as string);
  let k = 0;
  await measure("Submit one rating (checks + insert; seeded sheets are inside no window, so the clock is moved to their saving time)", async () => {
    const id = sheets[k++ % sheets.length];
    const [sh] = await sqlc`select created_at from attendance_sheets where id = ${id}`;
    try {
      await submitFeedback(db, ctx, { sheetId: id, rating: 4, comment: "fine" }, new Date(new Date(sh.created_at).getTime() + 3600_000));
    } catch {
      /* second time round it is a duplicate: still the whole path */
    }
    return { rows: [id] };
  }, { runs: Math.max(1, Math.min(8, sheets.length)) });

  // ---- 4. syllabus -------------------------------------------------------------------------------------------------------------
  await measure("Syllabus overview, owner, page 1 (30 batches with progress)", () => planOverview(db, owner, { size: 30 }).then((p) => p.rows), { explain: /group by "batches"."id"/ });
  let cur = (await planOverview(db, owner, { size: 30 })).next;
  for (let i = 0; i < 4 && cur; i++) cur = (await planOverview(db, owner, { size: 30, cursor: cur })).next;
  await measure("Syllabus overview, owner, page 6 (keyset)", () => planOverview(db, owner, { size: 30, cursor: cur }).then((p) => p.rows));
  await measure("Syllabus overview, behind plan only, owner, page 1", () => planOverview(db, owner, { size: 30, behindOnly: true }).then((p) => p.rows));
  await measure("Syllabus overview, Geeta admin, page 1", () => planOverview(db, geeta, { size: 30 }).then((p) => p.rows));
  await measure("Syllabus of one batch (48 units grouped by subject)", async () => ({ rows: [(await getPlan(db, owner, big.id as string))!.subjects] }));
  await measure("Student home: syllabus progress of the student's batches", () => syllabusForBatches(db, ctx.batchIds));
  // Reconciliation: the overview equals a recount from the units.
  const [rec] = await sqlc`select count(*)::int units, (count(*) filter (where covered_at is not null))::int covered from syllabus_units where deleted_at is null and batch_id = ${big.id}`;
  const plan = (await getPlan(db, owner, big.id as string))!;
  console.log(`\nReconcile (largest batch): ${rec.covered} of ${rec.units} units covered by recount, plan says ${plan.overall.covered} of ${plan.overall.total} (${plan.overall.percent}%).`);

  console.log(rows.join("\n"));
  console.log("\n### EXPLAIN (ANALYZE, BUFFERS)\n");
  console.log(explains.join("\n"));
  await sqlc.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
