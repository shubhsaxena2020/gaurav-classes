/**
 * LOCAL-ONLY timings and memory for phase I (summary tables, reports, streamed CSV) against the scale seed plus a year of activity
 * (scripts/seed-scale.ts + seed-scale-attendance.ts + seed-scale-year.ts).
 *   SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55439/gc_scale NODE_OPTIONS=--expose-gc npx tsx scripts/scale-timings-i.ts
 * Read-only apart from writing one export row (the slow-job path) and a handful of test payments it does NOT keep: none. Refuses anything but localhost.
 * Each timing is the whole server function (every statement): postgres.js with max_pipeline 1 (the production setting), warm connection, no network.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { DEMO_IDS } from "../src/db/seed";
import { loadAuthedUser } from "../src/server/auth-core";
import { makeScope, type Scope } from "../src/server/scope";
import { listBranches } from "../src/server/branches";
import { listAudit } from "../src/server/audit-queries";
import { countByRole, countStudents } from "../src/server/stats";
import { countPendingRequests } from "../src/server/admissions";
import { duesSummary, feeSummary, pageDues, totalDues } from "../src/server/fees";
import { attendanceReport, collectionsReport, testsReport } from "../src/server/reports";
import { buildExport, csvText, planExport, requestExport, type ExportParams } from "../src/server/report-export";
import { rowsOf } from "../src/server/rows";
import { reconcileSummaries } from "../src/server/summaries";
import { toCsv } from "../src/lib/csv";
import { addDays, todayIST } from "../src/lib/money";
import { sql } from "drizzle-orm";

const url = process.env.SCALE_PG_URL;
if (!url || !["localhost", "127.0.0.1", "::1"].includes(new URL(url).hostname)) throw new Error("SCALE_PG_URL must be a LOCAL Postgres (never the live database).");
const gc = (globalThis as { gc?: () => void }).gc;
if (!gc) throw new Error("Run with NODE_OPTIONS=--expose-gc so heap figures are meaningful.");

let stmts = 0;
const captured: { query: string; params: unknown[] }[] = [];
const sqlc = postgres(url, { max: 5, prepare: false, max_pipeline: 1, onnotice: () => {}, debug: (_c, query, params) => { stmts++; captured.push({ query, params: params as unknown[] }); } });
const db = drizzle(sqlc, { schema }) as unknown as DB;

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const p95 = (a: number[]) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * 0.95))];
const rows: string[] = [];
const explains: string[] = [];

async function measure(label: string, fn: () => Promise<unknown>, opts: { explain?: RegExp; runs?: number } = {}) {
  const ms: number[] = [];
  let last: unknown;
  await fn();
  stmts = 0;
  for (let i = 0; i < (opts.runs ?? 9); i++) {
    const t = performance.now();
    last = await fn();
    ms.push(performance.now() - t);
  }
  const per = Math.round(stmts / (opts.runs ?? 9));
  const n = Array.isArray(last) ? last.length : (last as { rows?: unknown[]; page?: { rows: unknown[] } })?.rows?.length ?? (last as { page?: { rows: unknown[] } })?.page?.rows?.length;
  rows.push(`| ${label} | ${n ?? "-"} | ${per} | ${median(ms).toFixed(0)} | ${p95(ms).toFixed(0)} | ${Math.max(...ms).toFixed(0)} |`);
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

const mb = (b: number) => (b / 1024 / 1024).toFixed(1);
/** Streams a plan to nowhere (what the browser would do), sampling the heap at every chunk. */
async function streamMemory(label: string, p: ExportParams, owner: Scope) {
  const plan = await planExport(db, owner, p);
  gc!();
  await new Promise((r) => setTimeout(r, 50));
  gc!();
  const before = process.memoryUsage();
  let peakHeap = before.heapUsed;
  let peakRss = before.rss;
  let bytes = 0;
  let pieces = 0;
  const t = performance.now();
  for await (const piece of csvText(plan)) {
    bytes += Buffer.byteLength(piece);
    pieces++;
    if (pieces % 5 === 0) {
      const m = process.memoryUsage();
      peakHeap = Math.max(peakHeap, m.heapUsed);
      peakRss = Math.max(peakRss, m.rss);
    }
  }
  const ms = performance.now() - t;
  gc!();
  await new Promise((r) => setTimeout(r, 50));
  gc!();
  const after = process.memoryUsage();
  memRows.push(`| ${label} | ${plan.rows.toLocaleString("en-IN")} | ${mb(bytes)} | ${pieces} | ${ms.toFixed(0)} | ${mb(before.heapUsed)} | ${mb(peakHeap)} | ${mb(after.heapUsed)} | ${mb(peakRss)} |`);
  return { rows: plan.rows, peakGrowth: peakHeap - before.heapUsed };
}
const memRows: string[] = [];

