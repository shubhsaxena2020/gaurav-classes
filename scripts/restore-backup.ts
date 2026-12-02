/**
 * Restores a backup zip (made by Backup in the app) into an EMPTY, migrated database.
 *   npm run db:migrate && npm run db:restore -- path/to/gaurav-classes-backup-2026-12-02.zip
 * Refuses a database that already has users or branches. Password hashes are not in backups: afterwards run
 *   ADMIN_PHONE=... ADMIN_PASSWORD=... npm run admin:create   (sets the owner password), then reset the others in the app.
 */
import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { migrateDbUrl } from "../src/db/url";
import { BackupError, restoreBackup } from "../src/server/backup";

async function main() {
  const file = process.argv.slice(2).find((a) => !a.startsWith("--"));
  if (!file) throw new Error("Usage: npm run db:restore -- <backup.zip>");
  const url = migrateDbUrl();
  if (!url) throw new Error("Set MIGRATE_DATABASE_URL, POSTGRES_URL_NON_POOLING or DATABASE_URL");
  const client = postgres(url, { max: 1, max_pipeline: 1, prepare: false, onnotice: () => {} });
  try {
    const db = drizzle(client, { schema }) as unknown as DB;
    const counts = await restoreBackup(db, readFileSync(file));
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    console.log(`Restored ${total} rows into ${Object.keys(counts).length} tables.`);
    console.log("Nobody can sign in yet: run `npm run admin:create` to set the owner password.");
  } catch (e) {
    if (e instanceof BackupError) throw new Error(e.message);
    throw e;
  } finally {
    await client.end();
  }
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
