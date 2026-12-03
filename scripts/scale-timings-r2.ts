/**
 * LOCAL-ONLY timings for the R2 dashboards against the scale seed (seed-scale.ts + seed-scale-attendance.ts + seed-scale-year.ts).
 *   SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55437/gc_scale npx tsx scripts/scale-timings-r2.ts
 * Each row is one dashboard section: the same query group the section runs (in parallel, as it does on the page). The page row is every section of one
 * dashboard at once on a 5-connection pool, which is how the streamed page behaves. postgres.js with max_pipeline 1 (the production setting), warm, no network.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { DEMO_IDS } from "../src/db/seed";
import { loadAuthedUser } from "../src/server/auth-core";
import { makeScope, type Scope } from "../src/server/scope";
import { ensureOccurrences } from "../src/server/occurrences";
import { addDays, todayIST } from "../src/lib/money";
import { nowMinIST } from "../src/lib/dashboard-math";
import { attendanceTrend, batchesWithAttendance, branchComparison, classesOn, collectionsTrend, dayOps, latestResults, lowAttendanceBatches, noticesPostedBy, studentAttendanceTrend, syllabusBySubject, testsNeedingWork, unmarkedClasses, upcomingClosures } from "../src/server/dashboards";
import { duesPage, feeSummary, totalDues } from "../src/server/fees";
import { countPendingRequests } from "../src/server/admissions";
import { pendingRequestCount } from "../src/server/requests";
import { countStudents } from "../src/server/stats";
import { teacherFeedback } from "../src/server/feedback";
import { syllabusForBatches } from "../src/server/syllabus";
import * as family from "../src/server/family";
import * as attendance from "../src/server/attendance";
import * as announcements from "../src/server/announcements";
import type { StudentContext } from "../src/server/access";

const url = process.env.SCALE_PG_URL;
if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname)) throw new Error("SCALE_PG_URL must be a LOCAL Postgres.");
const sqlc = postgres(url, { max: 5, prepare: false, max_pipeline: 1, onnotice: () => {} });
const db = drizzle(sqlc, { schema }) as unknown as DB;
const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const rows: string[] = [];

async function measure(label: string, fn: () => Promise<unknown>, runs = 9) {
  await fn();
  const ms: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    await fn();
    ms.push(performance.now() - t);
  }
  rows.push(`| ${label} | ${median(ms).toFixed(0)} | ${Math.max(...ms).toFixed(0)} |`);
}
const scopeOf = async (id: string): Promise<Scope> => makeScope((await loadAuthedUser(db, id))!);

async function main() {
  const today = todayIST();
  const nowMin = nowMinIST();
  await ensureOccurrences(db, { from: addDays(today, -7), to: today });
  const owner = await scopeOf(DEMO_IDS.owner);
  const geeta = await scopeOf(DEMO_IDS.adminGeeta);
  const [t] = await sqlc`select bt.teacher_id id, count(*)::int n from batch_teachers bt join batches b on b.id = bt.batch_id where b.name like 'Scale Batch%' group by bt.teacher_id order by n desc limit 1`;
  const teacher = await scopeOf(t.id);
  const [st] = await sqlc`select s.id, s.branch_id, s.name, s.phone, array_agg(e.batch_id) batch_ids from students s join enrolments e on e.student_id = s.id and e.status = 'active' join batches b on b.id = e.batch_id where b.name like 'Scale Batch%' group by s.id order by count(*) desc limit 1`;
  const ctx: StudentContext = { studentId: st.id, branchId: st.branch_id, name: st.name, phone: st.phone, batchIds: st.batch_ids };
  const [c] = await sqlc`select (select count(*) from students)::int students, (select count(*) from batches)::int batches, (select count(*) from enrolments)::int enrolments, (select count(*) from payments)::int payments, (select count(*) from attendance_monthly)::int attendance_monthly, (select count(*) from timetable_occurrences)::int occurrences`;
  console.log(`Dataset: ${JSON.stringify(c)}; teacher batches ${t.n}; student batches ${st.batch_ids.length}\n`);

  const ownerKpis = () => Promise.all([countStudents(db, owner), feeSummary(db, owner, { from: today, to: today }), feeSummary(db, owner, { from: `${today.slice(0, 7)}-01`, to: today }), totalDues(db, owner), dayOps(db, owner, today), countPendingRequests(db, owner), pendingRequestCount(db, owner)]);
  const ownerBranches = () => branchComparison(db, owner, today);
  const ownerTrends = () => Promise.all([collectionsTrend(db, owner, today, 30), attendanceTrend(db, owner, today, 30)]);
  const ownerAlerts = () => Promise.all([lowAttendanceBatches(db, owner, today, 5), unmarkedClasses(db, owner, { from: addDays(today, -1), to: addDays(today, -1), today, nowMin, limit: 5 }), branchComparison(db, owner, today)]);
  await measure("Owner: key numbers (7 queries)", ownerKpis);
  await measure("Owner: branch cards (4 grouped statements + dues)", ownerBranches);
  await measure("Owner: 30-day trends", ownerTrends);
  await measure("Owner: alerts", ownerAlerts);
  await measure("**Owner page, all sections at once**", () => Promise.all([ownerKpis(), ownerBranches(), ownerTrends(), ownerAlerts()]));

  const brKpis = () => Promise.all([dayOps(db, geeta, today), feeSummary(db, geeta, { from: today, to: today }), feeSummary(db, geeta, { from: `${today.slice(0, 7)}-01`, to: today }), totalDues(db, geeta), countPendingRequests(db, geeta), pendingRequestCount(db, geeta)]);
  const brToday = () => classesOn(db, geeta, today, 40);
  const brDues = () => duesPage(db, geeta, { sort: "overdue", onlyOverdue: true, today }, 6);
  const brQueue = () => Promise.all([countPendingRequests(db, geeta), pendingRequestCount(db, geeta), unmarkedClasses(db, geeta, { from: addDays(today, -3), to: today, today, nowMin, limit: 4 }), upcomingClosures(db, geeta, today, 30, 4)]);
  const brColl = () => collectionsTrend(db, geeta, today, 14);
  await measure("Branch admin: key numbers", brKpis);
  await measure("Branch admin: today's classes", brToday);
  await measure("Branch admin: overdue list (6 of N)", brDues);
  await measure("Branch admin: waiting and unmarked", brQueue);
  await measure("Branch admin: 14-day collections", brColl);
  await measure("**Branch admin page, all sections at once**", () => Promise.all([brKpis(), brToday(), brDues(), brQueue(), brColl()]));

  const tKpis = () => Promise.all([classesOn(db, teacher, today, 40), unmarkedClasses(db, teacher, { from: addDays(today, -7), to: today, today, nowMin, limit: 1 }), pendingRequestCount(db, teacher), teacherFeedback(db, teacher.userId, 30)]);
  const tToday = () => classesOn(db, teacher, today, 20);
  const tPending = () => Promise.all([unmarkedClasses(db, teacher, { from: addDays(today, -7), to: today, today, nowMin, limit: 4 }), testsNeedingWork(db, teacher, new Date(), 4), pendingRequestCount(db, teacher)]);
  const tBatches = async () => { const r = await batchesWithAttendance(db, teacher, today, 12); return syllabusForBatches(db, r.rows.map((x) => x.batchId)); };
  const tVoices = () => Promise.all([teacherFeedback(db, teacher.userId, 30), noticesPostedBy(db, teacher.userId, 4)]);
  await measure("Teacher: key numbers", tKpis);
  await measure("Teacher: today's classes", tToday);
  await measure("Teacher: pending work", tPending);
  await measure("Teacher: batches with attendance and syllabus", tBatches);
  await measure("Teacher: ratings and notices", tVoices);
  await measure("**Teacher page, all sections at once**", () => Promise.all([tKpis(), tToday(), tPending(), tBatches(), tVoices()]));

  const now = new Date();
  const home = () => Promise.all([
    family.todaysClasses(db, ctx, now), family.upcomingChanges(db, ctx, now), family.newContent(db, ctx, now), family.feeView(db, ctx, "00000000-0000-0000-0000-000000000000"),
    attendance.attendanceByStudent(db, ctx.studentId, attendance.monthOf(today)), latestResults(db, ctx, now, 3), announcements.announcementsFor(db, ctx, 5, { userId: "00000000-0000-0000-0000-000000000000", role: "student" }),
    syllabusForBatches(db, ctx.batchIds), studentAttendanceTrend(db, ctx, today, 6), syllabusBySubject(db, ctx.batchIds),
  ]);
  await measure("**Student/parent home, one round (10 reads)**", home);

  console.log("| Section | median ms | max ms |\n|---|---|---|\n" + rows.join("\n"));
  await sqlc.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
