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
import { aiProblems, expectedMigrations, ledgerProblems, type LedgerRow } from "../src/db/release-check";
import { appDbUrl, migrateDbUrl } from "../src/db/url";

const problems: string[] = [];
const warnings: string[] = [];
if ((process.env.AUTH_SECRET ?? "").length < 32) problems.push("AUTH_SECRET is missing or shorter than 32 characters");
if (!process.env.CRON_SECRET) problems.push("CRON_SECRET is missing: every /api/cron route refuses calls without it, so daily maintenance, retention and class generation would stop");
else if (process.env.CRON_SECRET.length < 16) problems.push("CRON_SECRET is shorter than 16 characters");

type Row = Record<string, unknown>;
const open = (url: string) => postgres(url, { max: 1, prepare: false, onnotice: () => {} });

async function main() {
  const runtimeUrl = appDbUrl();
  const migUrl = migrateDbUrl();
  if (!runtimeUrl) problems.push("no runtime database URL (DATABASE_URL or POSTGRES_URL): the app would have no database in production");
  if (!migUrl) problems.push("no migration database URL (MIGRATE_DATABASE_URL, POSTGRES_URL_NON_POOLING, DATABASE_URL or POSTGRES_URL)");

  if (runtimeUrl) {
    const rt = open(runtimeUrl);
    try {
      const [who] = (await rt.unsafe(`select current_database()::text db, current_user::text role, (select count(*)::int from pg_tables where schemaname = 'public') tables`)) as unknown as Row[];
      console.log(`runtime connection: database ${who.db}, role ${who.role}, ${who.tables} public tables`);
      if (Number(who.tables) < 40) problems.push("the runtime database has too few tables: it is not the application database");
      const ledger = (await rt.unsafe(`select hash, created_at from drizzle.__drizzle_migrations`).catch(() => null)) as unknown as LedgerRow[] | null;
      if (!ledger) problems.push("the runtime database has no migration ledger (drizzle.__drizzle_migrations): wrong database, or the role cannot read it");
      else for (const p of ledgerProblems(expectedMigrations(), ledger)) problems.push(p);
      // The role the app signs in with must really reach every application table: privileges, and row level security that is not applied to it.
      const blocked = (await rt.unsafe(`select c.relname::text t, has_table_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,DELETE') priv, row_security_active(c.oid) rls
          from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and (not has_table_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,DELETE') or row_security_active(c.oid)) order by 1`)) as unknown as Row[];
      for (const b of blocked) problems.push(`runtime role ${who.role} cannot use ${b.t} freely (${b.priv ? "row level security applies to it, and no policy lets it through" : "missing privileges"})`);
      for (const t of ["auth_throttle", "ai_user_state", "ai_jobs"]) {
        try {
          await rt.begin(async (tx) => {
            await tx.unsafe(`select 1 from ${t} limit 1`);
            if (t === "auth_throttle") await tx.unsafe(`insert into auth_throttle (key, failures, window_start) values ('release-check', 0, now())`);
            throw new Error("rollback");
          });
        } catch (e) {
          if ((e as Error).message !== "rollback") problems.push(`runtime role cannot use ${t}: ${(e as Error).message}`);
        }
      }
      if (migUrl) {
        const mg = open(migUrl);
        try {
          const [m] = (await mg.unsafe(`select current_database()::text db, (select max(created_at) from drizzle.__drizzle_migrations)::text head`)) as unknown as Row[];
          const [r] = (await rt.unsafe(`select (select max(created_at) from drizzle.__drizzle_migrations)::text head`)) as unknown as Row[];
          if (m.db !== who.db || m.head !== r.head) problems.push(`the runtime and migration URLs point at different databases (${who.db} vs ${m.db}) or ledgers`);
        } finally {
          await mg.end();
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
