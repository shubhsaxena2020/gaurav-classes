/**
 * Loads the fictional demo data and demo logins (password Demo@1234) into a real database. Only when you ask for it:
 *   npm run db:seed-demo
 * Safe to run twice (second run does nothing). Refuses a database that has any real user. Uses MIGRATE_DATABASE_URL /
 * POSTGRES_URL_NON_POOLING / DATABASE_URL, like db:migrate.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { migrateDbUrl } from "../src/db/url";
import { loadDemoData } from "../src/server/seed-demo";

async function main() {
  const url = migrateDbUrl();
  if (!url) throw new Error("Set MIGRATE_DATABASE_URL, POSTGRES_URL_NON_POOLING or DATABASE_URL");
  const client = postgres(url, { max: 1, max_pipeline: 1, prepare: false, onnotice: () => {} });
  try {
    const r = await loadDemoData(drizzle(client, { schema }) as unknown as DB);
    console.log(r === "seeded" ? "Demo data loaded. Sign in with 9000000001 / Demo@1234 (see README for the other demo logins)." : "Demo data is already loaded; nothing changed.");
  } finally {
    await client.end();
  }
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
