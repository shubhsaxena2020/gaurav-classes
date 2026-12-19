/**
 * R9c migration check against a real Postgres 17 (throwaway docker container), never production:
 *   R9C_CHECK_URL=postgres://postgres:x@127.0.0.1:55433/postgres npx tsx scripts/r9c-pg-check.ts
 * Builds a Supabase-like cluster (anon/authenticated roles with default grants), migrates to 0020, loads the three-branch pre-R7 world with the audit
 * history the app writes, applies 0021, then 0022 (this round), and asserts: issued receipt labels, frozen audiences, cash close coverage, queued exports,
 * Data API denial for anon and authenticated (tables, sequences, RPC functions, tables created later), and that re-running 0022 changes nothing.
 */
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { checkDataApi, LOCKDOWN_SQL } from "../src/db/data-api-lockdown";

const url = process.env.R9C_CHECK_URL;
if (!url || !/127\.0\.0\.1|localhost/.test(url)) throw new Error("R9C_CHECK_URL must point at a local throwaway Postgres");
const ok = (c: boolean, m: string) => {
  console.log(`${c ? "PASS" : "FAIL"} ${m}`);
  if (!c) process.exitCode = 1;
};
type R = Record<string, unknown>;

async function migrateUpTo(client: postgres.Sql, keepBefore: string | null) {
  const tmp = mkdtempSync(join(tmpdir(), "r9c-mig-"));
  cpSync("drizzle", tmp, { recursive: true });
  const jp = join(tmp, "meta", "_journal.json");
  const j = JSON.parse(readFileSync(jp, "utf8"));
  if (keepBefore) j.entries = j.entries.filter((e: { tag: string }) => e.tag < keepBefore);
  writeFileSync(jp, JSON.stringify(j));
  await migrate(drizzle(client), { migrationsFolder: tmp });
  rmSync(tmp, { recursive: true, force: true });
}

