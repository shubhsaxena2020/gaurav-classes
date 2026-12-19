/**
 * Release gate for a production deploy (R9 M11 + H6, R14 RI-02). Exits 1 when the environment is not safe to serve real families:
 *   npx tsx --env-file=.env.production.local scripts/check-release.ts        (same as: npm run release:check)
 * It checks, against the REAL runtime connection (DATABASE_URL / POSTGRES_URL, the role the app signs in with) and the migration connection:
 *  - AUTH_SECRET and CRON_SECRET;
 *  - both URLs identify the same database, and the runtime role can really use the tables (privileges, row level security not applied to it, a rolled-back write);
 *  - the migration ledger on the runtime database reaches this release's head with the hashes of this checkout;
 *  - the Data API lockdown (read-only), on the migration connection;
 *  - the AI settings (allowlist, provider key, model, header) whenever AI is configured (set RELEASE_REQUIRE_AI=1 to make "not configured" a failure).
 */
import postgres from "postgres";
import { checkDataApi, formatReport } from "../src/db/data-api-lockdown";
import { aiProblems, expectedMigrations, identityProblems, ledgerProblems, runtimePrivilegeSql, type LedgerRow } from "../src/db/release-check";
import { appDbUrl, strictMigrateUrl } from "../src/db/url";

const problems: string[] = [];
const warnings: string[] = [];
if ((process.env.AUTH_SECRET ?? "").length < 32) problems.push("AUTH_SECRET is missing or shorter than 32 characters");
if (!process.env.CRON_SECRET) problems.push("CRON_SECRET is missing: every /api/cron route refuses calls without it, so daily maintenance, retention and class generation would stop");
else if (process.env.CRON_SECRET.length < 16) problems.push("CRON_SECRET is shorter than 16 characters");

type Row = Record<string, unknown>;
const open = (url: string) => postgres(url, { max: 1, prepare: false, onnotice: () => {} });

const identify = async (c: postgres.Sql) => {
  const [base] = (await c.unsafe(`select current_database()::text db, current_user::text role, coalesce(inet_server_addr()::text, '') addr, coalesce(inet_server_port()::text, '') port`)) as unknown as Row[];
  const sid = (await c.unsafe(`select system_identifier::text sid from pg_control_system()`).catch(() => null)) as unknown as Row[] | null;
  return { db: String(base.db), role: String(base.role), addr: String(base.addr), port: String(base.port), sid: sid?.[0]?.sid ? String(sid[0].sid) : null };
};

async function main() {
  const runtimeUrl = appDbUrl();
  const picked = strictMigrateUrl();
  const migUrl = "url" in picked ? picked.url : undefined;
  if (!runtimeUrl) problems.push("no runtime database URL (DATABASE_URL or POSTGRES_URL): the app would have no database in production");
  if ("error" in picked) problems.push(`migration URL: ${picked.error}`);

  // 1. Before anything else: both URLs must reach the SAME server and database (and the pinned one, when RELEASE_EXPECTED_DB_ID is set).
  if (runtimeUrl && migUrl) {
    const rt0 = open(runtimeUrl);
    const mg0 = open(migUrl);
    try {
      const ip = identityProblems(await identify(rt0), await identify(mg0), process.env.RELEASE_EXPECTED_DB_ID);
      problems.push(...ip);
      if (ip.length) {
        for (const p of problems) console.error(`FAIL ${p}`);
        console.log(`release check FAILED (${problems.length}): stopped before any other check`);
        process.exit(1);
      }
    } finally {
      await rt0.end();
      await mg0.end();
    }
  }

  if (runtimeUrl) {
    const rt = open(runtimeUrl);
    try {
      const [who] = (await rt.unsafe(`select current_database()::text db, current_user::text role, (select count(*)::int from pg_tables where schemaname = 'public') tables`)) as unknown as Row[];
      console.log(`runtime connection: database ${who.db}, role ${who.role}, ${who.tables} public tables`);
      if (Number(who.tables) < 40) problems.push("the runtime database has too few tables: it is not the application database");
      const ledger = (await rt.unsafe(`select hash, created_at from drizzle.__drizzle_migrations`).catch(() => null)) as unknown as LedgerRow[] | null;
      if (!ledger) problems.push("the runtime database has no migration ledger (drizzle.__drizzle_migrations): wrong database, or the role cannot read it");
      else for (const p of ledgerProblems(expectedMigrations(), ledger)) problems.push(p);
      // On the RUNTIME connection: every privilege the app needs, one by one (a comma list passes when ANY one is held), and no row level security applied to the role.
      for (const b of (await rt.unsafe(runtimePrivilegeSql())) as unknown as Row[]) problems.push(`runtime role ${who.role} ${b.missing ? `lacks ${b.priv} on ${b.t}` : `is subject to row level security on ${b.t} (no policy lets it through)`}`);
      // The operations the app really does, each rolled back.
      const probes: [string, (tx: postgres.TransactionSql) => Promise<void>][] = [
        ["auth_throttle insert/update/delete", async (tx) => { await tx.unsafe(`insert into auth_throttle (key, failures, window_start) values ('release-check', 1, now())`); await tx.unsafe(`update auth_throttle set failures = 2 where key = 'release-check'`); await tx.unsafe(`delete from auth_throttle where key = 'release-check'`); }],
        ["session insert", async (tx) => { await tx.unsafe(`insert into user_sessions (user_id, ip, user_agent) select id, 'release-check', 'release-check' from users limit 1`); }],
        ["ai_user_state upsert", async (tx) => { await tx.unsafe(`insert into ai_user_state (user_id, auth_rev) select id, 'release-check' from users limit 1 on conflict (user_id) do update set auth_rev = excluded.auth_rev`); }],
        ["ai_jobs read", async (tx) => { await tx.unsafe(`select 1 from ai_jobs limit 1`); }],
      ];
      for (const [name, fn] of probes) {
        try {
          await rt.begin(async (tx) => {
            await fn(tx);
            throw new Error("rollback");
          });
        } catch (e) {
          if ((e as Error).message !== "rollback") problems.push(`runtime role cannot do "${name}": ${(e as Error).message}`);
        }
      }
    } finally {
      await rt.end();
    }
  }

  if (migUrl) {
    const client = open(migUrl);
    try {
      const rep = await client.begin("read only", async (tx) => checkDataApi(async (q) => (await tx.unsafe(q)) as unknown as Row[]));
      console.log(formatReport(rep));
      if (rep.violations.length) problems.push("the Supabase Data API is not locked down (run npm run db:migrate, or fix the owner-side items listed above)");
    } finally {
      await client.end();
    }
  }

  const ai = aiProblems(process.env, process.env.RELEASE_REQUIRE_AI === "1");
  problems.push(...ai.problems);
  warnings.push(...ai.warnings);
  for (const w of warnings) console.warn(`WARN ${w}`);
  for (const p of problems) console.error(`FAIL ${p}`);
  console.log(problems.length ? `release check FAILED (${problems.length})` : "release check passed");
  if (problems.length) process.exitCode = 1;
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
