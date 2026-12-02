/**
 * Database URL resolution.
 * - App (serverless): DATABASE_URL, else POSTGRES_URL (Supabase/Vercel pooled, transaction mode :6543).
 * - Migrations/seed: MIGRATE_DATABASE_URL, else POSTGRES_URL_NON_POOLING (direct :5432), else the app URL.
 * Provider-specific query parameters that Postgres would reject as startup parameters
 * (e.g. Supabase's `supa=base-pooler.x`, Prisma's `pgbouncer=true`) are stripped; sslmode is kept.
 */
const KEEP = new Set(["sslmode", "application_name", "options"]);

export function cleanDbUrl(raw: string): string {
  try {
    const u = new URL(raw);
    for (const k of [...u.searchParams.keys()]) if (!KEEP.has(k)) u.searchParams.delete(k);
    const host = u.hostname;
    const local = host === "localhost" || host === "127.0.0.1" || host === "::1";
    if (!local && !u.searchParams.has("sslmode")) u.searchParams.set("sslmode", "require");
    return u.toString();
  } catch {
    return raw;
  }
}

export function appDbUrl(): string | undefined {
  const raw = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  return raw ? cleanDbUrl(raw) : undefined;
}

export function migrateDbUrl(): string | undefined {
  const raw = process.env.MIGRATE_DATABASE_URL || process.env.POSTGRES_URL_NON_POOLING || process.env.DATABASE_URL || process.env.POSTGRES_URL;
  return raw ? cleanDbUrl(raw) : undefined;
}