async function main() {
  const client = postgres(url!, { max: 1, onnotice: () => {}, prepare: false });
  const q = async (s: string) => (await client.unsafe(s)) as unknown as R[];
  const db = drizzle(client, { schema }) as unknown as DB;
  await client.unsafe("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public; create extension if not exists pg_trgm;");
  await client.unsafe(`do $$ begin
      if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
      if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
    end $$;
    grant usage on schema public to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;`);

  // The app code needs the head schema to seed, so: migrate everything (0021 and 0022 are no-ops on an empty database), seed the three-branch world, then
  // put the database back into its pre-0022 state (columns blank, no marker) and replay 0021 and 0022 by hand over that data.
  await migrateUpTo(client, null);
  console.log("migrated to head");
  const { seed, DEMO_IDS } = await import("../src/db/seed");
  await seed(db, { multiBranch: true });
  // clashes: same-name batch, a source batch already named "<name> (KP)", same-day closes
  await client.unsafe(`insert into batches (branch_id, programme_id, name, timing, capacity) values
    ('${DEMO_IDS.kalyanpur}','${DEMO_IDS.progJunior}','Class 10 Morning','x',5),
    ('${DEMO_IDS.kalyanpur}','${DEMO_IDS.progJunior}','Class 10 Morning (KP)','x',5)`);
  await client.unsafe(`insert into cash_closes (branch_id, close_date, expected_paise, counted_paise) values ('${DEMO_IDS.geeta}','2026-06-01',1000,1000),('${DEMO_IDS.kalyanpur}','2026-06-01',500,450),('${DEMO_IDS.kalyanpur}','2026-06-02',700,700)`);
  // the history the app wrote before R7
  await client.unsafe(`insert into audit_log (user_name, branch_id, action, entity, entity_id, details, created_at)
    select 'cashier', branch_id, 'payment.record', 'payment', id::text, jsonb_build_object('receiptNo', receipt_no), now() - interval '2 hours' from payments`);
  await client.unsafe(`insert into audit_log (user_name, branch_id, action, entity, entity_id, details, created_at)
    select 'cashier', branch_id, 'cash.close', 'cash_close', id::text, '{}', now() - interval '2 hours' from cash_closes`);
  const [kpStudent] = await q(`select id, branch_id from students where branch_id='${DEMO_IDS.kalyanpur}' limit 1`);
  const [kdStudent] = await q(`select id, branch_id from students where branch_id='${DEMO_IDS.kakadeo}' limit 1`);
  const [ann] = await q(`insert into announcements (branch_id, title, body, created_at) values ('${DEMO_IDS.kalyanpur}','KP only notice','private to kp', now() - interval '3 hours') returning id`);
  await client.unsafe(`insert into audit_log (user_name, branch_id, action, entity, entity_id, created_at) values ('admin','${DEMO_IDS.kalyanpur}','announcement.create','announcement','${ann.id}', now() - interval '3 hours')`);
  const [ev] = await q(`insert into notification_events (kind, branch_id, announcement_id, title) values ('announcement','${DEMO_IDS.kalyanpur}','${ann.id}','KP only notice') returning id`);
  await client.unsafe(`insert into notification_recipients (event_id, role, student_id, branch_id) values ('${ev.id}','student','${kpStudent.id}','${DEMO_IDS.kalyanpur}')`);
  const [ann2] = await q(`insert into announcements (branch_id, title, body, created_at) values ('${DEMO_IDS.kakadeo}','KD notice, no recipients','x', now() - interval '3 hours') returning id`);
  await q(`insert into wins (branch_id, student_name, show_name, exam, result, created_by, created_at) values ('${DEMO_IDS.kalyanpur}','Private Student',true,'JEE','AIR 9','${DEMO_IDS.geeta}', now() - interval '3 hours') returning id`);
  await q(`insert into report_exports (user_id, kind, status, created_at) values ('${DEMO_IDS.geeta}','dues','queued', now() - interval '3 hours') returning id`);
  const prePays = await q(`select p.id, p.receipt_no, b.receipt_prefix pfx from payments p join branches b on b.id = p.branch_id order by p.id`);
  const preLabel = new Map(prePays.map((p) => [String(p.id), `${p.pfx || "RC"}-${String(p.receipt_no).padStart(5, "0")}`]));

  // unwind 0022's data effects, then replay 0021 and 0022
  await client.unsafe(`alter table payments disable trigger payments_issued_label_trg;
    update payments set issued_label='', issued_prefix='', issued_no=null, issued_branch_id=null, issued_fee_paise=null, issued_balance_paise=null;
    alter table payments enable trigger payments_issued_label_trg;
    update announcements set audience_frozen=false, frozen_branch_id=null; update wins set audience_frozen=false, frozen_branch_id=null;
    update cash_closes set coverage='centre', coverage_branch_id=null;
    delete from audit_log where action='r9c.preserve';
    grant all on all tables in schema public to anon, authenticated; grant all on all sequences in schema public to anon, authenticated;`);
  const pre = await checkDataApi(q);
  ok(pre.violations.length > 0, `with API grants open the lockdown check FAILS (${pre.violations.length} open items): the gate works`);
  await client.unsafe(readFileSync("drizzle/0021_r7_single_centre.sql", "utf8"));
  for (const part of readFileSync("drizzle/0024_r9c_receipts_audiences_lockdown.sql", "utf8").split("--> statement-breakpoint")) await client.unsafe(part);
  console.log("0021 + 0022 replayed");

  const pays = await q(`select id, receipt_no, issued_label, issued_prefix, issued_no, note from payments`);
  ok(pays.every((p) => p.issued_label === preLabel.get(String(p.id))), "every payment keeps the label it was issued with (old prefix and number), including renumbered ones");
  ok(pays.some((p) => Number(p.receipt_no) !== p.issued_no), "at least one receipt was renumbered by 0021 and still shows its issued number");
  const changedPrefix = pays.filter((p) => !String(p.issued_label).startsWith("NF-"));
  ok(changedPrefix.length > 0, "receipts of merged branches keep their own prefix (not the survivor's)");
  // prefix edit applies to future receipts only
  await client.unsafe(`update branches set receipt_prefix='ZZ' where id='${DEMO_IDS.geeta}'`);
  ok((await q(`select count(*)::int n from payments where issued_label like 'ZZ-%'`))[0].n === 0, "a prefix edit rewrites no issued label");
  let immutable = false;
  try { await client.unsafe(`update payments set issued_label='X-1' where id='${pays[0].id}'`); } catch { immutable = true; }
  ok(immutable, "the issued label cannot be updated");
  await client.unsafe(`update branches set receipt_prefix='NF' where id='${DEMO_IDS.geeta}'`);

  const [a1] = await q(`select audience_frozen f, frozen_branch_id b from announcements where id='${ann.id}'`);
  ok(a1.f === true && a1.b === DEMO_IDS.kalyanpur, "the KP notice is frozen and remembers branch KP");
  const vis = async (studentId: string, annId: string) => (await q(`select exists(select 1 from notification_events fe join notification_recipients fr on fr.event_id=fe.id where fe.announcement_id='${annId}' and fr.student_id='${studentId}') v`))[0].v;
  ok((await vis(String(kpStudent.id), String(ann.id))) === true && (await vis(String(kdStudent.id), String(ann.id))) === false, "only the KP student holds a recipient row for it (family rule)");
  ok((await q(`select audience_frozen f from announcements where id='${ann2.id}'`))[0].f === true, "a branch notice with no recipients is frozen (staff only)");
  ok((await q(`select audience_frozen f from wins where student_name='Private Student'`))[0].f === true, "the identifying private win is frozen");
  ok((await q(`select coverage, coverage_branch_id b from cash_closes where close_date='2026-06-02'`))[0].coverage === "legacy_branch", "a pre-merge cash close is labelled legacy_branch");
  ok((await q(`select coverage from cash_closes where close_date='2026-06-01'`))[0].coverage === "legacy_merged", "the summed same-day close is labelled legacy_merged");
  ok((await q(`select status from report_exports where kind='dues'`))[0].status === "failed", "the queued export from before the merge was invalidated");
  ok(((await q(`select count(*)::int n from batches where name like 'Class 10 Morning%'`))[0].n as number) >= 3, "colliding batch names did not roll the migration back");

  // Data API
  const rep = await checkDataApi(q);
  ok(rep.violations.length === 0, `after migrating, the Data API check is clean (${rep.violations.map((v) => v.object).join(", ")})`);
  const denied = async (role: string, stmt: string) => {
    try {
      await client.begin(async (tx) => { await tx.unsafe(`set local role ${role}`); await tx.unsafe(stmt); });
      return false;
    } catch (e) { return /permission denied/.test(String((e as Error).message)); }
  };
  await client.unsafe("create function public.rpc_probe() returns int language sql as 'select 1'");
  await client.unsafe(LOCKDOWN_SQL);
  for (const role of ["anon", "authenticated"]) {
    ok(await denied(role, "select * from students"), `${role}: reading students is denied`);
    ok(await denied(role, "insert into announcements (title, body) values ('x','y')"), `${role}: writing announcements is denied`);
    ok(await denied(role, "select nextval('payments_receipt_no_seq')") || await denied(role, "select 1 from payments"), `${role}: payments are denied`);
    ok(await denied(role, "select public.rpc_probe()"), `${role}: calling a public function (RPC) is denied`);
  }
  // a table created by a LATER migration
  await client.unsafe("create table public.later_table (id serial primary key, v text)");
  ok((await q("select relrowsecurity r from pg_class where relname='later_table'"))[0].r === true, "later table: row level security switched on by the event trigger (superuser here; elsewhere migrate re-applies it)");
  const late = await checkDataApi(q);
  ok(late.violations.every((v) => v.object.includes("later_table")) , "a table created later is the only thing open before the post-migrate step");
  await client.unsafe(LOCKDOWN_SQL);
  ok((await checkDataApi(q)).violations.length === 0, "re-applying the lockdown covers the later table");
  for (const role of ["anon", "authenticated"]) ok(await denied(role, "select * from later_table"), `${role}: later_table is denied`);

  // idempotent
  const mig = readFileSync("drizzle/0024_r9c_receipts_audiences_lockdown.sql", "utf8");
  const snap = JSON.stringify(await q("select p.id, p.issued_label, (select string_agg(a.audience_frozen::text, ',' order by a.id) from announcements a) af, (select string_agg(c.coverage, ',' order by c.id) from cash_closes c) cc from payments p order by p.id"));
  const aud = (await q("select count(*)::int n from audit_log"))[0].n;
  for (const part of mig.split("--> statement-breakpoint")) await client.unsafe(part);
  ok(JSON.stringify(await q("select p.id, p.issued_label, (select string_agg(a.audience_frozen::text, ',' order by a.id) from announcements a) af, (select string_agg(c.coverage, ',' order by c.id) from cash_closes c) cc from payments p order by p.id")) === snap && (await q("select count(*)::int n from audit_log"))[0].n === aud, "running 0022 again changes nothing");
  await client.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
