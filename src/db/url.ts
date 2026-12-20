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

export function appDbUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.DATABASE_URL || env.POSTGRES_URL;
  return raw ? cleanDbUrl(raw) : undefined;
}

export function migrateDbUrl(): string | undefined {
  const raw = process.env.MIGRATE_DATABASE_URL || process.env.POSTGRES_URL_NON_POOLING || process.env.DATABASE_URL || process.env.POSTGRES_URL;
  return raw ? cleanDbUrl(raw) : undefined;
}

/**
 * The connection scripts/migrate.ts needs: a DIRECT or SESSION-pooled one (the runner relies on session SET, advisory locks and one backend per run).
 * No fallback to the app's URL, which is normally a transaction pooler. Returns the URL or the reason it was refused.
 */
export function strictMigrateUrl(env: NodeJS.ProcessEnv = process.env): { url: string } | { error: string } {
  const raw = env.MIGRATE_DATABASE_URL || env.POSTGRES_URL_NON_POOLING;
  if (!raw) return { error: "Set MIGRATE_DATABASE_URL or POSTGRES_URL_NON_POOLING to a direct (port 5432) or session-pooler connection. The app's DATABASE_URL is not used: it is normally a transaction pooler." };
  const why = transactionPoolerReason(raw);
  if (why) return { error: `The migration URL is a transaction pooler (${why}). Use the direct connection or the session pooler (port 5432).` };
  return { url: cleanDbUrl(raw) };
}

/** Why a URL looks like a transaction-mode pooler (Supabase port 6543, pgbouncer=true), or null. */
export function transactionPoolerReason(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.port === "6543") return "port 6543";
    if (u.searchParams.get("pgbouncer") === "true") return "pgbouncer=true";
    if (/pooler\.supabase\.com$/i.test(u.hostname) && u.port !== "5432") return `pooler host on port ${u.port || "default"}`;
    return null;
  } catch {
    return "unreadable URL";
  }
}
