/**
 * Creates the first super admin in a real database (or resets that owner's password).
 *   ADMIN_NAME="Owner Name" ADMIN_PHONE=98XXXXXXXX ADMIN_PASSWORD='...' npm run admin:create
 * Optional: ADMIN_EMAIL. Uses MIGRATE_DATABASE_URL / POSTGRES_URL_NON_POOLING / DATABASE_URL. Demo data is never loaded.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { migrateDbUrl } from "../src/db/url";
import { createOrResetSuperAdmin } from "../src/server/admin-bootstrap";

async function main() {
  const url = migrateDbUrl();
  if (!url) throw new Error("Set MIGRATE_DATABASE_URL, POSTGRES_URL_NON_POOLING or DATABASE_URL");
  const { ADMIN_NAME = "", ADMIN_PHONE = "", ADMIN_PASSWORD = "", ADMIN_EMAIL = "" } = process.env;
  if (!ADMIN_PHONE || !ADMIN_PASSWORD) throw new Error("Set ADMIN_PHONE and ADMIN_PASSWORD (and ADMIN_NAME for a new owner)");
  const client = postgres(url, { max: 1, max_pipeline: 1, prepare: false, onnotice: () => {} });
  try {
    const db = drizzle(client, { schema }) as unknown as DB;
    const r = await createOrResetSuperAdmin(db, { name: ADMIN_NAME, phone: ADMIN_PHONE, email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
    console.log(r.created ? "Super admin created. Sign in with the mobile number and the password you set." : "That super admin already existed: the password was reset.");
  } finally {
    await client.end();
  }
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
