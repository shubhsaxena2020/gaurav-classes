/**
 * Builds the phase I summary tables (collections_daily, test_stats) from the ledger and the attempts. Run it once after migration 0014 and after the
 * phase I code is deployed; it is safe to run again at any time (it recomputes everything, and writers are only held off for the length of the rebuild).
 *
 *   MIGRATE_DATABASE_URL=<non-pooling URL> npx tsx scripts/backfill-summaries.ts
 *   (or POSTGRES_URL_NON_POOLING / DATABASE_URL, the same variables scripts/migrate.ts reads)
 *
 * It only writes collections_daily and test_stats. It prints the reconcile result at the end and exits 1 if anything still differs.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { migrateDbUrl } from "../src/db/url";
import { rebuildCollectionsDaily, rebuildTestStats, reconcileSummaries } from "../src/server/summaries";

async function main() {
  const url = migrateDbUrl();
  if (!url) throw new Error("Set MIGRATE_DATABASE_URL, POSTGRES_URL_NON_POOLING or DATABASE_URL");
  const client = postgres(url, { max: 1, max_pipeline: 1, prepare: false, onnotice: () => {} });
  const db = drizzle(client, { schema }) as unknown as DB;
  let t = Date.now();
  const c = await rebuildCollectionsDaily(db);
  console.log(`collections_daily: ${c} rows (${Date.now() - t} ms)`);
  t = Date.now();
  const k = await rebuildTestStats(db);
  console.log(`test_stats: ${k} rows (${Date.now() - t} ms)`);
  const r = await reconcileSummaries(db);
  console.log(JSON.stringify({ ok: r.ok, collectionsDiffering: r.collections.differing, testsDiffering: r.tests.differing }));
  await client.end();
  if (!r.ok) process.exit(1);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
