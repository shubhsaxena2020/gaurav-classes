/**
 * LOCAL-ONLY timings for the CSV bulk import (phase G) against the scale seed (scripts/seed-scale.ts: 10,050 students already in the database).
 *   SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55436/gc_scale npx tsx scripts/scale-timings-g.ts
 * It IMPORTS real rows (batches, 10,000 students, 10,000 enrolments, a timetable) into that database, so use a throw-away one.
 * Refuses anything but localhost. Each import is timed as the whole server function: postgres.js with max_pipeline 1 (the production setting),
 * warm connection, no network.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { DEMO_IDS } from "../src/db/seed";
import { loadAuthedUser } from "../src/server/auth-core";
import { makeScope } from "../src/server/scope";
import { confirmImport, createImport, errorReportCsv, getImport, remainingRows, runImportChunk } from "../src/server/imports";

const url = process.env.SCALE_PG_URL;
if (!url) throw new Error("Set SCALE_PG_URL to a LOCAL Postgres (never the live database).");
const host = new URL(url).hostname;
if (!["localhost", "127.0.0.1", "::1"].includes(host)) throw new Error(`Refusing to import bulk data into non-local host ${host}.`);

const sqlc = postgres(url, { max: 5, prepare: false, max_pipeline: 1, onnotice: () => {} });
const db = drizzle(sqlc, { schema }) as unknown as DB;
const out: string[] = [];
const say = (s: string) => {
  out.push(s);
  console.log(s);
};
const enc = (t: string) => new TextEncoder().encode(t);
const csv = (...lines: string[]) => lines.join("\r\n") + "\r\n";
const ms = (n: number) => `${Math.round(n)} ms`;
const GN = DEMO_IDS.geeta;
const STUDENTS = Number(process.env.SCALE_IMPORT_STUDENTS ?? 10_000);

async function main() {
  const owner = makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!);
  const [{ n: before }] = await sqlc`select count(*)::int as n from students where branch_id = ${GN}`;
  say(`Geeta Nagar already holds ${before} students. Importing ${STUDENTS} more.\n`);

  async function run(kind: string, text: string, label: string) {
    const bytes = enc(text);
    let t = performance.now();
    const { id } = await createImport(db, owner, { kind, branchId: GN, fileName: `${kind}.csv`, bytes });
    const dry = performance.now() - t;
    const job = (await getImport(db, owner, id))!;
    t = performance.now();
    await confirmImport(db, owner, id);
    const confirm = performance.now() - t;
    const chunks: { rows: number; ms: number }[] = [];
    const start = performance.now();
    for (;;) {
      const c0 = performance.now();
      const r = await runImportChunk(db, id);
      if (r.rows) chunks.push({ rows: r.rows, ms: performance.now() - c0 });
      if (r.state !== "progress") break;
    }
    const total = performance.now() - start;
    const done = (await getImport(db, owner, id))!;
    say(`### ${label}\n`);
    say(`File ${(bytes.length / 1024).toFixed(0)} KB, ${job.totalRows} rows. Upload + parse + validate + stage (dry run): **${ms(dry)}**. Confirm: ${ms(confirm)}. Commit: **${ms(total)}** in ${chunks.length} chunk${chunks.length === 1 ? "" : "s"}. Result: ${JSON.stringify(done.resultT)}.\n`);
    if (chunks.length > 1 || chunks[0]?.rows > 1000) say(`Chunks (rows, ms): ${chunks.map((c) => `${c.rows} in ${Math.round(c.ms)}`).join("; ")}. Slowest ${ms(Math.max(...chunks.map((c) => c.ms)))}, median ${ms([...chunks].sort((a, b) => a.ms - b.ms)[Math.floor(chunks.length / 2)].ms)}.\n`);
    return { id, dry, total, done, chunks };
  }

  // 1. Batches: 25 batches of 500 seats.
  const progName = "Class 9-10 (Board foundation)";
  await run("batches", csv("name,programme,timing,start_date,end_date,capacity", ...Array.from({ length: 25 }, (_, i) => `SG Batch ${String(i + 1).padStart(2, "0")},${progName},Mon-Sat 5 pm,01/04/2026,31/03/2027,500`)), "Batches (25 rows)");

  // 2. Students: 10,000 rows, mixed phone formats, quoted commas.
  const phone = (i: number) => `96${String(10_000_000 + i)}`;
  const fmt = (i: number) => (i % 10 === 0 ? `+91 ${phone(i).slice(0, 5)} ${phone(i).slice(5)}` : i % 10 === 1 ? `0${phone(i)}` : phone(i));
  const studentLines = Array.from({ length: STUDENTS }, (_, i) => `"Scale Import ${i}${i % 7 === 0 ? ", Jr" : ""}",${fmt(i)},Guardian ${i},${fmt(i + 5_000_000)},${(i % 4) + 9}th,"Public School ${i % 50}"`);
  const studentFile = csv("name,phone,guardian_name,guardian_phone,class,school", ...studentLines);
  const rssBefore = process.memoryUsage().rss;
  const s1 = await run("students", studentFile, `Students (${STUDENTS} rows)`);
  say(`Process memory (RSS) ${(rssBefore / 1048576).toFixed(0)} MB before, ${(process.memoryUsage().rss / 1048576).toFixed(0)} MB after.\n`);
  const [{ n: afterStudents }] = await sqlc`select count(*)::int as n from students where branch_id = ${GN}`;
  say(`Students in Geeta Nagar: ${before} before, ${afterStudents} after (${afterStudents - before} added).\n`);

  // 3. Re-import the same file: nothing new.
  let t = performance.now();
  const again = await createImport(db, owner, { kind: "students", branchId: GN, fileName: "students.csv", bytes: enc(studentFile) });
  const reDry = performance.now() - t;
  const reJob = (await getImport(db, owner, again.id))!;
  let refused = "";
  try {
    await confirmImport(db, owner, again.id);
  } catch (e) {
    refused = (e as Error).message;
  }
  const [{ n: afterAgain }] = await sqlc`select count(*)::int as n from students where branch_id = ${GN}`;
  say(`### Re-import of the same file\n`);
  say(`Dry run **${ms(reDry)}**: ${JSON.stringify({ new: reJob.summaryT.new, exists: reJob.summaryT.exists, error: reJob.summaryT.error })}. Confirm refused: "${refused}". Students afterwards: ${afterAgain} (unchanged: ${afterAgain === afterStudents}).\n`);

  // 4. A dirty file: 150 bad rows among 10,000.
  const dirty = Array.from({ length: STUDENTS }, (_, i) => (i % 67 === 0 ? `X,${i % 2 ? "12345" : ""},,,,` : `Dirty Import ${i},${phone(i + 3_000_000)},G,,9th,`));
  t = performance.now();
  const d = await createImport(db, owner, { kind: "students", branchId: GN, fileName: "dirty.csv", bytes: enc(csv("name,phone,guardian_name,guardian_phone,class,school", ...dirty)) });
  const dDry = performance.now() - t;
  const dj = (await getImport(db, owner, d.id))!;
  t = performance.now();
  const rep = (await errorReportCsv(db, owner, d.id))!;
  say(`### A file with bad rows\n`);
  say(`Dry run of ${dj.totalRows} rows **${ms(dDry)}**: ${JSON.stringify({ new: dj.summaryT.new, exists: dj.summaryT.exists, error: dj.summaryT.error })}. Error report CSV (${rep.csv.split("\n").length - 2} lines, ${(rep.csv.length / 1024).toFixed(0)} KB) built in ${ms(performance.now() - t)}. First lines:\n\n\`\`\`\n${rep.csv.split("\n").slice(0, 4).join("\n")}\n\`\`\`\n`);
  await sqlc`delete from import_rows where job_id = ${d.id}`;
  await sqlc`update import_jobs set status = 'cancelled' where id = ${d.id}`;

  // 5. Enrolments: the 10,000 new students into the 25 new batches (round robin, 400 each).
  const enrolLines = Array.from({ length: STUDENTS }, (_, i) => `${phone(i)},,SG Batch ${String((i % 25) + 1).padStart(2, "0")},${i % 3 === 0 ? "05/01/2026" : ""}`);
  const e1 = await run("enrolments", csv("student_phone,student_name,batch,joined_on", ...enrolLines), `Enrolments (${STUDENTS} rows)`);
  void e1;
  const [{ n: enr }] = await sqlc`select count(*)::int as n from enrolments e join batches b on b.id = e.batch_id where b.name like 'SG Batch %'`;
  say(`Enrolments in the 25 new batches: ${enr}.\n`);

  // 6. Timetable: 25 batches x 8 slots, then a file with one clashing row.
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const slotLines: string[] = [];
  for (let b = 1; b <= 25; b++) for (let k = 0; k < 8; k++) slotLines.push(`SG Batch ${String(b).padStart(2, "0")},${days[k % 6]},${String(8 + Math.floor(k / 6) * 2).padStart(2, "0")}:00,${String(9 + Math.floor(k / 6) * 2).padStart(2, "0")}:00,SG-Room-${b}`);
  const tt = await run("timetable", csv("batch,day,start,end,room", ...slotLines), `Timetable (${slotLines.length} rows)`);
  void tt;
  const [{ n: slots }] = await sqlc`select count(*)::int as n from timetable_slots t join batches b on b.id = t.batch_id where b.name like 'SG Batch %'`;
  const clash = await createImport(db, owner, { kind: "timetable", branchId: GN, fileName: "clash.csv", bytes: enc(csv("batch,day,start,end,room", "SG Batch 01,Mon,08:30,09:30,", "SG Batch 02,Sun,08:00,09:00,SG-Room-1")) });
  const cj = (await getImport(db, owner, clash.id))!;
  let blocked = "";
  try {
    await confirmImport(db, owner, clash.id);
  } catch (e) {
    blocked = (e as Error).message;
  }
  const [{ n: slots2 }] = await sqlc`select count(*)::int as n from timetable_slots t join batches b on b.id = t.batch_id where b.name like 'SG Batch %'`;
  say(`Slots in the new batches: ${slots} (expected ${slotLines.length}). A second file with one clashing row and one good row: ${JSON.stringify({ new: cj.summaryT.new, error: cj.summaryT.error })}; confirm refused ("${blocked.slice(0, 60)}..."); slots afterwards ${slots2} (unchanged: ${slots2 === slots}).\n`);

  // Storage.
  const sizes = await sqlc`select pg_size_pretty(pg_total_relation_size('import_rows')) as rows_size, (select count(*)::int from import_rows) as rows_n, pg_size_pretty(pg_database_size(current_database())) as db_size`;
  say(`import_rows: ${sizes[0].rows_n} staged rows, ${sizes[0].rows_size} with indexes (database ${sizes[0].db_size}). Retention removes finished imports' rows after 30 days.\n`);
  const left = await remainingRows(db, s1.id);
  say(`Rows still waiting in the students import: ${left}.`);
  await sqlc.end();
}
main().catch(async (e) => {
  console.error(e);
  await sqlc.end({ timeout: 2 }).catch(() => {});
  process.exit(1);
});
