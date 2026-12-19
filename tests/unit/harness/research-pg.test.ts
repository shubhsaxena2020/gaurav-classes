/** WP-04 against a REAL Postgres 17: migration idempotence + RLS, the Postgres store, and the WP-02 daily cap on web calls. Runs only when TEST_PG_URL is set. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import type { DB } from "@/db";
import { BudgetExceededError } from "@/server/harness/runtime/errors";
import { LIMITS } from "@/server/harness/runtime/state";
import { research } from "@/server/harness/research/pipeline";
import { ledgerSpend } from "@/server/harness/research/spend";
import { pgStore } from "@/server/harness/research/store";
import { makeDeps } from "./research-kit";

const url = process.env.TEST_PG_URL;
const ACTOR = "00000000-0000-4000-8000-000000000001";

describe.skipIf(!url)("WP-04 on real Postgres", () => {
  let admin: ReturnType<typeof postgres>;
  let client: ReturnType<typeof postgres>;
  let dbName = "";
  let db: DB;
  const runRow = (id: string, webLeft: number) =>
    client`insert into harness_runs (id, actor_id, purpose, status, plan, max_hops, steps_left, model_left, pro_left, web_left, deadline_at) values (${id}, ${ACTOR}, 'chat', 'running', '[]'::jsonb, 12, 10, 10, 1, ${webLeft}, now() + interval '1 hour')`;

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} });
    dbName = `gc_h04_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    await admin.unsafe(`create database ${dbName}`);
    const u = new URL(url!);
    u.pathname = `/${dbName}`;
    client = postgres(u.toString(), { max: 4, prepare: false, onnotice: () => {} });
    for (const f of ["h02_runs.sql", "h04_sources.sql"]) {
      const sqlText = readFileSync(`drizzle/harness/${f}`, "utf8");
      await client.unsafe(sqlText);
      await client.unsafe(sqlText); // idempotent
    }
    db = drizzle(client) as unknown as DB;
  }, 60_000);
  afterAll(async () => {
    await client?.end({ timeout: 5 });
    if (dbName) await admin.unsafe(`drop database if exists ${dbName} with (force)`);
    await admin?.end({ timeout: 5 });
  });

  it("every new table has RLS enabled with a deny-all policy", async () => {
    const r = await client`select c.relname, c.relrowsecurity, (select count(*) from pg_policies p where p.tablename = c.relname and p.policyname = 'deny_all') as pol from pg_class c where c.relname in ('harness_sources','harness_citations','harness_web_cache')`;
    expect(r).toHaveLength(3);
    for (const t of r) {
      expect(t.relrowsecurity).toBe(true);
      expect(Number(t.pol)).toBe(1);
    }
  });

  it("end to end research persists sources and citations, and review needs a real actor id", async () => {
    const runId = "run_00000000-0000-4000-8000-0000000000c1";
    await runRow(runId, 10);
    const { deps } = makeDeps({ runId, store: pgStore(db), spend: ledgerSpend(db, { runId, stepIdx: 0, gen: 0 }) });
    const r = await research(deps, { topic: "CBSE class 10 quadratic equations syllabus", maxReads: 2 });
    expect(r.status).toBe("needs_review");
    const srcs = await deps.store.listSources(runId);
    const cites = await deps.store.listCitations(runId);
    expect(srcs.length).toBe(2);
    expect(cites.length).toBeGreaterThan(0);
    for (const c of cites) {
      expect(srcs.find((s) => s.id === c.sourceId)!.text.slice(c.start, c.end)).toBe(c.quote);
      expect(c.review).toBe("pending");
    }
    expect(await deps.store.review(cites[0].id, ACTOR, "accepted", new Date())).toBe(true);
    expect((await deps.store.listCitations(runId)).find((c) => c.id === cites[0].id)!.review).toBe("accepted");
    // the table itself refuses a 'reviewed' row with no reviewer
    await expect(client`update harness_citations set review = 'accepted', reviewed_by = null where id = ${cites[1]?.id ?? cites[0].id}`).rejects.toThrow();
    const usage = await client`select kind, state, units from harness_usage where run_id = ${runId}`;
    expect(usage.every((u) => u.kind === "web" && u.state === "settled")).toBe(true);
    expect(usage.length).toBe(3); // 1 search + 2 reads
  });

  it("the cache is shared across runs: a second run's identical search costs zero credits", async () => {
    const a = "run_00000000-0000-4000-8000-0000000000c2";
    const b = "run_00000000-0000-4000-8000-0000000000c3";
    await runRow(a, 5);
    await runRow(b, 5);
    const store = pgStore(db);
    const first = makeDeps({ runId: a, store, spend: ledgerSpend(db, { runId: a, stepIdx: 0, gen: 0 }) });
    await research(first.deps, { topic: "NCERT class 10 maths quadratic equations", maxReads: 1 });
    const second = makeDeps({ runId: b, store, spend: ledgerSpend(db, { runId: b, stepIdx: 0, gen: 0 }) });
    const r = await research(second.deps, { topic: "NCERT class 10 maths quadratic equations", maxReads: 1 });
    expect(r).toMatchObject({ status: "needs_review", webCalls: 0 });
    expect(second.calls).toHaveLength(0);
    expect((await client`select count(*)::int as n from harness_usage where run_id = ${b}`)[0].n).toBe(0);
  });

  it("the per-run budget and the daily cap block the call before it leaves", async () => {
    const run = "run_00000000-0000-4000-8000-0000000000c4";
    await runRow(run, 1);
    const calls: number[] = [];
    const sp = ledgerSpend(db, { runId: run, stepIdx: 0, gen: 0 });
    await sp.paid(1, async () => calls.push(1));
    await expect(sp.paid(1, async () => calls.push(2))).rejects.toBeInstanceOf(BudgetExceededError); // run budget (web_left = 1)
    expect(calls).toEqual([1]);
    // daily cap: lower it through the same table the ledger uses, then try many parallel callers
    await client`update harness_budgets set cap = used + 2 where scope like 'day:%:web'`;
    const run2 = "run_00000000-0000-4000-8000-0000000000c5";
    await runRow(run2, 50);
    const sp2 = ledgerSpend(db, { runId: run2, stepIdx: 0, gen: 0 });
    const outcomes = await Promise.allSettled(Array.from({ length: 8 }, () => sp2.paid(1, async () => "x")));
    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(2);
    expect(outcomes.filter((o) => o.status === "rejected" && o.reason instanceof BudgetExceededError)).toHaveLength(6);
    expect(LIMITS.dailyCaps.web).toBeGreaterThan(0);
  });
});
