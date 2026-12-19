/**
 * R7 migration check against a real Postgres (throwaway docker container), never production:
 *   R7_CHECK_URL=postgres://postgres:x@127.0.0.1:55432/postgres npx tsx scripts/r7-pg-check.ts
 * 1. migrates to 0020 (journal cut), 2. loads the three-branch demo world, 3. adds clashes, 4. applies 0021, 5. prints and asserts the result,
 * 6. applies 0021 again and asserts nothing changed.
 */
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";

const url = process.env.R7_CHECK_URL;
if (!url || !/127\.0\.0\.1|localhost/.test(url)) throw new Error("R7_CHECK_URL must point at a local throwaway Postgres");
const ok = (c: boolean, m: string) => {
  console.log(`${c ? "PASS" : "FAIL"} ${m}`);
  if (!c) process.exitCode = 1;
};
const rows = async (client: postgres.Sql, q: string) => (await client.unsafe(q)) as unknown as Record<string, unknown>[];

async function main() {
  const client = postgres(url!, { max: 1, onnotice: () => {}, prepare: false });
  const db = drizzle(client, { schema }) as unknown as DB;
  await client.unsafe("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public; create extension if not exists pg_trgm;");
  // 1. migrate up to 0020 using a copy of drizzle/ with the last journal entry removed
  const tmp = mkdtempSync(join(tmpdir(), "r7-mig-"));
  cpSync("drizzle", tmp, { recursive: true });
  const jp = join(tmp, "meta", "_journal.json");
  const j = JSON.parse(readFileSync(jp, "utf8"));
  j.entries = j.entries.filter((e: { tag: string }) => !e.tag.startsWith("0021_"));
  writeFileSync(jp, JSON.stringify(j));
  await migrate(drizzle(client), { migrationsFolder: tmp });
  rmSync(tmp, { recursive: true, force: true });
  console.log("migrated to 0020");
  // 2. the three-branch demo world
  const { seed, DEMO_IDS } = await import("../src/db/seed");
  await seed(db, { multiBranch: true });
  // 3. extra clashes: a same-name batch in another branch and same-day cash closes
  await client.unsafe(`insert into batches (branch_id, programme_id, name, timing, capacity) values ('${DEMO_IDS.kalyanpur}','${DEMO_IDS.progJunior}','Class 10 Morning','x',5)`);
  await client.unsafe(`insert into cash_closes (branch_id, close_date, expected_paise, counted_paise) values ('${DEMO_IDS.geeta}','2026-06-01',1000,1000),('${DEMO_IDS.kalyanpur}','2026-06-01',500,450)`);
  const count = async (t: string) => Number((await rows(client, `select count(*)::int n from ${t}`))[0].n);
  const tables = ["students", "batches", "enrolments", "payments", "refunds", "fee_instalments", "attendance_sessions", "announcements", "users"];
  const before: Record<string, number> = {};
  for (const t of tables) before[t] = await count(t);
  console.log("before:", JSON.stringify(before), "branches:", JSON.stringify(await rows(client, "select code, name, active from branches order by created_at, id")));
  // 4. apply 0021 with the real migrator on the real drizzle/ folder
  const t0 = Date.now();
  await migrate(drizzle(client), { migrationsFolder: "drizzle" });
  console.log(`0021 applied in ${Date.now() - t0} ms`);
  const br = await rows(client, "select code, name, active from branches order by created_at, id");
  console.log("branches:", JSON.stringify(br));
  ok(br.filter((b) => b.active).length === 1 && br.find((b) => b.active)!.name === "Namak Factory", "exactly one active branch, Namak Factory");
  ok(br.length === 3, "no branch row was deleted");
  for (const t of tables) ok((await count(t)) === before[t], `row count unchanged: ${t} (${before[t]})`);
  const stray = await rows(client, `select c.table_name t from information_schema.columns c join information_schema.tables tb on tb.table_name=c.table_name and tb.table_schema='public' and tb.table_type='BASE TABLE' where c.table_schema='public' and c.column_name='branch_id' and c.table_name not in ('branches','audit_log','user_branches','branch_counters','ai_switches','branch_contacts')`);
  let strays = 0;
  for (const { t } of stray) strays += Number((await rows(client, `select count(*)::int n from ${t} where branch_id <> '${DEMO_IDS.geeta}'`))[0].n);
  ok(strays === 0, `no row in ${stray.length} branch-scoped tables points at an archived branch`);
  const dupReceipts = await rows(client, "select receipt_no, count(*)::int n from payments group by receipt_no having count(*) > 1");
  ok(dupReceipts.length === 0, "receipt numbers are unique");
  console.log("renamed batches:", JSON.stringify(await rows(client, "select name from batches where name like '%(%' order by name")));
  console.log("payment notes:", JSON.stringify(await rows(client, "select receipt_no, note from payments where note like '%was%' order by receipt_no")));
  console.log("cash close 2026-06-01:", JSON.stringify(await rows(client, "select expected_paise, counted_paise, note from cash_closes where close_date='2026-06-01'")));
  console.log("counter:", JSON.stringify(await rows(client, "select kind, value from branch_counters")), "max receipt:", JSON.stringify(await rows(client, "select max(receipt_no) m from payments")));
  const audit = await rows(client, "select entity_id, details->>'fromCode' code, details->>'rowsMoved' moved, jsonb_array_length(details->'changes') changes from audit_log where action='centre.merge' order by created_at");
  console.log("audit centre.merge:", JSON.stringify(audit));
  ok(audit.length === 2, "one centre.merge audit row per merged branch");
  // 6. idempotent: run the migration SQL again by hand
  const mig = readFileSync("drizzle/0021_r7_single_centre.sql", "utf8");
  const snap = JSON.stringify(await rows(client, "select id, receipt_no, note from payments order by id"));
  const a1 = await count("audit_log");
  await client.unsafe(mig);
  ok(JSON.stringify(await rows(client, "select id, receipt_no, note from payments order by id")) === snap && (await count("audit_log")) === a1, "second run changes nothing");
  await client.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
