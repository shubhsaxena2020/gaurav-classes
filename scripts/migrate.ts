/** Applies drizzle/ migrations to the configured Postgres (direct/non-pooling URL preferred). */
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { migrateDbUrl } from "../src/db/url";

async function main() {
  const url = migrateDbUrl();
  if (!url) throw new Error("Set MIGRATE_DATABASE_URL, POSTGRES_URL_NON_POOLING or DATABASE_URL");
  const client = postgres(url, { max: 1, max_pipeline: 1, prepare: false, onnotice: () => {} });
  await migrate(drizzle(client), { migrationsFolder: "drizzle" });
  console.log("migrations applied");
  // Supabase exposes the public schema through its REST Data API with the public anon key.
  // Lock that path down: RLS on with no policies (deny-all for API roles) + revoke privileges.
  // The app connects as the table owner, which is not subject to these restrictions.
  const [{ supabase }] = await client`select exists(select 1 from pg_roles where rolname = 'anon') as supabase`;
  if (supabase) {
    const tables = await client`select tablename from pg_tables where schemaname = 'public'`;
    for (const { tablename } of tables) await client.unsafe(`alter table public."${tablename}" enable row level security`);
    await client.unsafe("revoke all on all tables in schema public from anon, authenticated");
    await client.unsafe("revoke all on all sequences in schema public from anon, authenticated");
    await client.unsafe("alter default privileges in schema public revoke all on tables from anon, authenticated");
    console.log(`supabase data-API lockdown: RLS deny-all on ${tables.length} tables, anon/authenticated revoked`);
  }
  await client.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
