import { drizzle as drizzlePg, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import { appDbUrl } from "./url";

export type DB = PostgresJsDatabase<typeof schema>;

/**
 * Demo mode: no DATABASE_URL configured. The app then runs on an in-memory PGlite
 * Postgres that migrates and seeds itself with clearly-labelled DEMO data on cold start.
 * Data is per server instance and resets on redeploy/cold start.
 */
type Pg = ReturnType<typeof postgres>;
const g = globalThis as unknown as {
  __gcDb?: Promise<DB>;
  __gcMode?: "postgres" | "demo" | "demo-fallback";
  __gcPg?: { client: Pg; lastUsed: number };
  __gcEverConnected?: boolean;
  __gcReal?: DB;
};

/** After this much idleness the pool is replaced rather than trusted (see getDb). */
const IDLE_RECYCLE_MS = 5_000;

export const isDemoMode = () => (g.__gcMode ? g.__gcMode !== "postgres" : !appDbUrl());
export const dbMode = () => g.__gcMode ?? (appDbUrl() ? "postgres" : "demo");

async function createPglite(): Promise<DB> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { pg_trgm } = await import("@electric-sql/pglite/contrib/pg_trgm");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrations } = await import("./migrations.generated");
  const client = new PGlite({ extensions: { pg_trgm } });
  for (const m of migrations) {
    for (const stmt of m.statements) await client.exec(stmt);
  }
  const db = drizzle(client, { schema }) as unknown as DB;
  if (process.env.DEMO_DATASET === "exam") {
    const { seedExam } = await import("./seed-exam");
    await seedExam(db);
    return db;
  }
  const { seed } = await import("./seed");
  await seed(db);
  return db;
}

function openPostgres(url: string) {
  // max_pipeline 1: Supabase's transaction pooler (Supavisor, :6543) hangs when two queries are
  // pipelined on one connection (measured 2 Dec 2026: Promise.all on a 1-connection pool never returns).
  const client = postgres(url, { max: Number(process.env.DB_POOL_MAX ?? 5), prepare: false, idle_timeout: 60, max_lifetime: 600, connect_timeout: 5, max_pipeline: 1 });
  g.__gcPg = { client, lastUsed: Date.now() };
  g.__gcReal = drizzlePg(client, { schema });
  return client;
}

async function pglite(): Promise<DB> {
  g.__gcReal = await createPglite();
  return g.__gcReal;
}

async function create(): Promise<DB> {
  const url = appDbUrl();
  if (url) {
    const client = openPostgres(url);
    try {
      // A cold connection to the pooler occasionally stalls; two quick retries beat one long wait.
      for (let attempt = 1; ; attempt++) {
        try {
          await client`select 1`;
          break;
        } catch (e) {
          if (attempt >= 3) throw e;
        }
      }
      g.__gcMode = "postgres";
      g.__gcEverConnected = true;
      return g.__gcReal!;
    } catch (e) {
      g.__gcPg = undefined;
      g.__gcReal = undefined;
      // After a successful connection, never silently switch a live instance to demo data.
      if (g.__gcEverConnected) {
        await client.end({ timeout: 1 }).catch(() => {});
        throw e;
      }
      // A real deployment must never quietly swap the live database for throw-away demo data (people would enter fees into it and lose them).
      // The request fails, nothing is cached, and the next request tries again. Demo fallback is for local and preview use only.
      if (process.env.NODE_ENV === "production" && process.env.DEMO_FALLBACK !== "1") {
        console.error("DATABASE_URL unreachable:", (e as Error).name);
        await client.end({ timeout: 1 }).catch(() => {});
        throw e;
      }
      // Keep the app usable (clearly labelled) outside production if the database is unreachable or was deleted.
      console.error("DATABASE_URL unreachable, falling back to demo mode:", (e as Error).name);
      await client.end({ timeout: 1 }).catch(() => {});
      g.__gcMode = "demo-fallback";
      return pglite();
    }
  }
  // Production builds on Vercel do not ship the demo database (it is ~25 MB in every function), so say what is wrong.
  if (process.env.VERCEL_ENV === "production" && process.env.DEMO_FALLBACK !== "1") throw new Error("DATABASE_URL is not set for this production deployment.");
  g.__gcMode = "demo";
  return pglite();
}

function connect(): Promise<DB> {
  if (!g.__gcDb) {
    g.__gcDb = create().catch((e) => {
      g.__gcDb = undefined;
      throw e;
    });
  }
  return g.__gcDb;
}

/**
 * What callers hold. It always forwards to the CURRENT database object, so a handle taken before a pool
 * recycle keeps working afterwards (Vercel Fluid compute runs several requests on one instance, and a slow
 * request may still be using its handle when another request triggers the recycle).
 */
const facade = new Proxy({} as DB, {
  get(_t, prop) {
    const cur = g.__gcReal;
    if (!cur) throw new Error("Database not connected");
    const v = Reflect.get(cur, prop, cur);
    return typeof v === "function" ? v.bind(cur) : v;
  },
});

/**
 * Serverless instances are frozen between requests and pooled sockets can die while frozen;
 * a query on such a socket hangs until a TCP timeout (we measured ~10 s navigations, and a
 * single ping is not enough because parallel queries fan out to other dead sockets). So
 * after IDLE_RECYCLE_MS without use we replace the whole pool. A fresh connection costs
 * ~25 ms when the function runs in the same region as the database.
 * The old pool is ended gracefully: queries and transactions already running on it finish (up to 30 s)
 * and everything started afterwards goes to the new pool, so a recycle is never cut under a running request.
 */
export async function getDb(): Promise<DB> {
  const pg = g.__gcPg;
  const url = appDbUrl();
  if (pg && url && g.__gcMode === "postgres" && Date.now() - pg.lastUsed > IDLE_RECYCLE_MS) {
    pg.client.end({ timeout: 30 }).catch(() => {});
    openPostgres(url);
    g.__gcDb = Promise.resolve(g.__gcReal!);
  }
  await connect();
  if (g.__gcPg) g.__gcPg.lastUsed = Date.now();
  return facade;
}

/** For tests: a fresh isolated in-memory database. */
/** `true`: the demo world as one centre (what the app serves). `"multi"`: three branches, the fixture for scope-isolation tests. */
export async function createTestDb(withSeed: boolean | "multi" = true): Promise<DB> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { pg_trgm } = await import("@electric-sql/pglite/contrib/pg_trgm");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrations } = await import("./migrations.generated");
  const client = new PGlite({ extensions: { pg_trgm } });
  for (const m of migrations) for (const stmt of m.statements) await client.exec(stmt);
  const db = drizzle(client, { schema }) as unknown as DB;
  if (withSeed) {
    const { seed } = await import("./seed");
    await seed(db, { multiBranch: withSeed === "multi" });
  }
  return db;
}

export { schema };
