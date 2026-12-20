/**
 * Migration ledger and Data-API denial checks (plan A.4, A.8; Codex C-04).
 *
 *  Static  : journal contiguous and ordered, every entry has its .sql and its snapshot, no orphan .sql, the embedded PGlite module is in sync,
 *            harness migrations (journal tags NNNN_hNN_name, idx 26 and up, after r9's 0022-0025) come after r9 in order and each one that creates a table also enables RLS and revokes.
 *            Snapshots are required only up to idx 21: r9's 0022-0025 and the harness migrations are hand-written SQL (drizzle-kit snapshots stopped at 0021).
 *  Live PG : on a throwaway LOCAL Postgres (HARNESS_GATE_PG_URL, loopback only): apply the journal, re-apply every harness migration file twice
 *            (idempotent), then prove denial for the Supabase API roles (anon, authenticated, created here if absent):
 *            BEFORE the deploy-time lockdown (scripts/migrate.ts) the harness tables must already deny on their own; AFTER it every table must.
 *            "REST" = a real SELECT as each role on every public table (must fail with 42501 or see zero rows through RLS);
 *            "RPC"  = EXECUTE on every function in public that does not belong to an extension (must be denied).
 */
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

/** drizzle-kit snapshots exist for 0000-0021; r9 (0022-0025) and the harness migrations (0026+) are hand-written SQL without them. */
const SNAPSHOTS_THROUGH_IDX = 21;
const HARNESS_TAG = /^\d{4}_h\d{2}_[a-z0-9_]+$/;
/** The harness migrations: journal entries tagged NNNN_hNN_name. */
export function harnessEntries(e: { idx: number; tag: string; when: number }[]) {
  return e.filter((x) => /^\d{4}_h\d{2}_/.test(x.tag));
}

export type Check = { name: string; ok: boolean; detail?: string };

export function staticLedger(root: string): Check[] {
  const out: Check[] = [];
  const add = (name: string, ok: boolean, detail?: string) => out.push({ name, ok, detail: ok ? undefined : detail });
  const drizzleDir = join(root, "drizzle");
  const journal = JSON.parse(readFileSync(join(drizzleDir, "meta", "_journal.json"), "utf8")) as { entries: { idx: number; tag: string; when: number }[] };
  const e = journal.entries;
  add("journal idx is contiguous from 0", e.every((x, i) => x.idx === i), "gap or reorder in idx");
  add("journal tags are unique", new Set(e.map((x) => x.tag)).size === e.length, "duplicate tag");
  add("journal timestamps strictly increase", e.every((x, i) => i === 0 || x.when > e[i - 1].when), "a later entry has an earlier or equal `when`");
  add("every journal tag starts with its own number", e.every((x) => x.tag.startsWith(String(x.idx).padStart(4, "0") + "_")), "tag number differs from idx");
  const missingSql = e.filter((x) => !existsSync(join(drizzleDir, `${x.tag}.sql`))).map((x) => x.tag);
  add("every journal entry has its .sql file", missingSql.length === 0, missingSql.join(", "));
  const missingSnap = e.filter((x) => x.idx <= SNAPSHOTS_THROUGH_IDX).filter((x) => !existsSync(join(drizzleDir, "meta", `${String(x.idx).padStart(4, "0")}_snapshot.json`))).map((x) => x.tag);
  add("every journal entry up to idx 21 has its snapshot (later ones are hand-written SQL)", missingSnap.length === 0, missingSnap.join(", "));
  const onDisk = readdirSync(drizzleDir).filter((f) => f.endsWith(".sql"));
  const orphan = onDisk.filter((f) => !e.some((x) => `${x.tag}.sql` === f));
  add("no .sql file outside the journal in drizzle/", orphan.length === 0, orphan.join(", "));
  const gen = readFileSync(join(root, "src", "db", "migrations.generated.ts"), "utf8");
  const tags = [...gen.matchAll(/"tag": "([^"]+)"/g)].map((m) => m[1]);
  add("embedded PGlite migrations match the journal", tags.length === e.length && tags.every((t, i) => t === e[i].tag), `generated has ${tags.length}, journal has ${e.length}`);
  const hEntries = harnessEntries(e);
  const hfiles = hEntries.map((x) => `${x.tag}.sql`);
  add("harness migrations are tagged NNNN_hNN_name", hEntries.every((x) => HARNESS_TAG.test(x.tag)), hEntries.filter((x) => !HARNESS_TAG.test(x.tag)).map((x) => x.tag).join(", "));
  add("harness migrations come after r9 (idx 26 and up, contiguous at the end of the journal)", hEntries.length === 0 || (hEntries[0].idx >= 26 && e.slice(e.length - hEntries.length).every((x, i) => x === hEntries[i])), "a harness migration sits before r9 or between non-harness entries");
  add("no harness SQL file is left outside the journal in drizzle/harness/", !existsSync(join(drizzleDir, "harness")) || readdirSync(join(drizzleDir, "harness")).filter((f) => f.endsWith(".sql")).length === 0, "drizzle/harness/*.sql is not in the journal");
  for (const f of hfiles) {
    const sql = readFileSync(join(drizzleDir, f), "utf8").toLowerCase();
    if (!/create table/.test(sql)) continue;
    add(`${f}: creates tables, so enables RLS, denies and revokes in the same file`, /enable row level security/.test(sql) && /deny_all|using \(false\)/.test(sql) && /revoke all/.test(sql), "missing RLS, deny policy or revoke");
    add(`${f}: idempotent forms only`, !/create table (?!if not exists)/.test(sql) && !/create index (?!if not exists)(?!concurrently if not exists)/.test(sql), "bare CREATE TABLE/INDEX");
  }
  return out;
}

