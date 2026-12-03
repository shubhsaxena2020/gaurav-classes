/**
 * READ-ONLY check that the phase I summary tables equal their source rows: collections_daily against payments and refunds (row by row, and in total),
 * test_stats against submitted attempts. Prints the totals on both sides and up to 20 differing rows; exits 1 if anything differs.
 *
 *   MIGRATE_DATABASE_URL=<URL> npx tsx scripts/reconcile-summaries.ts
 *   (or POSTGRES_URL_NON_POOLING / DATABASE_URL). Run scripts/backfill-summaries.ts to repair a difference.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { migrateDbUrl } from "../src/db/url";
import { reconcileSummaries } from "../src/server/summaries";

async function main() {
  const url = migrateDbUrl();
  if (!url) throw new Error("Set MIGRATE_DATABASE_URL, POSTGRES_URL_NON_POOLING or DATABASE_URL");
  const client = postgres(url, { max: 1, max_pipeline: 1, prepare: false, onnotice: () => {} });
  const r = await reconcileSummaries(drizzle(client, { schema }) as unknown as DB);
  console.log(JSON.stringify(r, null, 2));
  console.log(r.ok ? "RECONCILED: the summary tables equal the source rows." : "MISMATCH: run scripts/backfill-summaries.ts.");
  await client.end();
  if (!r.ok) process.exit(1);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
