/** r24 D: the demo fixture marker is verified on the connection that does the work, at every launch and admission, with no process-wide cache. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/db/schema";
import type { DB } from "@/db";
import { migrations } from "@/db/migrations.generated";
import { seed, DEMO_IDS } from "@/db/seed";

const url = process.env.TEST_PG_URL;
const h: { db?: DB } = {};
vi.mock("@/lib/auth", () => ({ requirePerm: async () => ({ id: DEMO_IDS.owner }), getUser: async () => null }));
vi.mock("@/app/api/harness/runs/_lib", async (orig) => ({ ...(await orig<typeof import("@/app/api/harness/runs/_lib")>()), guard: async () => ({ userId: DEMO_IDS.owner }) }));
vi.mock("@/db", () => ({ getDb: async () => h.db }));

describe.skipIf(!url)("demo fixture marker on the live connection", () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>;
  let dbName = "";
  const saved: Record<string, string | undefined> = {};
  beforeAll(async () => {
    process.env.HARNESS_DEMO_DELAY_MS = "0";
    for (const k of ["HARNESS_ENABLED", "HARNESS_DEMO_EXECUTOR", "HARNESS_DEMO_LOCAL", "DATABASE_URL"]) saved[k] = process.env[k];
    Object.assign(process.env, { HARNESS_ENABLED: "1", HARNESS_DEMO_EXECUTOR: "1", HARNESS_DEMO_LOCAL: "1", DATABASE_URL: "postgres://u:p@127.0.0.1:5432/gc_demo_fake" });
    admin = postgres(url!, { max: 1, onnotice: () => {} });
    dbName = `gc_demo_fx_${Date.now()}`;
    await admin.unsafe(`create database ${dbName}`);
    const u = new URL(url!);
    u.pathname = `/${dbName}`;
    client = postgres(u.toString(), { max: 4, prepare: false, onnotice: () => {} });
    for (const m of migrations) for (const stmt of m.statements) await client.unsafe(stmt);
    await client.unsafe(readFileSync("drizzle/0026_h02_runs.sql", "utf8"));
    h.db = drizzle(client, { schema }) as unknown as DB;
    await seed(h.db, { multiBranch: true });
  }, 120_000);
  afterAll(async () => {
    for (const k of Object.keys(saved)) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
    await client?.end({ timeout: 5 });
    if (dbName) await admin.unsafe(`drop database if exists ${dbName} with (force)`);
    await admin?.end({ timeout: 5 });
  });

  const post = async () => {
    const { POST } = await import("@/app/api/harness/runs/route");
    return POST(new Request("http://localhost/api/harness/runs", { method: "POST", body: JSON.stringify({ skillId: "needs_attention", values: {} }), headers: { "content-type": "application/json" } }) as never);
  };
  const act = async () => (await import("@/actions/harness")).launchSkillAction("needs_attention", {});

  it("marked then unmarked in the same process: both entry points launch while marked, then refuse; marking again restores it", async () => {
    await client`delete from harness_runs`;
    await client.unsafe(`comment on database ${dbName} is 'gc-harness-demo-fixture'`);
    expect(await act()).toMatchObject({ ok: true });
    expect((await post()).status).toBe(201);
    await client.unsafe(`comment on database ${dbName} is null`);
    expect(await act()).toMatchObject({ ok: false, error: expect.stringContaining("not available") });
    expect((await post()).status).toBe(503);
    await client.unsafe(`comment on database ${dbName} is 'gc-harness-demo-fixture'`);
    expect(await act()).toMatchObject({ ok: true });
  });

  it("admission itself re-verifies on the start transaction: an unmarked database denies startRun even with the demo deps in hand", async () => {
    const { runtimeDeps } = await import("@/server/harness/runtime/wiring");
    const { startRun } = await import("@/server/harness/runtime");
    await client.unsafe(`comment on database ${dbName} is 'gc-harness-demo-fixture'`);
    const { db, deps } = await runtimeDeps(); // built while marked
    await client.unsafe(`comment on database ${dbName} is null`); // then the database stops being the fixture
    expect(await startRun(db, deps, DEMO_IDS.owner, { actor: { purpose: "skill:needs_attention", inputRefs: [] }, plan: [{ id: "a", name: "demo.needs_attention.scan", title: "A" }] })).toMatchObject({ ok: false, reason: "denied" });
  });
});
