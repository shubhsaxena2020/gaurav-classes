/**
 * WP-02 acceptance against a REAL Postgres 17 (genuine concurrent connections and row locks).
 * Runs only when TEST_PG_URL points at a server where a scratch database may be created.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getTableConfig } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/db/schema";
import * as hschema from "@/db/harness/runs";
import type { DB } from "@/db";
import { migrations } from "@/db/migrations.generated";
import { seed, DEMO_IDS } from "@/db/seed";
import { advance, cancelRun, dbAuthorityLoader, pollRuns, purgeFinishedRuns, resumeRun, setGate, startRun, type Deps, type StepCtx, type StepExecutor, type StepOutcome } from "@/server/harness/runtime";
import { _resetPollThrottle } from "@/server/harness/runtime/poll";
import { LIMITS } from "@/server/harness/runtime/state";
import { HarnessEventSchema } from "@/server/harness/core/contract";

const url = process.env.TEST_PG_URL;
const OWNER = DEMO_IDS.owner;
const TEACHER = DEMO_IDS.teacherMath;
const ok = (output: unknown = {}): StepOutcome => ({ status: "ok", output, lineage: { label: "trusted", data: "D0", from: [] } });
const plan = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `s${i + 1}`, name: `step${i + 1}`, title: `Step ${i + 1}`, estSeconds: 1 }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const gate = () => {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
};

describe.skipIf(!url)("WP-02 runtime on real Postgres", () => {
  let admin: ReturnType<typeof postgres>;
  let client: ReturnType<typeof postgres>;
  let dbName = "";
  let db: DB;
  let loader: ReturnType<typeof dbAuthorityLoader>;
  const deps = (executor: StepExecutor, extra: Partial<Deps> = {}): Deps => ({ loader, executor, ...extra });
  const run = async (actor: string, n = 1, extra: Record<string, unknown> = {}) => {
    const r = await startRun(db, deps(async () => ok()), actor, { actor: { purpose: "chat", inputRefs: [] }, plan: plan(n), ...extra });
    if (!r.ok) throw new Error(`start failed: ${r.reason}`);
    return r.runId;
  };
  const statusOf = async (id: string) => (await client`select status, stop_reason, hops, generation from harness_runs where id = ${id}`)[0];

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} });
    dbName = `gc_h02_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    await admin.unsafe(`create database ${dbName}`);
    const u = new URL(url!);
    u.pathname = `/${dbName}`;
    client = postgres(u.toString(), { max: 24, prepare: false, onnotice: () => {} });
    for (const m of migrations) for (const stmt of m.statements) await client.unsafe(stmt);
    const mig = readFileSync("drizzle/harness/h02_runs.sql", "utf8");
    await client.unsafe(mig);
    await client.unsafe(mig); // idempotent: a second application changes nothing and does not fail
    await client.unsafe("create table h02_side (k text, who text)");
    db = drizzle(client, { schema });
    await seed(db, { multiBranch: true });
    loader = dbAuthorityLoader(db);
  }, 120_000);

  afterAll(async () => {
    await client?.end({ timeout: 5 });
    if (dbName) await admin.unsafe(`drop database if exists ${dbName} with (force)`);
    await admin?.end({ timeout: 5 });
  });

  beforeEach(async () => {
    _resetPollThrottle();
    await client`update harness_gate set engaged = false where id = 1`;
    await client`update users set active = true`;
    await client`delete from harness_runs`;
    await client`delete from harness_budgets`;
  });

  it("migration: idempotent, matches the drizzle schema, RLS deny-all on every table", async () => {
    for (const [name, t] of Object.entries(hschema)) {
      if (!name.startsWith("harness")) continue;
      const cfg = getTableConfig(t as Parameters<typeof getTableConfig>[0]);
      const cols = await client`select column_name from information_schema.columns where table_name = ${cfg.name}`;
      expect(cols.map((c) => c.column_name).sort(), cfg.name).toEqual(cfg.columns.map((c) => c.name).sort());
      const rls = await client`select relrowsecurity from pg_class where relname = ${cfg.name}`;
      expect(rls[0].relrowsecurity, `${cfg.name} rls`).toBe(true);
      const pol = await client`select count(*)::int as n from pg_policies where tablename = ${cfg.name} and policyname = 'deny_all'`;
      expect(pol[0].n).toBe(1);
    }
  });

  it("happy path: a 3-step plan completes across units; every event validates against the shared envelope with gap-free seq", async () => {
    const seen: string[] = [];
    const ex: StepExecutor = async (ctx) => {
      seen.push(ctx.step.id);
      return ok({ n: ctx.stepIdx });
    };
    const id = await run(OWNER, 3);
    let st = "queued";
    for (let i = 0; i < 6 && st !== "completed"; i++) {
      const r = await advance(db, deps(ex, { limits: { maxStepsPerUnit: 1 } }), OWNER, id);
      if (!r.ok) throw new Error(r.reason);
      st = r.status;
      if (st === "paused") await resumeRun(db, deps(ex), OWNER, id);
    }
    expect(st).toBe("completed");
    expect(seen).toEqual(["s1", "s2", "s3"]);
    const ev = await client`select seq, type, data, at from harness_events where run_id = ${id} order by seq`;
    expect(ev.map((e) => Number(e.seq))).toEqual(ev.map((_, i) => i + 1));
    for (const e of ev) expect(HarnessEventSchema.safeParse({ v: 1, runId: id, seq: Number(e.seq), at: new Date(e.at).toISOString(), type: e.type, data: e.data }).success).toBe(true);
    expect(ev.at(-1)!.type).toBe("run.completed");
  });

  it("ACCEPT: concurrent double claim, only one advances the step", async () => {
    let calls = 0;
    const ex: StepExecutor = async () => {
      calls++;
      await sleep(150);
      return ok();
    };
    const id = await run(OWNER, 1);
    const results = await Promise.all(Array.from({ length: 8 }, () => advance(db, deps(ex), OWNER, id)));
    expect(calls).toBe(1);
    expect(results.filter((r) => r.ok && r.executed === 1)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.reason === "busy").length + results.filter((r) => r.ok && r.executed === 0).length).toBe(7);
    expect((await statusOf(id)).status).toBe("completed");
    expect(Number((await client`select attempts from harness_steps where run_id = ${id}`)[0].attempts)).toBe(1);
  });

  it("ACCEPT: crash between an external effect and its commit reconciles without a double effect", async () => {
    const world = new Set<string>();
    let applies = 0;
    let crashed = false;
    const ex: StepExecutor = async (ctx) => {
      const v = await ctx.effect({
        kind: "external",
        key: "send-report-1",
        apply: async (key) => {
          applies++;
          world.add(key);
          if (!crashed) {
            crashed = true;
            throw new Error("process died after the provider accepted the request");
          }
          return { sent: true };
        },
        reconcile: async (key) => (world.has(key) ? { found: true, result: { sent: true } } : { found: false }),
      });
      return ok(v);
    };
    const id = await run(OWNER, 1);
    const first = await advance(db, deps(ex), OWNER, id);
    expect(first.ok && first.status).toBe("paused"); // retryable error, unit yielded
    expect((await client`select state from harness_effects where run_id = ${id}`)[0].state).toBe("started");
    expect((await resumeRun(db, deps(ex), OWNER, id)).ok).toBe(true);
    const second = await advance(db, deps(ex), OWNER, id);
    expect(second.ok && second.status).toBe("completed");
    expect(applies).toBe(1);
    const e = (await client`select state, attempts from harness_effects where run_id = ${id}`)[0];
    expect(e.state).toBe("committed");
  });

  it("external effect with no way to reconcile and no provider idempotency is parked as unknown, never repeated", async () => {
    let applies = 0;
    const ex: StepExecutor = async (ctx) => {
      await ctx.effect({
        kind: "external",
        key: "blind",
        apply: async () => {
          applies++;
          if (applies === 1) throw new Error("timeout, outcome unknown");
          return 1;
        },
      });
      return ok();
    };
    const id = await run(OWNER, 1);
    await advance(db, deps(ex), OWNER, id);
    await resumeRun(db, deps(ex), OWNER, id);
    const r = await advance(db, deps(ex), OWNER, id);
    expect(r.ok && r.status).toBe("failed");
    expect(applies).toBe(1);
    expect((await client`select state from harness_effects where run_id = ${id}`)[0].state).toBe("unknown");
  });

  it("a DB effect and its receipt are atomic and a repeated key applies once", async () => {
    const ex: StepExecutor = async (ctx) => {
      for (let i = 0; i < 3; i++) await ctx.effect({ kind: "db", key: "ins", apply: async (tx) => { await tx.execute(sql`insert into h02_side (k, who) values ('ins', 'a')`); return { done: 1 }; } });
      return ok();
    };
    const id = await run(OWNER, 1);
    await advance(db, deps(ex), OWNER, id);
    expect(Number((await client`select count(*) from h02_side where k = 'ins'`)[0].count)).toBe(1);
  });

  it("ACCEPT: a zombie worker whose lease expired and was taken over can write nothing, and its stale paid reservation is swept to unknown", async () => {
    const hold = gate();
    const entered = gate();
    let n = 0;
    const ex: StepExecutor = async (ctx) => {
      const me = ++n === 1 ? "A" : "B";
      if (me === "A") entered.open();
      if (me === "A") await ctx.paid("model", 1, () => hold.p);
      else await ctx.paid("model", 1, async () => 1);
      await ctx.effect({ kind: "db", key: `side-${me}`, apply: async (tx) => { await tx.execute(sql`insert into h02_side (k, who) values ('zombie', ${me})`); return {}; } });
      return ok();
    };
    const id = await run(OWNER, 1);
    const short = { limits: { leaseMs: 300 } };
    const a = advance(db, deps(ex, short), OWNER, id);
    await entered.p;
    await sleep(500); // A holds the run past its lease
    const b = await advance(db, deps(ex, short), OWNER, id);
    expect(b.ok && b.status).toBe("completed");
    hold.open();
    const aRes = await a;
    expect(aRes.ok && aRes.status).toBe("completed"); // reports the truth: someone else finished it
    const writes = await client`select who from h02_side where k = 'zombie'`;
    expect(writes.map((w) => w.who)).toEqual(["B"]);
    const usage = await client`select gen, state from harness_usage where run_id = ${id} order by id`;
    expect(usage.map((u) => u.state)).toEqual(["unknown", "settled"]);
    expect(Number(usage[1].gen)).toBeGreaterThan(Number(usage[0].gen));
  });

  it("a thrown step error re-runs only that step on the next unit", async () => {
    const counts: Record<string, number> = {};
    const ex: StepExecutor = async (ctx) => {
      counts[ctx.step.id] = (counts[ctx.step.id] ?? 0) + 1;
      if (ctx.step.id === "s2" && counts.s2 === 1) throw new Error("boom");
      return ok();
    };
    const id = await run(OWNER, 3);
    const r1 = await advance(db, deps(ex), OWNER, id);
    expect(r1.ok && r1.status).toBe("paused");
    await resumeRun(db, deps(ex), OWNER, id);
    const r2 = await advance(db, deps(ex), OWNER, id);
    expect(r2.ok && r2.status).toBe("completed");
    expect(counts).toEqual({ s1: 1, s2: 2, s3: 1 });
  });

  it("a step that keeps failing stops the run after bounded attempts", async () => {
    const ex: StepExecutor = async () => {
      throw new Error("always");
    };
    const id = await run(OWNER, 1);
    let r;
    for (let i = 0; i < 5; i++) {
      r = await advance(db, deps(ex), OWNER, id);
      if (r.ok && r.status === "failed") break;
      await resumeRun(db, deps(ex), OWNER, id);
    }
    expect(r!.ok && r!.status).toBe("failed");
    expect((await statusOf(id)).stop_reason).toBe("tool_failed");
  });

  it("ACCEPT: budget exhaustion stops the run (run budget), and the reservation precedes the call", async () => {
    const order: string[] = [];
    const ex: StepExecutor = async (ctx) => {
      await ctx.paid("model", 1, async () => {
        order.push(`call-${ctx.step.id}`);
        const reserved = await client`select count(*)::int as n from harness_usage where run_id = ${ctx.runId} and state = 'reserved'`;
        order.push(`reserved-${reserved[0].n}`);
        return 1;
      });
      return ok();
    };
    const id = await run(OWNER, 3, { budget: { modelCalls: 2 } });
    const r = await advance(db, deps(ex), OWNER, id);
    expect(r.ok && r.status).toBe("budget_exceeded");
    expect(order).toEqual(["call-s1", "reserved-1", "call-s2", "reserved-1"]);
    const u = await client`select state from harness_usage where run_id = ${id}`;
    expect(u.map((x) => x.state)).toEqual(["settled", "settled"]);
    const ev = await client`select type, data from harness_events where run_id = ${id} order by seq desc limit 1`;
    expect(ev[0].type).toBe("run.failed");
  });

  it("ACCEPT: step budget exhaustion stops the run", async () => {
    const id = await run(OWNER, 3, { budget: { steps: 1 } });
    const r = await advance(db, deps(async () => ok(), { limits: { maxStepsPerUnit: 3 } }), OWNER, id);
    expect(r.ok && r.status).toBe("budget_exceeded");
    expect((await statusOf(id)).stop_reason).toBe("steps");
  });

  it("reservation: 12 runs racing for a daily cap of 5 let exactly 5 calls through; a NotSent call is refunded, an ambiguous one is billed", async () => {
    const limits = { dailyCaps: { model: 5, pro: 5, web: 5 }, maxActivePerActor: 30, maxActiveGlobal: 30 };
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      const r = await startRun(db, deps(async () => ok(), { limits }), OWNER, { actor: { purpose: "chat" }, plan: plan(1) });
      if (!r.ok) throw new Error(r.reason);
      ids.push(r.runId);
    }
    let passed = 0;
    const ex: StepExecutor = async (ctx) => {
      await ctx.paid("model", 1, async () => {
        passed++;
        return 1;
      });
      return ok();
    };
    const res = await Promise.all(ids.map((id) => advance(db, deps(ex, { limits }), OWNER, id)));
    expect(passed).toBe(5);
    expect(res.filter((r) => r.ok && r.status === "completed")).toHaveLength(5);
    expect(res.filter((r) => r.ok && r.status === "budget_exceeded")).toHaveLength(7);
    expect(Number((await client`select used from harness_budgets`)[0].used)).toBe(5);

    // refund vs billed
    const { NotSentError } = await import("@/server/harness/runtime/errors");
    await client`delete from harness_budgets`;
    const lim2 = { ...limits, dailyCaps: { model: 10, pro: 5, web: 5 } };
    const id2 = (await startRun(db, deps(async () => ok(), { limits: lim2 }), OWNER, { actor: { purpose: "chat" }, plan: plan(2) })) as { ok: true; runId: string };
    const ex2: StepExecutor = async (ctx) => {
      try {
        await ctx.paid("model", 2, async () => {
          throw ctx.step.id === "s1" ? new NotSentError() : new Error("socket timeout after send");
        });
      } catch {
        /* the step handles its own provider failure */
      }
      return ok();
    };
    await advance(db, deps(ex2, { limits: lim2 }), OWNER, id2.runId);
    const states = await client`select step_idx, state from harness_usage where run_id = ${id2.runId} order by id`;
    expect(states.map((s) => s.state)).toEqual(["released", "unknown"]);
    expect(Number((await client`select used from harness_budgets`)[0].used)).toBe(2); // only the ambiguous one still counts
  });

  it("property: 50 parallel starts never pass the active caps", async () => {
    const results = await Promise.all(Array.from({ length: 50 }, () => startRun(db, deps(async () => ok()), OWNER, { actor: { purpose: "chat" }, plan: plan(1) })));
    expect(results.filter((r) => r.ok)).toHaveLength(LIMITS.maxActivePerActor);
    expect(results.filter((r) => !r.ok && r.reason === "too_many_active")).toHaveLength(50 - LIMITS.maxActivePerActor);
    expect(Number((await client`select count(*) from harness_runs`)[0].count)).toBe(LIMITS.maxActivePerActor);
    const mixed = await Promise.all([...Array.from({ length: 20 }, () => startRun(db, deps(async () => ok()), TEACHER, { actor: { purpose: "chat" }, plan: plan(1) })), ...Array.from({ length: 20 }, () => startRun(db, deps(async () => ok()), DEMO_IDS.adminGeeta, { actor: { purpose: "chat" }, plan: plan(1) }))]);
    expect(Number((await client`select count(*) from harness_runs where status = 'queued'`)[0].count)).toBeLessThanOrEqual(LIMITS.maxActiveGlobal);
    expect(mixed.filter((r) => r.ok).length).toBeGreaterThan(0);
  });

  it("ACCEPT: the kill switch stops an in-flight run at its next write, and refuses starts, claims and resumes", async () => {
    const hold = gate();
    let afterKill = false;
    const ex: StepExecutor = async (ctx) => {
      await hold.p;
      await ctx.effect({ kind: "db", key: "late", apply: async (tx) => { afterKill = true; await tx.execute(sql`insert into h02_side (k, who) values ('kill', 'late')`); return {}; } });
      return ok();
    };
    const id = await run(OWNER, 2);
    const inflight = advance(db, deps(ex), OWNER, id);
    await sleep(300);
    expect((await setGate(db, loader, TEACHER, true, "nope")).ok).toBe(false); // only a super admin
    const g = await setGate(db, loader, OWNER, true, "drill");
    expect(g.ok && g.killed).toBe(1);
    expect((await statusOf(id)).status).toBe("killed");
    hold.open();
    const r = await inflight;
    expect(r.ok && r.status).toBe("killed");
    expect(afterKill).toBe(false);
    expect(Number((await client`select count(*) from h02_side where k = 'kill'`)[0].count)).toBe(0);
    expect((await startRun(db, deps(ex), OWNER, { actor: { purpose: "chat" }, plan: plan(1) }))).toEqual({ ok: false, reason: "gate" });
    const q = await run(OWNER, 1).catch(() => null);
    expect(q).toBeNull();
    // a run created before the gate that was still queued is also stopped
    await setGate(db, loader, OWNER, false, "all clear");
    const id2 = await run(OWNER, 1);
    await setGate(db, loader, OWNER, true, "again");
    expect((await resumeRun(db, deps(ex), OWNER, id2))).toMatchObject({ ok: false });
    const r2 = await advance(db, deps(ex), OWNER, id2);
    expect(r2.ok && r2.status).toBe("killed");
    await setGate(db, loader, OWNER, false, "done");
  });

  it("ACCEPT: a revoked user cannot resume, poll or advance, and their run is stopped; a stranger cannot see someone else's run", async () => {
    const ex: StepExecutor = async () => ok();
    const id = await run(TEACHER, 3);
    await advance(db, deps(ex, { limits: { maxStepsPerUnit: 1 } }), TEACHER, id);
    expect((await statusOf(id)).status).toBe("paused");
    // stranger (another active user) sees nothing
    const stranger = await pollRuns(db, loader, DEMO_IDS.adminGeeta, [{ runId: id, afterSeq: 0 }]);
    expect(stranger.ok && stranger.runs).toEqual([]);
    expect(await resumeRun(db, deps(ex), DEMO_IDS.adminGeeta, id)).toEqual({ ok: false, reason: "not_found" });
    expect(await advance(db, deps(ex), DEMO_IDS.adminGeeta, id)).toEqual({ ok: false, reason: "not_found" });
    expect(await cancelRun(db, { loader }, DEMO_IDS.adminGeeta, id)).toEqual({ ok: false });
    // revoke
    await client`update users set active = false where id = ${TEACHER}`;
    _resetPollThrottle();
    expect(await resumeRun(db, deps(ex), TEACHER, id)).toEqual({ ok: false, reason: "denied" });
    expect(await pollRuns(db, loader, TEACHER, [{ runId: id, afterSeq: 0 }])).toEqual({ ok: false, denied: true });
    expect(await startRun(db, deps(ex), TEACHER, { actor: { purpose: "chat" }, plan: plan(1) })).toEqual({ ok: false, reason: "denied" });
    expect((await statusOf(id)).status).toBe("paused"); // resume/poll alone did not change anything
    const adv = await advance(db, deps(ex), TEACHER, id);
    expect(adv.ok && adv.status).toBe("denied");
    expect((await statusOf(id)).stop_reason).toBe("authority_revoked");
  });

  it("revocation in the middle of a unit stops the next step and the next effect", async () => {
    const ex: StepExecutor = async (ctx) => {
      if (ctx.step.id === "s1") await client`update users set active = false where id = ${TEACHER}`;
      return ok();
    };
    const id = await run(TEACHER, 3);
    const r = await advance(db, deps(ex), TEACHER, id);
    expect(r.ok && r.status).toBe("denied");
    const ex2: StepExecutor = async (ctx) => {
      await client`update users set active = false where id = ${OWNER}`;
      await ctx.effect({ kind: "db", key: "x", apply: async (tx) => { await tx.execute(sql`insert into h02_side (k, who) values ('rev', 'x')`); return {}; } });
      return ok();
    };
    const id2 = await run(OWNER, 1);
    const r2 = await advance(db, deps(ex2), OWNER, id2);
    expect(r2.ok && r2.status).toBe("denied");
    expect(Number((await client`select count(*) from h02_side where k = 'rev'`)[0].count)).toBe(0);
  });

  it("ACCEPT: the hop cap stops a run cleanly", async () => {
    const ex: StepExecutor = async () => ok();
    const d = deps(ex, { limits: { maxHops: 2, maxStepsPerUnit: 1 } });
    const id = await run(OWNER, 6);
    await advance(db, d, OWNER, id);
    await resumeRun(db, d, OWNER, id);
    await advance(db, d, OWNER, id);
    await resumeRun(db, d, OWNER, id);
    const r = await advance(db, d, OWNER, id);
    expect(r.ok && r.status).toBe("hop_cap");
    const s = await statusOf(id);
    expect(s.stop_reason).toBe("hop_cap");
    expect(Number((await client`select cursor from harness_runs where id = ${id}`)[0].cursor)).toBe(2);
    expect((await client`select lease_owner from harness_runs where id = ${id}`)[0].lease_owner).toBeNull();
    expect((await resumeRun(db, d, OWNER, id)).ok).toBe(false);
  });

  it("ACCEPT: the wall-clock deadline stops a run cleanly, before and during a unit", async () => {
    const d = deps(async () => ok());
    const id = await run(OWNER, 2, { budget: { wallMs: 1 } });
    await sleep(40);
    const r = await advance(db, d, OWNER, id);
    expect(r.ok && r.status).toBe("deadline");
    const id2 = await run(OWNER, 3, { budget: { wallMs: 400 } });
    const slow: StepExecutor = async () => {
      await sleep(300);
      return ok();
    };
    const r2 = await advance(db, deps(slow, { limits: { maxStepsPerUnit: 3 } }), OWNER, id2);
    expect(r2.ok && r2.status).toBe("deadline");
    expect(Number((await client`select cursor from harness_runs where id = ${id2}`)[0].cursor)).toBeLessThan(3);
  });

  it("cancel is owner-only and final; needs_input pauses until resume with an answer", async () => {
    let seenAnswer: unknown;
    const ex: StepExecutor = async (ctx) => {
      if (ctx.answer === undefined) return { status: "needs_input", question: "Which batch?", options: ["A", "B"] };
      seenAnswer = ctx.answer;
      return ok();
    };
    const id = await run(OWNER, 1);
    const r = await advance(db, deps(ex), OWNER, id);
    expect(r.ok && r.status).toBe("awaiting_input");
    expect((await client`select type from harness_events where run_id = ${id} order by seq desc limit 1`)[0].type).toBe("input.required");
    await resumeRun(db, deps(ex), OWNER, id, "B");
    const r2 = await advance(db, deps(ex), OWNER, id);
    expect(r2.ok && r2.status).toBe("completed");
    expect(seenAnswer).toBe("B");
    const id2 = await run(OWNER, 2);
    expect((await cancelRun(db, { loader }, OWNER, id2)).ok).toBe(true);
    expect((await cancelRun(db, { loader }, OWNER, id2)).ok).toBe(false);
    expect((await advance(db, deps(ex), OWNER, id2)).ok && 0).toBe(0);
    expect((await statusOf(id2)).status).toBe("cancelled");
  });

  it("poll: strictly-after cursors with no gaps or duplicates, 3 s cadence, throttle, null when nothing is active", async () => {
    const id = await run(OWNER, 3);
    let cursor = 0;
    const all: number[] = [];
    let clock = 1_000_000;
    const poll = async (idle = 0) => {
      const p = await pollRuns(db, loader, OWNER, [{ runId: id, afterSeq: cursor }], { now: () => clock, idleStreak: idle });
      clock += 3000;
      if (!p.ok) throw new Error("denied");
      for (const r of p.runs) for (const e of r.events) {
        all.push(e.seq);
        cursor = e.seq;
      }
      return p;
    };
    const p0 = await poll();
    expect(p0.ok && p0.runs[0].advanceable).toBe(true);
    expect(p0.ok && p0.pollAfterMs).toBe(3000);
    const d = deps(async () => ok(), { limits: { maxStepsPerUnit: 1 } });
    await advance(db, d, OWNER, id);
    const p1 = await poll();
    expect(p1.ok && p1.runs[0].needsResume).toBe(true);
    await resumeRun(db, d, OWNER, id);
    await advance(db, d, OWNER, id);
    await resumeRun(db, d, OWNER, id);
    await advance(db, d, OWNER, id);
    const p2 = await poll();
    expect(p2.ok && p2.runs[0].status).toBe("completed");
    expect(p2.ok && p2.pollAfterMs).toBe(3000); // last events just delivered
    await poll();
    const p3 = await poll();
    expect(p3.ok && p3.pollAfterMs).toBeNull();
    expect(all).toEqual(all.map((_, i) => i + 1));
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBe(Number((await client`select event_seq from harness_runs where id = ${id}`)[0].event_seq));
    // throttle: two polls 100 ms apart
    const t1 = await pollRuns(db, loader, OWNER, [{ runId: id, afterSeq: 0 }], { now: () => 5_000_000 });
    const t2 = await pollRuns(db, loader, OWNER, [{ runId: id, afterSeq: 0 }], { now: () => 5_000_100 });
    expect(t1.ok && !("throttled" in t1 && t1.throttled)).toBe(true);
    expect(t2.ok && "throttled" in t2 && t2.throttled).toBe(true);
    // junk cursors are ignored
    _resetPollThrottle();
    const junk = await pollRuns(db, loader, OWNER, [{ runId: "x'; drop table harness_runs;--", afterSeq: -3 }]);
    expect(junk).toEqual({ ok: true, runs: [], pollAfterMs: null });
    expect(Number((await client`select count(*) from harness_runs`)[0].count)).toBeGreaterThan(0);
  });

  it("retention purge removes finished runs and their children only", async () => {
    const id = await run(OWNER, 1);
    await advance(db, deps(async () => ok()), OWNER, id);
    const live = await run(OWNER, 1);
    await client`update harness_runs set finished_at = now() - interval '40 days' where id = ${id}`;
    expect(await purgeFinishedRuns(db, 30)).toBe(1);
    expect(Number((await client`select count(*) from harness_events where run_id = ${id}`)[0].count)).toBe(0);
    expect((await statusOf(live)).status).toBe("queued");
  });
});
