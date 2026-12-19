/**
 * Release gate for a production deploy (R9 M11 + H6). Exits 1 when the environment is not safe to serve real families:
 *   npx tsx --env-file=.env.production.local scripts/check-release.ts        (same as: npm run release:check)
 * Checks the production variables (AUTH_SECRET strong, CRON_SECRET present so every cron route can authenticate) and then runs the
 * read-only Data API check against the database.
 */
import postgres from "postgres";
import { checkDataApi, formatReport } from "../src/db/data-api-lockdown";
import { migrateDbUrl } from "../src/db/url";

const problems: string[] = [];
if ((process.env.AUTH_SECRET ?? "").length < 32) problems.push("AUTH_SECRET is missing or shorter than 32 characters");
if (!process.env.CRON_SECRET) problems.push("CRON_SECRET is missing: every /api/cron route refuses calls without it, so daily maintenance, retention and class generation would stop");
else if (process.env.CRON_SECRET.length < 16) problems.push("CRON_SECRET is shorter than 16 characters");

async function main() {
  const url = migrateDbUrl();
  if (!url) problems.push("no database URL is set (DATABASE_URL, POSTGRES_URL or MIGRATE_DATABASE_URL)");
  else {
    const client = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
    try {
      const rep = await client.begin("read only", async (tx) => checkDataApi(async (q) => (await tx.unsafe(q)) as unknown as Record<string, unknown>[]));
      console.log(formatReport(rep));
      if (rep.violations.length) problems.push("the Supabase Data API is not locked down (run npm run db:migrate)");
    } finally {
      await client.end();
    }
  }
  for (const p of problems) console.error(`FAIL ${p}`);
  console.log(problems.length ? `release check FAILED (${problems.length})` : "release check passed");
  if (problems.length) process.exitCode = 1;
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
