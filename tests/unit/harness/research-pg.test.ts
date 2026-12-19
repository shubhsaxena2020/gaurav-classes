/** WP-04 against a REAL Postgres 17: migration idempotence + RLS, the Postgres store, and the WP-02 daily cap on web calls. Runs only when TEST_PG_URL is set. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import type { DB } from "@/db";
import { BudgetExceededError, NotSentError } from "@/server/harness/runtime/errors";
import { LIMITS } from "@/server/harness/runtime/state";
import { research, searchWeb } from "@/server/harness/research/pipeline";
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
    expect(await deps.store.review(runId, cites[0].id, ACTOR, "accepted", new Date())).toBe(true);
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
  it("H4-17 a citation and its source must belong to the same run (composite FK)", async () => {
    const r1 = "run_00000000-0000-4000-8000-0000000000d1";
    const r2 = "run_00000000-0000-4000-8000-0000000000d2";
    await runRow(r1, 5);
    await runRow(r2, 5);
    const store = pgStore(db);
    const src = await store.putSource({ runId: r1, provider: "firecrawl", url: "https://ncert.nic.in/x", host: "ncert.nic.in", title: "t", text: "Some page text for the test.", textSha256: "a".repeat(64), bytes: 10, fetchedAt: new Date().toISOString(), injectionSignals: [] });
    await expect(client`insert into harness_citations (id, run_id, source_id, claim, quote, start_off, end_off, quote_sha256, source_sha256) values (${"cit_00000000-0000-4000-8000-0000000000e1"}, ${r2}, ${src.id}, 'c', 'q', 0, 1, ${"b".repeat(64)}, ${"a".repeat(64)})`).rejects.toThrow();
    expect(await store.getSource(r2, src.id)).toBeNull();
  });

  it("H4-08 source and citation writes are idempotent (a replay returns the same rows)", async () => {
    const runId = "run_00000000-0000-4000-8000-0000000000d3";
    await runRow(runId, 5);
    const store = pgStore(db);
    const s = { runId, provider: "firecrawl", url: "https://ncert.nic.in/y", host: "ncert.nic.in", title: "t", text: "Page text for idempotence.", textSha256: "c".repeat(64), bytes: 10, fetchedAt: new Date().toISOString(), injectionSignals: [] };
    const a = await store.putSource(s);
    const b = await store.putSource(s);
    expect(b.id).toBe(a.id);
    const c = { runId, sourceId: a.id, claim: "c", quote: "Page text for idempotence.", start: 0, end: 26, quoteSha256: "d".repeat(64), sourceSha256: "c".repeat(64), qualifiers: [], conflict: false, review: "pending" as const };
    expect((await store.putCitation(c)).id).toBe((await store.putCitation(c)).id);
    expect(await store.listSources(runId)).toHaveLength(1);
    expect(await store.listCitations(runId)).toHaveLength(1);
  });

  it("H4-08 the fenced reservation refuses a stale generation or a non-running run, and records nothing", async () => {
    const runId = "run_00000000-0000-4000-8000-0000000000d4";
    await runRow(runId, 5);
    const stale = ledgerSpend(db, { runId, stepIdx: 0, gen: 7 });
    const calls: number[] = [];
    await expect(stale.paid(1, async () => calls.push(1))).rejects.toMatchObject({ code: "fenced" });
    await client`update harness_runs set status = 'cancelled' where id = ${runId}`;
    await expect(ledgerSpend(db, { runId, stepIdx: 0, gen: 0 }).paid(1, async () => calls.push(2))).rejects.toMatchObject({ code: "fenced" });
    expect(calls).toEqual([]);
    expect((await client`select count(*)::int as n from harness_usage where run_id = ${runId}`)[0].n).toBe(0);
  });

  it("H4-09 a no-send refund returns to the IST day that was charged, even across midnight", async () => {
    const runId = "run_00000000-0000-4000-8000-0000000000d5";
    await runRow(runId, 5);
    await client`delete from harness_budgets where scope like 'day:%:web'`;
    await client`insert into harness_budgets (scope, cap, used) values ('day:2026-12-20:web', 5, 0)`;
    let t = new Date("2026-12-20T18:20:00.000Z"); // 23:50 IST on the 20th
    const sp = ledgerSpend(db, { runId, stepIdx: 0, gen: 0 }, () => t);
    await expect(sp.paid(1, async () => { t = new Date("2026-12-20T18:40:00.000Z"); throw new NotSentError("denied before send"); })).rejects.toBeInstanceOf(NotSentError);
    const days = await client`select scope, used from harness_budgets where scope like 'day:2026-12-2%:web' order by scope`;
    expect(days.map((d) => [d.scope, Number(d.used)])).toEqual([["day:2026-12-20:web", 0]]);
  });

  it("H4-18 effective denial: restrictive policy vetoes a permissive one, PUBLIC is revoked, and a granted role still sees nothing", async () => {
    await client.unsafe("do $$ begin if not exists (select 1 from pg_roles where rolname = 'h4_probe') then create role h4_probe nologin; end if; end $$");
    await client.unsafe("grant usage on schema public to h4_probe");
    const pol = await client`select polpermissive from pg_policy where polrelid = 'harness_sources'::regclass`;
    expect(pol.length).toBe(1);
    expect(pol[0].polpermissive).toBe(false);
    // a permissive allow-all policy added later (or already present) cannot open the table
    await client.unsafe("create policy sneaky on harness_sources for all using (true)");
    await client.unsafe("grant select on harness_sources to h4_probe");
    const asProbe = await client.begin(async (tx) => {
      await tx.unsafe("set local role h4_probe");
      return tx`select count(*)::int as n from harness_sources`;
    });
    expect(asProbe[0].n).toBe(0);
    await client.unsafe("drop policy sneaky on harness_sources");
    await client.unsafe("revoke all on harness_sources from h4_probe");
    await expect(client.begin(async (tx) => { await tx.unsafe("set local role h4_probe"); return tx`select 1 from harness_sources limit 1`; })).rejects.toThrow(/permission denied/);
    const pub = await client`select count(*)::int as n from information_schema.role_table_grants where table_name = 'harness_sources' and grantee = 'PUBLIC'`;
    expect(pub[0].n).toBe(0);
    // re-applying the migration removes the stray policy and restores the single restrictive one
    await client.unsafe("create policy sneaky2 on harness_citations for all using (true)");
    await client.unsafe(readFileSync("drizzle/harness/h04_sources.sql", "utf8"));
    expect((await client`select count(*)::int as n from pg_policy where polrelid = 'harness_citations'::regclass`)[0].n).toBe(1);
  });

  it("H4-27 distinct runs race one daily row on independent connections", async () => {
    const runs = Array.from({ length: 6 }, (_, i) => `run_00000000-0000-4000-8000-0000000000f${i}`);
    for (const r of runs) await runRow(r, 5);
    await client`delete from harness_budgets where scope like 'day:%:web'`;
    const day = new Date();
    const scope = `day:${new Date(day.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10)}:web`;
    await client`insert into harness_budgets (scope, cap, used) values (${scope}, 3, 0)`;
    const out = await Promise.allSettled(runs.map((r) => ledgerSpend(db, { runId: r, stepIdx: 0, gen: 0 }, () => day).paid(1, async () => "ok")));
    expect(out.filter((o) => o.status === "fulfilled")).toHaveLength(3);
    expect(out.filter((o) => o.status === "rejected" && o.reason instanceof BudgetExceededError)).toHaveLength(3);
    expect(Number((await client`select used from harness_budgets where scope = ${scope}`)[0].used)).toBe(3);
  });

  it("H4-27 provider fallback through the real reservation adapter charges both attempts", async () => {
    const runId = "run_00000000-0000-4000-8000-0000000000d6";
    await runRow(runId, 5);
    await client`delete from harness_web_cache`;
    await client`delete from harness_budgets where scope like 'day:%:web'`;
    await client`insert into harness_budgets (scope, cap, used) values ('day:2026-12-20:web', 9, 0)`;
    const { deps } = makeDeps({ runId, withJina: true, fetchOpts: { searchStatus: 429 }, store: pgStore(db), spend: ledgerSpend(db, { runId, stepIdx: 0, gen: 0 }, () => new Date("2026-12-20T06:30:00.000Z")) });
    const r = await searchWeb(deps, { topic: "CBSE class 10 quadratic equations syllabus" });
    expect(r).toMatchObject({ status: "ok", provider: "jina", webCalls: 2 });
    const u = await client`select state from harness_usage where run_id = ${runId} order by id`;
    expect(u).toHaveLength(2);
    expect((await client`select web_left from harness_runs where id = ${runId}`)[0].web_left).toBe(3);
  });

});
