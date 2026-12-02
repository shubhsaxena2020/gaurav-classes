/**
 * LOCAL-ONLY timings for the attendance pages against the scale seed (scripts/seed-scale.ts + scripts/seed-scale-attendance.ts).
 *   SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55433/gc_scale npx tsx scripts/scale-timings-d.ts
 * Each timing is the whole server function (all its queries) for one page: median and max of 7 runs, warm connection, postgres.js with max_pipeline 1.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { DEMO_IDS } from "../src/db/seed";
import { loadAuthedUser } from "../src/server/auth-core";
import { makeScope, type Scope } from "../src/server/scope";
import { attendanceByStudent, attendanceOverviewPage, getSheet, monthlyReport, monthOf, recentMarks, saveSheet } from "../src/server/attendance";
import { attendanceReport } from "../src/server/reports";
import { todaysClasses } from "../src/server/family";
import { addDays, todayIST } from "../src/lib/money";

const url = process.env.SCALE_PG_URL;
if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname)) throw new Error("SCALE_PG_URL must be a LOCAL Postgres.");

const captured: { query: string; params: unknown[] }[] = [];
const sqlc = postgres(url, { max: 5, prepare: false, max_pipeline: 1, onnotice: () => {}, debug: (_c, query, params) => void captured.push({ query, params: params as unknown[] }) });
const db = drizzle(sqlc, { schema }) as unknown as DB;

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const rows: string[] = [];
const explains: string[] = [];
async function measure(label: string, fn: () => Promise<unknown>, opts: { explain?: RegExp; runs?: number } = {}) {
  const ms: number[] = [];
  let last: unknown;
  await fn(); // warm the plan cache
  for (let i = 0; i < (opts.runs ?? 7); i++) {
    const t = performance.now();
    last = await fn();
    ms.push(performance.now() - t);
  }
  const n = Array.isArray(last) ? last.length : (last as { rows?: unknown[] })?.rows?.length;
  rows.push(`| ${label} | ${n ?? "-"} | ${median(ms).toFixed(0)} | ${Math.max(...ms).toFixed(0)} |`);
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

async function scopeOf(id: string): Promise<Scope> {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("user missing: run seed-scale first");
  return makeScope(u);
}

async function main() {
  const owner = await scopeOf(DEMO_IDS.owner);
  const geeta = await scopeOf(DEMO_IDS.adminGeeta);
  const teacher = await scopeOf("00000000-0000-4000-8000-000000005001");
  const today = todayIST();
  const month = monthOf(today);
  const [c] = await sqlc`select (select count(*) from students)::int students, (select count(*) from attendance_sheets)::int sheets, (select count(*) from attendance_exceptions)::int exceptions, (select count(*) from attendance_monthly)::int monthly, (select count(*) from batches)::int batches`;
  console.log(`Dataset: ${JSON.stringify(c)}.\n`);
  const big = (await sqlc`select e.batch_id, count(*)::int n from enrolments e join batches b on b.id = e.batch_id where b.name like 'Scale Batch%' and e.status = 'active' group by e.batch_id order by n desc limit 1`)[0];
  const batchId = big.batch_id as string;
  const pastSheet = (await sqlc`select sheet_date::text d from attendance_sheets where batch_id = ${batchId} and sheet_date < ${today} order by sheet_date desc limit 1`)[0];
  const pupil = (await sqlc`select student_id from attendance_monthly where month = ${month} and batch_id = ${batchId} limit 1`)[0].student_id as string;
  const forty = (await sqlc`select e.batch_id, count(*)::int n from enrolments e join batches b on b.id = e.batch_id where b.name like 'Scale Batch%' and e.status = 'active' group by e.batch_id having count(*) between 38 and 45 limit 1`)[0];
  console.log(`Largest batch roster: ${big.n}; batch for the 40-student run: ${forty?.n}.\n`);

  console.log("| Page | Rows | Median ms | Max ms |\n|---|---|---|---|");
  await measure("Attendance landing, owner, first 40 batches", () => attendanceOverviewPage(db, owner, today, { limit: 40 }).then((r) => r.rows), { explain: /attendance_monthly/ });
  await measure("Attendance landing, owner, search Maths", () => attendanceOverviewPage(db, owner, today, { q: "Maths", limit: 40 }).then((r) => r.rows));
  await measure("Attendance landing, Geeta admin", () => attendanceOverviewPage(db, geeta, today, { limit: 40 }).then((r) => r.rows));
  await measure("Attendance landing, a teacher (own batches)", () => attendanceOverviewPage(db, teacher, today, { limit: 40 }).then((r) => r.rows));
  await measure(`Mark page: open today's sheet (${big.n} students)`, () => getSheet(db, owner, batchId, today).then((r) => r.rows), { explain: /from "enrolments"/ });
  await measure(`Mark page: open a past sheet with marks (${big.n} students)`, () => getSheet(db, owner, batchId, pastSheet.d as string).then((r) => r.rows));
  // Saving a past sheet again with the marks it already has: sheet, exceptions, monthly rebuild, audit.
  const cur = await getSheet(db, owner, batchId, pastSheet.d as string);
  const ids = (code: string) => cur.rows.filter((r) => r.status === code).map((r) => r.studentId);
  const input = { absentIds: ids("absent"), lateIds: ids("late"), leaveIds: ids("leave"), medicalIds: ids("medical"), occurrenceId: cur.occurrenceId };
  await measure(`Save a sheet (${big.n} students, ${cur.rows.length - ids("present").length} marked, summary rebuilt)`, () => saveSheet(db, owner, batchId, pastSheet.d as string, input).then((r) => [r]));
  if (forty) {
    const day = addDays(today, -1);
    const t0 = performance.now();
    const fs = await getSheet(db, owner, forty.batch_id as string, day);
    const r = await saveSheet(db, owner, forty.batch_id as string, day, { absentIds: fs.rows.slice(0, 5).map((x) => x.studentId), lateIds: fs.rows.slice(5, 7).map((x) => x.studentId), occurrenceId: fs.occurrenceId });
    console.log(`Marking ${forty.n} students (open sheet + save with 7 exceptions): ${(performance.now() - t0).toFixed(0)} ms, ${JSON.stringify(r)}\n`);
  }
  await measure("Monthly report, one batch", () => monthlyReport(db, owner, batchId, month).then((r) => r.rows), { explain: /from "attendance_monthly"/ });
  await measure("Reports, Attendance tab (all batches, students below 75%, first 200)", () => attendanceReport(db, owner, { month, lowOnly: true, limit: 200 }).then((r) => r.rows), { explain: /sum\(m\.present\)/ });
  const prev = monthOf(addDays(`${month}-01`, -1));
  await measure(`Reports, Attendance tab, ${prev} (the busy month, first 200 below 75%)`, () => attendanceReport(db, owner, { month: prev, lowOnly: true, limit: 200 }).then((r) => r.rows));
  await measure(`Monthly report, one batch, ${prev}`, () => monthlyReport(db, owner, batchId, prev).then((r) => r.rows));
  await measure("Reports, Attendance CSV (every student row)", () => attendanceReport(db, owner, { month }).then((r) => r.rows), { runs: 3 });
  await measure("Student attendance page: month + recent days", async () => ({ rows: [await attendanceByStudent(db, pupil, month), await recentMarks(db, pupil)] }), { explain: /from "attendance_sheets"/ });
  await measure("Student/parent home: attendance card + today's classes", async () => ({ rows: [await attendanceByStudent(db, pupil, month), await todaysClasses(db, { studentId: pupil, branchId: DEMO_IDS.geeta, name: "", phone: "", batchIds: [batchId] })] }));
  console.log(rows.join("\n"));
  console.log("\n### EXPLAIN (ANALYZE, BUFFERS)\n");
  console.log(explains.join("\n"));
  await sqlc.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
