/** Applies drizzle/ migrations to the configured Postgres (direct/non-pooling URL preferred), then re-applies and verifies the Data API lockdown. */
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { checkDataApi, formatReport, LOCKDOWN_SQL } from "../src/db/data-api-lockdown";
import { migrateDbUrl } from "../src/db/url";

async function main() {
  const url = migrateDbUrl();
  if (!url) throw new Error("Set MIGRATE_DATABASE_URL, POSTGRES_URL_NON_POOLING or DATABASE_URL");
  const client = postgres(url, { max: 1, max_pipeline: 1, prepare: false, onnotice: () => {} });
  await migrate(drizzle(client), { migrationsFolder: "drizzle" });
  console.log("migrations applied");
  // Supabase exposes the public schema through its REST Data API with the public anon key. Migration 0022 locks that path down and this
  // re-applies the same idempotent SQL after every run, so a table added by a later migration is covered too. The app connects as the table
  // owner, which is not subject to these restrictions. The run then FAILS (exit 1) if anything is still open: the release must not go live.
  await client.unsafe(LOCKDOWN_SQL);
  const rep = await checkDataApi(async (q) => (await client.unsafe(q)) as unknown as Record<string, unknown>[]);
  console.log(formatReport(rep));
  await client.end();
  if (rep.violations.length) {
    console.error("Data API lockdown check FAILED: do not deploy until it passes.");
    process.exit(1);
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
