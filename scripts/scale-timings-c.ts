/**
 * LOCAL-ONLY timings for closures and bulk changes against the scale seed (scripts/seed-scale.ts + scripts/seed-scale-notifications.ts).
 *   SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55436/gc_scale npx tsx scripts/scale-timings-c.ts
 * Each timing is the whole server function (all its queries) through postgres.js with max_pipeline 1 (the production setting), warm connection, no
 * network. It PUBLISHES real changes (closures, bulk changes and their undos) into the local database, so use a throw-away one. Refuses non-local hosts.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { DEMO_IDS } from "../src/db/seed";
import { loadAuthedUser } from "../src/server/auth-core";
import { makeScope, type Scope } from "../src/server/scope";
import { ensureOccurrences } from "../src/server/occurrences";
import { previewClosure, publishClosure, revertClosure } from "../src/server/closures";
import { applyBulk, previewBulk, revertBulk, type BulkInput } from "../src/server/bulk";
import { addDays, todayIST } from "../src/lib/money";

const url = process.env.SCALE_PG_URL;
if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname)) throw new Error("SCALE_PG_URL must be a LOCAL Postgres.");

let statements = 0;
const sqlc = postgres(url, { max: 5, prepare: false, max_pipeline: 1, onnotice: () => {}, debug: () => void statements++ });
const db = drizzle(sqlc, { schema }) as unknown as DB;
const rows: string[] = [];

async function timed<T>(label: string, fn: () => Promise<T>, note: (r: T) => string = () => ""): Promise<T> {
  statements = 0;
  const t = performance.now();
  const r = await fn();
  const ms = performance.now() - t;
  rows.push(`| ${label} | ${ms.toFixed(0)} | ${statements} | ${note(r)} |`);
  return r;
}

async function scopeOf(id: string): Promise<Scope> {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("user missing: run seed-scale first");
  return makeScope(u);
}

const recipients = async (where: string) => Number((await sqlc.unsafe(`select count(*)::int n from notification_recipients r join notification_events e on e.id = r.event_id where ${where}`))[0].n);

async function main() {
  const owner = await scopeOf(DEMO_IDS.owner);
  const today = todayIST();
  const [c] = await sqlc`select (select count(*) from students)::int students, (select count(*) from batches)::int batches, (select count(*) from timetable_slots)::int slots, (select count(*) from parent_links)::int parent_links`;
  console.log(`Dataset: ${JSON.stringify(c)}.\n`);

  // A teacher with a heavy load in Geeta: 5 of the largest batches, 6 days a week, one evening hour per batch (no clashes by construction).
  const [heavy] = await sqlc`
    insert into users (id, role, name, phone, password_hash) values ('00000000-0000-4000-8000-000000009001', 'teacher', 'Scale Heavy Teacher', '9799999991', 'x')
    on conflict (id) do update set name = excluded.name returning id`;
  await sqlc`insert into user_branches (user_id, branch_id) values (${heavy.id}, ${DEMO_IDS.geeta}) on conflict do nothing`;
  const big = await sqlc`
    select e.batch_id as id, count(*)::int n from enrolments e join batches b on b.id = e.batch_id
    where b.name like 'Scale Batch%' and b.branch_id = ${DEMO_IDS.geeta} and e.status = 'active' group by e.batch_id order by n desc limit 5`;
  let hv = 0;
  for (const [i, b] of big.entries()) {
    await sqlc`insert into batch_teachers (batch_id, teacher_id) values (${b.id}, ${heavy.id}) on conflict do nothing`;
    for (let wd = 1; wd <= 6; wd++) {
      await sqlc`
        insert into timetable_slots (branch_id, batch_id, weekday, start_min, end_min, room, teacher_id, subject)
        values (${DEMO_IDS.geeta}, ${b.id}, ${wd}, ${(18 + i) * 60}, ${(19 + i) * 60}, ${`HV-${i}-${wd}`}, ${heavy.id}, 'Heavy')`;
      hv++;
    }
  }
  const heavyStudents = Number((await sqlc`select count(distinct e.student_id)::int n from enrolments e where e.status = 'active' and e.batch_id in ${sqlc(big.map((b) => b.id as string))}`)[0].n);
  console.log(`Heavy teacher: ${hv} weekly slots over 5 batches (${big.map((b) => b.n).join(", ")} students; ${heavyStudents} distinct students).\n`);

  // 1. The generator: does the closure join slow the hot path?
  const r1 = { from: addDays(today, 100), to: addDays(today, 127) };
  const r2 = { from: addDays(today, 200), to: addDays(today, 227) };
  await timed("Generate 28 days, nothing generated yet, no closure", () => ensureOccurrences(db, r1));
  await timed("Generate the same 28 days again (everything exists)", () => ensureOccurrences(db, r1));
  const nOcc = Number((await sqlc`select count(*)::int n from timetable_occurrences where date >= ${r1.from} and date <= ${r1.to}`)[0].n);
  rows[rows.length - 2] += "";
  await publishClosure(db, owner, { branchId: null, dateFrom: r2.from, dateTo: addDays(r2.from, 6), title: "Scale future closure", kind: "holiday" });
  await timed("Generate 28 days where a 7-day all-branch closure applies (classes born cancelled)", () => ensureOccurrences(db, { from: addDays(r2.from, 7), to: addDays(r2.from, 7 + 27) }));
  await timed("Generate 28 days that include the closure (born cancelled, one exception each)", () => ensureOccurrences(db, r2));
  const born = Number((await sqlc`select count(*)::int n from timetable_exceptions x join closures c on c.id = x.closure_id where c.title = 'Scale future closure'`)[0].n);
  console.log(`28 days = ${nOcc} classes; the closure at +200 days cancelled ${born} classes as they were generated.\n`);

  // 2. Closures. One branch for one day, one branch for a week, every branch for a week.
  const tomorrow = addDays(today, 1);
  const geetaDay = { branchId: DEMO_IDS.geeta as string | null, dateFrom: tomorrow, dateTo: tomorrow, title: "Scale Geeta day", kind: "holiday" as const };
  const pv = await timed("Closure preview: Geeta, 1 day", () => previewClosure(db, owner, geetaDay), (p) => `${p.total} classes, ${p.families} families`);
  const c1 = await timed("Closure publish: Geeta, 1 day (cancel + one notice)", () => publishClosure(db, owner, geetaDay), (r) => `${r.cancelled} classes cancelled`);
  console.log(`Geeta day: ${pv.total} classes, notice rows ${await recipients(`e.closure_id = '${c1.closureId}'`)}.`);
  await timed("Closure undo: Geeta, 1 day", () => revertClosure(db, owner, c1.closureId), (r) => `${r.restored} restored`);

  const week = { dateFrom: addDays(today, 2), dateTo: addDays(today, 8) };
  const geetaWeek = { branchId: DEMO_IDS.geeta as string | null, ...week, title: "Scale Geeta week", kind: "holiday" as const };
  await timed("Closure preview: Geeta, 7 days", () => previewClosure(db, owner, geetaWeek), (p) => `${p.total} classes, ${p.families} families`);
  const c2 = await timed("Closure publish: Geeta, 7 days", () => publishClosure(db, owner, geetaWeek), (r) => `${r.cancelled} classes cancelled`);
  console.log(`Geeta week notice rows: ${await recipients(`e.closure_id = '${c2.closureId}'`)}.`);
  await timed("Closure undo: Geeta, 7 days", () => revertClosure(db, owner, c2.closureId), (r) => `${r.restored} restored`);

  const all = { branchId: null, ...week, title: "Scale every-branch week", kind: "holiday" as const };
  await timed("Closure preview: every branch, 7 days", () => previewClosure(db, owner, all), (p) => `${p.total} classes, ${p.families} families`);
  const c3 = await timed("Closure publish: every branch, 7 days (all families told once)", () => publishClosure(db, owner, all), (r) => `${r.cancelled} classes cancelled`);
  console.log(`Every-branch week notice rows: ${await recipients(`e.closure_id = '${c3.closureId}'`)}.`);
  await timed("Closure undo: every branch, 7 days", () => revertClosure(db, owner, c3.closureId), (r) => `${r.restored} restored`);
  console.log("");

  // 3. Bulk changes: the heavy teacher over 62 days.
  const from = addDays(today, 3);
  const base = { branchId: DEMO_IDS.geeta as string, mode: "shift" as const, teacherId: heavy.id as string, dateFrom: from, dateTo: addDays(from, 61), reasonCode: "teacher_leave" } satisfies BulkInput;
  const moveIn: BulkInput = { ...base, dayOffset: 1 };
  const pb = await timed("Bulk move +1 day, preview (every class and clash)", () => previewBulk(db, owner, moveIn), (p) => `${p.total} classes, ${p.clashing} clashes, ${p.families} families`);
  const ab = await timed("Bulk move +1 day, apply, leaving the boundary clashes alone (one transaction, notices per batch)", () => applyBulk(db, owner, { ...moveIn, expectedCount: pb.total, skipClashes: true }), (r) => `${r.changed} classes`);
  console.log(`Bulk move notice rows: ${await recipients(`e.bulk_id = '${ab.bulkId}'`)} in ${await recipients(`e.bulk_id = '${ab.bulkId}' and r.role = 'student'`)} student rows (${heavyStudents} distinct students, ${pb.batches} batches).`);
  await timed("Bulk move +1 day, undo (restore all, notices per batch)", () => revertBulk(db, owner, ab.bulkId), (r) => `${r.restored} restored`);

  const roomIn: BulkInput = { ...base, room: "Hall Scale" };
  const pr = await previewBulk(db, owner, roomIn);
  const ar = await timed("Bulk room change, apply", () => applyBulk(db, owner, { ...roomIn, expectedCount: pr.total }), (r) => `${r.changed} classes`);
  await timed("Bulk room change, undo", () => revertBulk(db, owner, ar.bulkId), (r) => `${r.restored} restored`);

  const [sub] = await sqlc`select u.id from users u join user_branches ub on ub.user_id = u.id where u.name like 'Scale Teacher%' and ub.branch_id = ${DEMO_IDS.geeta} order by u.id limit 1`;
  const swapIn: BulkInput = { ...base, mode: "swap", toTeacherId: sub.id as string };
  const ps = await previewBulk(db, owner, swapIn);
  const as = await timed("Bulk teacher swap, apply", () => applyBulk(db, owner, { ...swapIn, expectedCount: ps.total, skipClashes: true }), (r) => `${r.changed} classes, ${r.skipped} skipped`);
  await timed("Bulk teacher swap, undo", () => revertBulk(db, owner, as.bulkId), (r) => `${r.restored} restored`);

  // Statement count does not depend on the number of classes: a 1-week bulk move for comparison.
  const small = { ...moveIn, dateTo: addDays(from, 6) };
  const ps2 = await previewBulk(db, owner, small);
  const as2 = await timed("Bulk move +1 day, ONE week (for the statement count)", () => applyBulk(db, owner, { ...small, expectedCount: ps2.total, skipClashes: true }), (r) => `${r.changed} classes`);
  await revertBulk(db, owner, as2.bulkId);

  console.log("| Action | ms | SQL statements | Result |\n|---|---|---|---|");
  console.log(rows.join("\n"));
  const [t] = await sqlc`select (select count(*) from timetable_exceptions)::int exceptions, (select count(*) from notification_recipients)::int recipients, pg_size_pretty(pg_total_relation_size('timetable_exceptions')) exc_size`;
  console.log(`\nAfter the runs: ${JSON.stringify(t)}`);
  await sqlc.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