async function scopeOf(id: string): Promise<Scope> {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("user missing: run seed-scale first");
  return makeScope(u);
}

async function main() {
  const owner = await scopeOf(DEMO_IDS.owner);
  const geeta = await scopeOf(DEMO_IDS.adminGeeta);
  const today = todayIST();
  const [c] = await sqlc`select (select count(*) from students)::int students, (select count(*) from payments)::int payments, (select count(*) from refunds)::int refunds, (select count(*) from enrolments where status = 'active')::int active_enrolments,
    (select count(*) from attendance_monthly)::int monthly, (select count(*) from tests)::int tests, (select count(*) from attempts)::int attempts, (select count(*) from collections_daily)::int collections_daily, (select count(*) from test_stats)::int test_stats`;
  console.log(`Dataset: ${JSON.stringify(c)}\n`);
  const rec = await reconcileSummaries(db);
  console.log(`Reconcile: ok=${rec.ok} (collections rows ${rec.collections.sourceRows}/${rec.collections.summaryRows}, received ${rec.collections.receivedPaise.source}/${rec.collections.receivedPaise.summary}, refunded ${rec.collections.refundedPaise.source}/${rec.collections.refundedPaise.summary}; tests attempts ${rec.tests.attempts.source}/${rec.tests.attempts.summary}, score ${rec.tests.scoreSum.source}/${rec.tests.scoreSum.summary})\n`);

  const yearAgo = addDays(today, -364);
  console.log("| Read | Rows | SQL statements | Median ms | p95 ms | Max ms |\n|---|---|---|---|---|---|");
  // The dashboard is these seven reads in parallel (src/app/(app)/dashboard/page.tsx); here the sum of each page's calls, run as the page runs them.
  const dashboard = (s: Scope) => () => Promise.all([listBranches(db, s), countByRole(db, s), listAudit(db, s, { limit: 8 }), countStudents(db, s), countPendingRequests(db, s), feeSummary(db, s, { from: today, to: today }), totalDues(db, s)]);
  await measure("Dashboard (all seven reads together), owner", dashboard(owner), { runs: 15 });
  await measure("Dashboard, Geeta Nagar branch admin", dashboard(geeta), { runs: 15 });
  await measure("  Collected today (feeSummary, from the daily summary)", () => feeSummary(db, owner, { from: today, to: today }), { explain: /collections_daily/ });
  await measure("  Fees outstanding (totalDues, set-based)", () => totalDues(db, owner), { explain: /sum\(/ });
  await measure("Collections report, this month, owner", () => collectionsReport(db, owner, { from: `${today.slice(0, 8)}01`, to: today, limit: 500 }));
  await measure("Collections report, the whole year, owner", () => collectionsReport(db, owner, { from: yearAgo, to: today, limit: 500 }));
  await measure("Collections report, the whole year, Geeta Nagar", () => collectionsReport(db, geeta, { from: yearAgo, to: today, limit: 500 }));
  const firstDues = await pageDues(db, owner, { sort: "overdue" });
  let cursor = firstDues.next;
  for (let i = 0; i < 100 && cursor; i++) cursor = (await pageDues(db, owner, { sort: "overdue", size: 50, cursor })).next;
  await measure("Dues report, most overdue first, page 1 (30 rows) + totals", () => Promise.all([pageDues(db, owner, { sort: "overdue" }), duesSummary(db, owner)]).then(([p]) => p), { explain: /order by -/ });
  await measure("Dues report, most overdue first, a page ~5,000 students deep", () => pageDues(db, owner, { sort: "overdue", size: 50, cursor: cursor ?? undefined }));
  await measure("Dues report, by name, page 1 (the old order)", () => pageDues(db, owner, {}));
  await measure("Attendance report, this month, below 75% (limit 200), owner", () => attendanceReport(db, owner, { month: today.slice(0, 7), lowOnly: true, limit: 200 }));
  await measure("Attendance report, a month 6 months back, owner", () => attendanceReport(db, owner, { month: addDays(today, -183).slice(0, 7), lowOnly: true, limit: 200 }));
  await measure("Tests report, last 90 days, page 1 + batch roll-up + totals, owner", () => testsReport(db, owner, { from: addDays(today, -89), to: today }));
  await measure("Tests report, the whole year, owner", () => testsReport(db, owner, { from: yearAgo, to: today }));
  console.log(rows.join("\n"));

  // ---- streamed CSV: heap before / peak during / after, against the same export held in memory -----------------------------------------------------
  const yr = { from: yearAgo, to: today };
  console.log("\n### Streamed CSV (the route handler's code path, one chunk of 1,000 rows in memory at a time)\n");
  console.log("| Export | Rows | CSV MB | Pieces | ms | Heap before MB | Heap peak MB | Heap after MB | RSS peak MB |\n|---|---|---|---|---|---|---|---|---|");
  const a = await streamMemory("Test results, last 20 days", { kind: "tests", from: addDays(today, -19), to: today }, owner);
  const b = await streamMemory("Test results, whole year", { kind: "tests", ...yr }, owner);
  await streamMemory("Dues, everyone, most overdue first", { kind: "dues" }, owner);
  await streamMemory("Attendance, this month", { kind: "attendance", month: today.slice(0, 7) }, owner);
  await streamMemory("Collections, whole year", { kind: "collections", ...yr }, owner);
  console.log(memRows.join("\n"));
  console.log(`\nPeak heap growth: ${mb(a.peakGrowth)} MB at ${a.rows.toLocaleString("en-IN")} rows, ${mb(b.peakGrowth)} MB at ${b.rows.toLocaleString("en-IN")} rows.`);

  // The same year of test results built the old way (every row in an array, then one string), for contrast.
  const plan = await planExport(db, owner, { kind: "tests", ...yr });
  gc!();
  const h0 = process.memoryUsage().heapUsed;
  const all: (string | number | null)[][] = [];
  for await (const chunk of plan.chunks()) all.push(...chunk);
  const text = toCsv(plan.header, all);
  const h1 = process.memoryUsage().heapUsed;
  console.log(`Buffered baseline (all rows in an array, then one CSV string): ${all.length.toLocaleString("en-IN")} rows, ${mb(Buffer.byteLength(text))} MB of CSV, heap grew ${mb(h1 - h0)} MB.`);
  all.length = 0;

  // ---- the slow-job path --------------------------------------------------------------------------------------------------------------------------
  const params: ExportParams = { kind: "tests", ...yr };
  const t0 = performance.now();
  const row = await requestExport(db, owner, params, await planExport(db, owner, params));
  const tReq = performance.now() - t0;
  const t1 = performance.now();
  await buildExport(db, row.id);
  const tBuild = performance.now() - t1;
  const [done] = rowsOf<{ rows: number; bytes: number; status: string }>(await db.execute(sql`select rows, bytes, status from report_exports where id = ${row.id}::uuid`));
  console.log(`\nSlow-job path: queue the export ${tReq.toFixed(0)} ms; the job builds ${done.rows.toLocaleString("en-IN")} rows into ${mb(done.bytes)} MB gzipped in ${tBuild.toFixed(0)} ms (status ${done.status}).`);
  await sqlc`delete from report_exports where id = ${row.id}`;
  await sqlc`delete from jobs where key = ${"report_export:" + row.id}`;

  console.log("\n### EXPLAIN (ANALYZE, BUFFERS)\n");
  console.log(explains.join("\n"));
  await sqlc.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
