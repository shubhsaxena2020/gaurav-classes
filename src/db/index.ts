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
};

/** After this much idleness the pool is replaced rather than trusted (see getDb). */
const IDLE_RECYCLE_MS = 5_000;

export const isDemoMode = () => (g.__gcMode ? g.__gcMode !== "postgres" : !appDbUrl());
export const dbMode = () => g.__gcMode ?? (appDbUrl() ? "postgres" : "demo");

async function createPglite(): Promise<DB> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrations } = await import("./migrations.generated");
  const client = new PGlite();
  for (const m of migrations) {
    for (const stmt of m.statements) await client.exec(stmt);
  }
  const db = drizzle(client, { schema }) as unknown as DB;
  const { seed } = await import("./seed");
  await seed(db);
  return db;
}

async function create(): Promise<DB> {
  const url = appDbUrl();
  if (url) {
    // max_pipeline 1: Supabase's transaction pooler (Supavisor, :6543) hangs when two queries are
    // pipelined on one connection (measured 2 Dec 2026: Promise.all on a 1-connection pool never returns).
    const client = postgres(url, { max: Number(process.env.DB_POOL_MAX ?? 5), prepare: false, idle_timeout: 60, max_lifetime: 600, connect_timeout: 8, max_pipeline: 1 });
    try {
      await client`select 1`;
      g.__gcMode = "postgres";
      g.__gcEverConnected = true;
      g.__gcPg = { client, lastUsed: Date.now() };
      return drizzlePg(client, { schema });
    } catch (e) {
      // After a successful connection, never silently switch a live instance to demo data.
      if (g.__gcEverConnected) {
        await client.end({ timeout: 1 }).catch(() => {});
        throw e;
      }
      // Keep the app usable (clearly labelled) if the database is unreachable or was deleted.
      console.error("DATABASE_URL unreachable, falling back to demo mode:", (e as Error).name);
      await client.end({ timeout: 1 }).catch(() => {});
      g.__gcMode = "demo-fallback";
      return createPglite();
    }
  }
  g.__gcMode = "demo";
  return createPglite();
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
 * Serverless instances are frozen between requests and pooled sockets can die while frozen;
 * a query on such a socket hangs until a TCP timeout (we measured ~10 s navigations, and a
 * single ping is not enough because parallel queries fan out to other dead sockets). So
 * after IDLE_RECYCLE_MS without use we replace the whole pool. A fresh connection costs
 * ~25 ms when the function runs in the same region as the database.
 */
export async function getDb(): Promise<DB> {
  const pg = g.__gcPg;
  if (pg && Date.now() - pg.lastUsed > IDLE_RECYCLE_MS) {
    pg.client.end({ timeout: 0 }).catch(() => {});
    g.__gcPg = undefined;
    g.__gcDb = undefined;
  }
  const db = await connect();
  if (g.__gcPg) g.__gcPg.lastUsed = Date.now();
  return db;
}

/** For tests: a fresh isolated in-memory database. */
export async function createTestDb(withSeed = true): Promise<DB> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrations } = await import("./migrations.generated");
  const client = new PGlite();
  for (const m of migrations) for (const stmt of m.statements) await client.exec(stmt);
  const db = drizzle(client, { schema }) as unknown as DB;
  if (withSeed) {
    const { seed } = await import("./seed");
    await seed(db);
  }
  return db;
}

export { schema };
