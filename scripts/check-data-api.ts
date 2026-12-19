/**
 * Read-only release gate (R9 H6): exits 1 when the Supabase Data API roles (anon, authenticated) can still reach anything, or row level
 * security is off on a table. Changes nothing, so an operator can run it against production at any time, and after every restore:
 *   npx tsx --env-file=.env.production.local scripts/check-data-api.ts        (same as: npm run db:check-api)
 * Uses CHECK_DATABASE_URL, else MIGRATE_DATABASE_URL / POSTGRES_URL_NON_POOLING / DATABASE_URL.
 */
import postgres from "postgres";
import { checkDataApi, formatReport } from "../src/db/data-api-lockdown";
import { cleanDbUrl, migrateDbUrl } from "../src/db/url";

async function main() {
  const url = process.env.CHECK_DATABASE_URL ? cleanDbUrl(process.env.CHECK_DATABASE_URL) : migrateDbUrl();
  if (!url) throw new Error("Set CHECK_DATABASE_URL, MIGRATE_DATABASE_URL, POSTGRES_URL_NON_POOLING or DATABASE_URL");
  const client = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    // A read-only transaction makes "changes nothing" a database guarantee, not just a promise of this script.
    const rep = await client.begin("read only", async (tx) => checkDataApi(async (q) => (await tx.unsafe(q)) as unknown as Record<string, unknown>[]));
    console.log(formatReport(rep));
    if (rep.violations.length) process.exitCode = 1;
  } finally {
    await client.end();
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
