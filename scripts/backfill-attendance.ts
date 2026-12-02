/**
 * Re-runs the backfill part of migration 0008 (everything after the "-- BACKFILL" marker). It is idempotent: sheets keep their old ids and are
 * skipped when they already exist, exceptions likewise, and the monthly summary is rebuilt from the sheets.
 *
 * You only need this if somebody saved attendance with the OLD code after migration 0008 ran and before the new code went live: those sheets are
 * in the old tables only, and this copies them forward. `npm run db:migrate` already runs the same statements once.
 *
 *   MIGRATE_DATABASE_URL=... npx tsx scripts/backfill-attendance.ts
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { migrateDbUrl } from "../src/db/url";

async function main() {
  const url = migrateDbUrl();
  if (!url) throw new Error("Set MIGRATE_DATABASE_URL, POSTGRES_URL_NON_POOLING or DATABASE_URL");
  const text = readFileSync("drizzle/0008_phase_d_attendance.sql", "utf8");
  const statements = text
    .slice(text.indexOf("-- BACKFILL"))
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean);
  const client = postgres(url, { max: 1, max_pipeline: 1, prepare: false, onnotice: () => {} });
  await client.begin(async (tx) => {
    for (const s of statements) await tx.unsafe(s);
  });
  const [{ sheets, exceptions }] = await client`select (select count(*) from attendance_sheets)::int as sheets, (select count(*) from attendance_exceptions)::int as exceptions`;
  console.log(`backfill done: ${sheets} sheets, ${exceptions} exceptions`);
  await client.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
