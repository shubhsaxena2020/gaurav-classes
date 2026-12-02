/**
 * LOCAL-ONLY timing and EXPLAIN report for the list pages against the scale seed (scripts/seed-scale.ts).
 *   SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55432/gc_scale npx tsx scripts/scale-timings.ts
 * Prints markdown for docs/SCALE-A.md. Each timing is the whole server function (all its queries) for one page.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { DEMO_IDS } from "../src/db/seed";
import { loadAuthedUser } from "../src/server/auth-core";
import { makeScope, type Scope } from "../src/server/scope";
import { pageStudents, pageEnrolments } from "../src/server/students";
import { pageBatches } from "../src/server/academic";
import { duesSummary, feeSummary, pageDues, pagePayments, paymentsSummary, searchFeeEnrolments, totalDues } from "../src/server/fees";
import { addDays, todayIST } from "../src/lib/money";
import { canPlace, cancelOccurrence, ensureOccurrences, listOccurrences, occurrencesForBatches, revertException } from "../src/server/occurrences";

const url = process.env.SCALE_PG_URL;
if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname)) throw new Error("SCALE_PG_URL must be a LOCAL Postgres.");

const captured: { query: string; params: unknown[] }[] = [];
const sqlc = postgres(url, { max: 5, prepare: false, max_pipeline: 1, onnotice: () => {}, debug: (_c, query, params) => void captured.push({ query, params: params as unknown[] }) });
const db = drizzle(sqlc, { schema }) as unknown as DB;

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
async function time<T>(fn: () => Promise<T>, runs = 7) {
  const ms: number[] = [];
  let last!: T;
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    last = await fn();
    ms.push(performance.now() - t);
  }
  return { ms, last, med: median(ms), max: Math.max(...ms) };
}

const rows: string[] = [];
const explains: string[] = [];
async function measure(label: string, fn: () => Promise<{ rows?: unknown[] } | unknown>, opts: { explain?: RegExp } = {}) {
  const r = await time(fn);
  const n = (r.last as { rows?: unknown[] })?.rows?.length;
  rows.push(`| ${label} | ${n ?? "-"} | ${r.med.toFixed(0)} | ${r.max.toFixed(0)} |`);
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
  const today = todayIST();
  const [{ n: students }] = await sqlc`select count(*)::int n from students`;
  const [{ n: payments }] = await sqlc`select count(*)::int n from payments`;
  const [{ n: enrol }] = await sqlc`select count(*)::int n from enrolments`;
  console.log(`Dataset: ${students} students, ${enrol} enrolments, ${payments} payments.\n`);
  await pageStudents(db, owner, {}); // warm the connection and the plan cache

  // Walk to a deep page by following the cursor (what a user clicking Next 150 times would reach).
  async function deep<T extends { next: string | null }>(first: () => Promise<T>, step: (c: string) => Promise<T>, pages: number) {
    let p = await first();
    for (let i = 0; i < pages && p.next; i++) p = await step(p.next);
    return p;
  }

  console.log("| Page | Rows | Median ms | Max ms |\n|---|---|---|---|");
  await measure("Students, owner, page 1", () => pageStudents(db, owner, {}), { explain: /from "students"/ });
  const d = await deep(() => pageStudents(db, owner, {}), (c) => pageStudents(db, owner, { cursor: c }), 150);
  await measure("Students, owner, page 150 (cursor)", () => pageStudents(db, owner, { cursor: d.next! }), { explain: /from "students"/ });
  await measure("Students, Geeta admin, page 1", () => pageStudents(db, geeta, {}), { explain: /from "students"/ });
  await measure("Students, search name \"Priya Sharma\"", () => pageStudents(db, owner, { q: "Priya Sharma" }), { explain: /ilike/ });
  await measure("Students, search \"Sharma\" (common)", () => pageStudents(db, owner, { q: "Sharma" }), { explain: /ilike/ });
  await measure("Students, search phone digits \"9100004\"", () => pageStudents(db, owner, { q: "9100004" }), { explain: /ilike/ });
  await measure("Students, search 2 letters \"pr\"", () => pageStudents(db, owner, { q: "pr" }));
  await measure("Students, search no match \"zzzzq\"", () => pageStudents(db, owner, { q: "zzzzq" }), { explain: /ilike/ });
  const batchRow = (await sqlc`select id from batches where name like 'Scale Batch 007%' limit 1`)[0].id as string;
  await measure("Batch roster, page 1", () => pageEnrolments(db, owner, { batchId: batchRow }), { explain: /from "enrolments"/ });
  await measure("Batch roster, search \"Sharma\"", () => pageEnrolments(db, owner, { batchId: batchRow, q: "Sharma" }));
  await measure("Batches, owner, page 1", () => pageBatches(db, owner, {}), { explain: /from "batches"/ });
  await measure("Batches, search \"Maths\"", () => pageBatches(db, owner, { q: "Maths" }));
  await measure("Payments, owner, last 30 days, page 1", () => pagePayments(db, owner, { from: new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10), to: today }), { explain: /from "payments"/ });
  const pp = await deep(() => pagePayments(db, owner, {}), (c) => pagePayments(db, owner, { cursor: c }), 100);
  await measure("Payments, all time, page 100 (cursor)", () => pagePayments(db, owner, { cursor: pp.next! }), { explain: /from "payments"/ });
  await measure("Payments, summary (count + net) last 60 days", async () => paymentsSummary(db, owner, { from: new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10), to: today }), { explain: /count\(\*\)/ });
  await measure("Dues, owner, page 1", () => pageDues(db, owner, { today }), { explain: /from "enrolments"/ });
  await measure("Dues, overdue only, page 1", () => pageDues(db, owner, { today, onlyOverdue: true }), { explain: /from "enrolments"/ });
  await measure("Dues, search \"Sharma\"", () => pageDues(db, owner, { today, q: "Sharma" }));
  await measure("Dues, summary (total, overdue, counts)", async () => duesSummary(db, owner, { today }), { explain: /count\(\*\)/ });
  await measure("Dashboard: totalDues + feeSummary(month)", async () => ({ a: await totalDues(db, owner), b: await feeSummary(db, owner, { from: today.slice(0, 8) + "01", to: today }) }));
  await measure("Collect-fee search \"Verma\"", async () => ({ rows: await searchFeeEnrolments(db, owner, "Verma") }));
  // Phase B: occurrences at this size (about 1,000 weekly slots).
  const tomorrow = addDays(today, 1);
  const t0 = performance.now();
  await ensureOccurrences(db, { from: tomorrow, to: addDays(tomorrow, 27) });
  const coldGen = performance.now() - t0;
  const [{ n: occN }] = await sqlc`select count(*)::int n from timetable_occurrences`;
  await measure("Occurrences: generate 28 days again (idempotent, nothing to insert)", async () => ensureOccurrences(db, { from: tomorrow, to: addDays(tomorrow, 27) }));
  let day = addDays(tomorrow, 2);
  while (new Date(`${day}T00:00:00Z`).getUTCDay() === 0) day = addDays(day, 1); // Sundays have no classes
  await measure("Timetable page: one day, owner, 200 classes", () => listOccurrences(db, owner, { from: day, to: day, limit: 200 }).then((r) => ({ rows: r })), { explain: /from "timetable_occurrences"/ });
  await measure("Timetable page: one day, Geeta admin, one batch", () => listOccurrences(db, geeta, { from: day, to: day, batchId: batchRow }).then((r) => ({ rows: r })));
  await measure("Student home: today + week of changes, one batch", async () => ({ rows: await occurrencesForBatches(db, [batchRow], today, addDays(today, 7)) }));
  await measure("canPlace for a candidate class (all branches, one date)", async () => ({ rows: await canPlace(db, { date: day, branchId: DEMO_IDS.geeta, batchId: batchRow, teacherId: null, room: "R1", startMin: 600, endMin: 660 }) }));
  const one = (await sqlc`select id from timetable_occurrences where date = ${day} and branch_id = ${DEMO_IDS.geeta} and status = 'scheduled' limit 1`)[0].id as string;
  const cancelRuns: number[] = [];
  for (let i = 0; i < 5; i++) {
    const a = performance.now();
    const r = await cancelOccurrence(db, geeta, { occurrenceId: one, reasonCode: "other" });
    cancelRuns.push(performance.now() - a);
    await revertException(db, geeta, r.exceptionId);
  }
  rows.push(`| Cancel one class (lock, clash-free write, audit) | - | ${median(cancelRuns).toFixed(0)} | ${Math.max(...cancelRuns).toFixed(0)} |`);
  console.log(`First generation of 28 days: ${coldGen.toFixed(0)} ms (${occN} occurrences in the table afterwards).\n`);
  console.log(rows.join("\n"));
  console.log("\n### EXPLAIN (ANALYZE, BUFFERS)\n");
  console.log(explains.join("\n"));
  await sqlc.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
