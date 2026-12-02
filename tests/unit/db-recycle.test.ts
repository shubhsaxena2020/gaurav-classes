/**
 * The idle-pool recycle in src/db/index.ts must never hurt a request that is still using the database
 * (Vercel Fluid compute runs several requests on one instance). Needs a real Postgres: set TEST_PG_URL.
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

const url = process.env.TEST_PG_URL;
const g = globalThis as unknown as { __gcPg?: { client: { end: (o?: object) => Promise<void> }; lastUsed: number } };

describe.skipIf(!url)("db idle recycle (real Postgres)", () => {
  afterAll(async () => {
    await g.__gcPg?.client.end({ timeout: 1 });
  });

  it("does not kill an in-flight query, and a handle obtained earlier keeps working after the recycle", async () => {
    process.env.DATABASE_URL = url;
    const { getDb } = await import("@/db");
    const held = await getDb();
    const slow = held.execute(sql`select pg_sleep(1.5), 7 as n`);
    await new Promise((r) => setTimeout(r, 200));
    // Pretend the instance sat idle for a long time: the next getDb() recycles the pool.
    g.__gcPg!.lastUsed = 0;
    const fresh = await getDb();
    const res = (await slow) as unknown as { n: number }[];
    expect(Number(res[0].n)).toBe(7);
    // The handle a slow request took before the recycle must still work for its later queries.
    const again = (await held.execute(sql`select 8 as n`)) as unknown as { n: number }[];
    expect(Number(again[0].n)).toBe(8);
    const viaFresh = (await fresh.execute(sql`select 9 as n`)) as unknown as { n: number }[];
    expect(Number(viaFresh[0].n)).toBe(9);
  }, 20_000);
});

describe("db: production with a configured but unreachable database", () => {
  it("fails the request instead of silently switching the instance to throw-away demo data", async () => {
    const { vi } = await import("vitest");
    vi.resetModules();
    const g2 = globalThis as unknown as Record<string, unknown>;
    for (const k of ["__gcDb", "__gcMode", "__gcPg", "__gcEverConnected", "__gcReal"]) delete g2[k];
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_URL", "postgres://nobody:none@127.0.0.1:1/none");
    const { getDb, dbMode } = await import("@/db");
    await expect(getDb()).rejects.toBeDefined();
    expect(dbMode()).not.toBe("demo-fallback");
    vi.unstubAllEnvs();
  }, 60_000);
});

describe("db: a Vercel production deployment without a database", () => {
  it("says so instead of serving throw-away demo data", async () => {
    const { vi } = await import("vitest");
    vi.resetModules();
    const g2 = globalThis as unknown as Record<string, unknown>;
    for (const k of ["__gcDb", "__gcMode", "__gcPg", "__gcEverConnected", "__gcReal"]) delete g2[k];
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("POSTGRES_URL", "");
    const { getDb } = await import("@/db");
    await expect(getDb()).rejects.toThrow(/DATABASE_URL is not set/);
    vi.unstubAllEnvs();
  }, 60_000);
});