export type PgReport = { checks: Check[]; tablesChecked: number; harnessTables: string[]; functionsChecked: number; extensionFunctionsInPublic: number; extensionFunctionsAnonExecutable: number; applyMs: number };

const LOOPBACK = /^postgres(ql)?:\/\/[^@]*@(127\.0\.0\.1|localhost)(:|\/)/;

/** Everything here destroys and recreates schema public: loopback only. */
export async function livePgChecks(url: string, root: string): Promise<PgReport> {
  if (!LOOPBACK.test(url)) throw new Error("HARNESS_GATE_PG_URL must be a loopback (127.0.0.1 or localhost) throwaway Postgres");
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, detail: ok ? undefined : detail });
  const sql = postgres(url, { max: 1, onnotice: () => {}, prepare: false });
  const t0 = Date.now();
  try {
    await sql.unsafe("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public; create extension if not exists pg_trgm;");
    await sql.unsafe("do $$ begin if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if; if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if; end $$;");
    // Supabase grants the API roles access to everything in public by default; reproduce that so a missing lockdown is visible.
    await sql.unsafe("grant usage on schema public to anon, authenticated; alter default privileges in schema public grant all on tables to anon, authenticated; alter default privileges in schema public grant all on sequences to anon, authenticated; alter default privileges in schema public grant execute on functions to anon, authenticated;");
    const journal = JSON.parse(readFileSync(join(root, "drizzle", "meta", "_journal.json"), "utf8")) as { entries: { idx: number; tag: string; when: number }[] };
    const hEntries = harnessEntries(journal.entries);
    const hfiles = hEntries.map((x) => `${x.tag}.sql`);
    // Apply the non-harness part of the journal first so the harness tables are exactly the ones the harness migrations add.
    const cut = mkdtempSync(join(tmpdir(), "gate-ledger-cut-"));
    try {
      cpSync(join(root, "drizzle"), cut, { recursive: true });
      writeFileSync(join(cut, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.filter((x) => !hEntries.includes(x)) }));
      await migrate(drizzle(sql), { migrationsFolder: cut });
    } finally {
      rmSync(cut, { recursive: true, force: true });
    }
    const before = new Set((await sql`select tablename from pg_tables where schemaname='public'`).map((r) => String(r.tablename)));
    await migrate(drizzle(sql), { migrationsFolder: join(root, "drizzle") });
    add("journal applies to an empty database", true);
    for (const f of hfiles) {
      const text = readFileSync(join(root, "drizzle", f), "utf8");
      let first = true;
      try {
        await sql.unsafe(text);
        first = false;
        await sql.unsafe(text);
        add(`${f} applies, and applies again unchanged`, true);
      } catch (e) {
        add(`${f} applies, and applies again unchanged`, false, `${first ? "first" : "second"} run: ${(e as Error).message.slice(0, 160)}`);
      }
    }
    const tables = (await sql`select tablename from pg_tables where schemaname='public' order by 1`).map((r) => String(r.tablename));
    const harnessTables = tables.filter((t) => !before.has(t));
    const privFor = async (role: string, tablesList: string[]) =>
      (await sql`select c.relname, has_table_privilege(${role}, c.oid, 'select,insert,update,delete,truncate,references,trigger') any_priv, c.relrowsecurity rls
                 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and c.relname = any(${tablesList})`) as unknown as { relname: string; any_priv: boolean; rls: boolean }[];
    // A. BEFORE the deploy lockdown: the harness files must deny on their own.
    for (const role of ["anon", "authenticated"]) {
      const rows = await privFor(role, harnessTables);
      const bad = rows.filter((r) => r.any_priv || !r.rls).map((r) => r.relname);
      add(`harness tables deny ${role} on their own, before the deploy lockdown (RLS on, no privilege)`, harnessTables.length > 0 && bad.length === 0, bad.join(", ") || "no harness tables found");
    }
    // B. Run the lockdown exactly as scripts/migrate.ts does, then every table must deny.
    for (const t of tables) await sql.unsafe(`alter table public."${t}" enable row level security`);
    await sql.unsafe("revoke all on all tables in schema public from anon, authenticated; revoke all on all sequences in schema public from anon, authenticated; alter default privileges in schema public revoke all on tables from anon, authenticated");
    for (const role of ["anon", "authenticated"]) {
      const rows = await privFor(role, tables);
      add(`REST: every public table denies ${role} (privilege check)`, rows.length === tables.length && rows.every((r) => !r.any_priv && r.rls), rows.filter((r) => r.any_priv || !r.rls).map((r) => r.relname).join(", "));
      // Real statement as the role: must fail with insufficient_privilege or return no rows.
      let leaked = 0;
      for (const t of tables) {
        try {
          await sql.begin(async (tx) => {
            await tx.unsafe(`set local role ${role}`);
            const r = await tx.unsafe(`select 1 from public."${t}" limit 1`);
            if (r.length) leaked++;
          });
        } catch (e) {
          if ((e as { code?: string }).code !== "42501") leaked++;
        }
      }
      add(`REST: a real SELECT as ${role} on each of ${tables.length} tables fails or returns nothing`, leaked === 0, `${leaked} tables answered`);
    }
    const seqs = (await sql`select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='S'`).map((r) => String(r.relname));
    const seqBad: string[] = [];
    for (const q of seqs) for (const role of ["anon", "authenticated"]) if ((await sql`select has_sequence_privilege(${role}, ${`public."${q}"`}, 'usage,select,update') p`)[0].p) seqBad.push(`${role}:${q}`);
    add(`REST: no sequence is usable by anon or authenticated (${seqs.length} checked)`, seqBad.length === 0, seqBad.slice(0, 5).join(", "));
    const views = (await sql`select count(*)::int n from pg_views where schemaname='public'`)[0].n as number;
    add("no views in public (they would bypass table RLS unless security_invoker)", views === 0, `${views} views`);
    // C. RPC: functions in public that do not belong to an extension must not be executable by the API roles.
    const fns = (await sql`select p.oid, p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e')`) as unknown as { oid: number; proname: string }[];
    const fnBad: string[] = [];
    for (const f of fns) for (const role of ["anon", "authenticated"]) if ((await sql`select has_function_privilege(${role}, ${f.oid}::oid, 'execute') p`)[0].p) fnBad.push(`${role}:${f.proname}`);
    add(`RPC: no application function in public is executable by anon or authenticated (${fns.length} checked)`, fnBad.length === 0, fnBad.slice(0, 5).join(", "));
    const extFns = (await sql`select count(*)::int n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e')`)[0].n as number;
    const extAnon = (await sql`select count(*)::int n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e') and has_function_privilege('anon', p.oid, 'execute')`)[0].n as number;
    return { checks, tablesChecked: tables.length, harnessTables, functionsChecked: fns.length, extensionFunctionsInPublic: extFns, extensionFunctionsAnonExecutable: extAnon, applyMs: Date.now() - t0 };
  } finally {
    await sql.end({ timeout: 5 });
  }
}
