/** Applies drizzle/ migrations to the configured Postgres (direct/non-pooling URL preferred), then re-applies and verifies the Data API lockdown. */
import postgres from "postgres";
import { checkDataApi, formatReport, LOCKDOWN_SQL } from "../src/db/data-api-lockdown";
import { runMigrations } from "../src/db/migrate-run";
import { strictMigrateUrl } from "../src/db/url";
import { runPreflight } from "../src/db/preflight";

async function main() {
  // Read-only identity preflight first: both actual connections must be the pinned production database, or nothing is written (R14 RI-02).
  const bad = await runPreflight();
  if (bad.length) {
    for (const p of bad) console.error(`FAIL ${p}`);
    throw new Error(`preflight failed (${bad.length}): refusing to migrate, nothing was written`);
  }
  console.log("preflight ok: both connections reach the pinned database");
  const picked = strictMigrateUrl();
  if ("error" in picked) throw new Error(picked.error);
  const url = picked.url;
  const client = postgres(url, { max: 1, max_pipeline: 1, prepare: false, onnotice: () => {} });
  let violations = 0;
  // The lockdown re-apply and its check run while the migration advisory lock is still held, so no second runner can interleave with them.
  await runMigrations(client, {
    log: (m) => console.log(m),
    whileLocked: async () => {
      console.log("migrations applied");
      // Supabase exposes the public schema through its REST Data API with the public anon key. Migration 0024 locks that path down and this
      // re-applies the same idempotent SQL after every run, so a table added by a later migration is covered too. The run FAILS (exit 1) if anything is still open.
      await client.unsafe(LOCKDOWN_SQL);
      const rep = await checkDataApi(async (q) => (await client.unsafe(q)) as unknown as Record<string, unknown>[]);
      console.log(formatReport(rep));
      violations = rep.violations.length;
    },
  });
  await client.end();
  if (violations) {
    console.error("Data API lockdown check FAILED: do not deploy until it passes.");
    process.exit(1);
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
