/**
 * WP-09 merge-gate regressions (Codex r17) on a REAL Postgres: lease/expiry races (N1), stale-worker termination (N2),
 * approval revisions and single use, authority at the fenced apply and finalise boundaries, stop at external/paid dispatch.
 * Each test fails on 4f8b7ad. Runs only when TEST_PG_URL points at a server where a scratch database may be created.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/db/schema";
import type { DB } from "@/db";
import { migrations } from "@/db/migrations.generated";
import { seed, DEMO_IDS } from "@/db/seed";
import { advance, dbAuthorityLoader, pollRuns, resumeRun, setGate, startRun, type Deps, type StepExecutor, type StepOutcome } from "@/server/harness/runtime";
import { _resetPollThrottle } from "@/server/harness/runtime/poll";
import { demoExecutor } from "@/server/harness/workspace/demo-executor";
import { applyEvents, emptyRun, toEnvelope } from "@/components/harness/workspace/reducer";
import { compileSkill, parseValues, skillById } from "@/components/harness/workspace/skills";
import type { AuthorityLoader } from "@/server/harness/core/contract";

const url = process.env.TEST_PG_URL;
const OWNER = DEMO_IDS.owner;
const ok = (): StepOutcome => ({ status: "ok", output: {}, lineage: { label: "trusted", data: "D0", from: [] } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const gate = () => {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
};
const plan1 = [{ id: "s1", name: "step1", title: "Step 1", estSeconds: 1 }];
const EXPIRED = `jsonb_set(pending, '{expiresAt}', to_jsonb('2000-01-01T00:00:00.000Z'::text))`;

describe.skipIf(!url)("WP-09 merge-gate races on real Postgres", () => {
  let admin: ReturnType<typeof postgres>;
  let client: ReturnType<typeof postgres>;
  let dbName = "";
  let db: DB;
  let deps: Deps;

  beforeAll(async () => {
    process.env.HARNESS_DEMO_DELAY_MS = "0";
    admin = postgres(url!, { max: 1, onnotice: () => {} });
    dbName = `gc_h09r_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    await admin.unsafe(`create database ${dbName}`);
    const u = new URL(url!);
    u.pathname = `/${dbName}`;
    client = postgres(u.toString(), { max: 12, prepare: false, onnotice: () => {} });
    for (const m of migrations) for (const stmt of m.statements) await client.unsafe(stmt);
    await client.unsafe(readFileSync("drizzle/harness/h02_runs.sql", "utf8"));
    db = drizzle(client, { schema });
    await seed(db, { multiBranch: true });
    deps = { loader: dbAuthorityLoader(db), executor: demoExecutor };
  }, 120_000);
  afterAll(async () => {
    await client?.end({ timeout: 5 });
    if (dbName) await admin.unsafe(`drop database if exists ${dbName} with (force)`);
    await admin?.end({ timeout: 5 });
  });
  beforeEach(async () => {
    _resetPollThrottle();
    await client`update harness_gate set engaged = false where id = 1`;
    await client`update users set active = true, role = 'super_admin' where id = ${OWNER}`;
    await client`delete from harness_runs`;
    await client`delete from harness_budgets`;
  });

  const launch = async (skillId: string, raw: Record<string, unknown> = {}) => {
    const skill = skillById(skillId)!;
    const p = parseValues(skill, raw);
    if (!p.ok) throw new Error("bad form");
    const r = await startRun(db, deps, OWNER, compileSkill(skill, p.values));
    if (!r.ok) throw new Error(`start: ${r.reason}`);
    return r.runId;
  };
  const drive = async (id: string, d: Deps = deps) => {
    for (let i = 0; i < 10; i++) {
      const s = (await client`select status from harness_runs where id = ${id}`)[0].status as string;
      if (s === "paused") await resumeRun(db, d, OWNER, id);
      else if (s !== "queued" && s !== "running") return s;
      await advance(db, d, OWNER, id);
    }
  };
  const row = async (id: string) => (await client`select status, stop_reason, generation, lease_owner, pending from harness_runs where id = ${id}`)[0] as { status: string; stop_reason: string | null; generation: number; lease_owner: string | null; pending: { pendingId: string } | null };
  const pidOf = async (id: string) => (await row(id)).pending!.pendingId;
  const saved = async (id: string) => {
    _resetPollThrottle();
    const r = await pollRuns(db, deps.loader, OWNER, [{ runId: id, afterSeq: 0 }]);
    if (!r.ok) throw new Error("denied");
    return applyEvents(emptyRun(id), r.runs[0].events.map((e) => toEnvelope(id, e))).messages.some((m) => m.text.startsWith("Simulated"));
  };
  /** Weekly test run, driven to the Confirm card and confirmed (status queued, approval accepted). */
  const accepted = async () => {
    const id = await launch("weekly_test");
    await drive(id);
    expect((await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: await pidOf(id) })).ok).toBe(true);
    return id;
  };
  /** An executor that runs the demo, but parks at the save step: `beforeDemo` parks before any effect, otherwise after the effects committed. */
  const parked = (beforeDemo: boolean) => {
    const entered = gate();
    const hold = gate();
    const executor: StepExecutor = async (ctx) => {
      const save = ctx.step.name === "demo.weekly_test.save";
      if (save && beforeDemo) (entered.open(), await hold.p);
      const out = await demoExecutor(ctx);
      if (save && !beforeDemo) (entered.open(), await hold.p);
      return out;
    };
    return { entered, hold, deps: { loader: deps.loader, executor } as Deps };
  };

  it("N1: a duplicate advance with an expired approval does not touch a live worker between the committed effect and finalisation", async () => {
    const id = await accepted();
    const w = parked(false);
    const worker = advance(db, w.deps, OWNER, id);
    await w.entered.p; // effect receipts committed, worker not yet finalised
    await client.unsafe(`update harness_runs set pending = ${EXPIRED} where id = '${id}'`);
    expect(await advance(db, deps, OWNER, id)).toMatchObject({ ok: false, reason: "busy" });
    const mid = await row(id);
    expect(mid.status).toBe("running");
    expect(mid.lease_owner).not.toBeNull();
    expect(mid.pending).not.toBeNull();
    w.hold.open();
    expect(await worker).toMatchObject({ ok: true, status: "completed" });
    expect(await saved(id)).toBe(true);
  });

  it("N1: the wall sweep in another start does not retire a live lease, and the committed effect's outcome is kept", async () => {
    const id = await accepted();
    const w = parked(false);
    const worker = advance(db, w.deps, OWNER, id);
    await w.entered.p;
    await client`update harness_runs set deadline_at = now() - interval '1 minute' where id = ${id}`;
    await launch("needs_attention"); // admission runs retireOverdue
    expect((await row(id)).status).toBe("running");
    w.hold.open();
    expect(await worker).toMatchObject({ ok: true, status: "completed" });
    expect(await saved(id)).toBe(true);
  });

  it("N1: a crashed (lease-expired) worker whose effect already committed is not voided by approval expiry on re-claim", async () => {
    const id = await accepted();
    const w = parked(false);
    const worker = advance(db, w.deps, OWNER, id);
    await w.entered.p;
    await client`update harness_runs set lease_until = now() - interval '1 second' where id = ${id}`;
    await client.unsafe(`update harness_runs set pending = ${EXPIRED} where id = '${id}'`);
    const takeover = await advance(db, deps, OWNER, id); // gen 2 re-runs the step; receipts make it idempotent
    expect(takeover).toMatchObject({ ok: true, status: "completed" });
    w.hold.open();
    await worker;
    expect(await saved(id)).toBe(true);
  });

  it("N2: a stale worker's authority stop cannot terminate its replacement (two generations)", async () => {
    let denyOnce = false;
    const loader: AuthorityLoader = async (a) => (denyOnce ? ((denyOnce = false), null) : deps.loader(a));
    const [e1, h1, e2, h2] = [gate(), gate(), gate(), gate()];
    let calls = 0;
    const executor: StepExecutor = async () => {
      if (++calls === 1) (e1.open(), await h1.p);
      else (e2.open(), await h2.p);
      return ok();
    };
    const d: Deps = { loader, executor };
    const r = await startRun(db, d, OWNER, { actor: { purpose: "chat", inputRefs: [] }, plan: plan1 });
    if (!r.ok) throw new Error("start");
    const g1 = advance(db, d, OWNER, r.runId);
    await e1.p;
    await client`update harness_runs set lease_until = now() - interval '1 second' where id = ${r.runId}`;
    const g2 = advance(db, d, OWNER, r.runId);
    await e2.p;
    expect((await row(r.runId)).generation).toBe(2);
    denyOnce = true; // the old worker's next authority read fails
    h1.open();
    await g1;
    denyOnce = false;
    expect(await row(r.runId)).toMatchObject({ status: "running", generation: 2 });
    h2.open();
    expect(await g2).toMatchObject({ ok: true, status: "completed" });
  });

  it("item 1: each approval issuance has its own revision; a card from an earlier issuance cannot accept a later one", async () => {
    const executor: StepExecutor = async (ctx) => {
      const a = ctx.answer as { confirm?: boolean; pendingId?: string } | undefined;
      if (a === undefined) return { status: "needs_confirm", pendingId: "fixed-id", changes: [{ label: "x", value: "y" }] };
      return a.confirm === true && a.pendingId === "fixed-id" ? ok() : { status: "error", code: "conflict", message: "mismatch", retryable: false };
    };
    const d: Deps = { loader: deps.loader, executor };
    const r = await startRun(db, d, OWNER, { actor: { purpose: "chat", inputRefs: [] }, plan: plan1 });
    if (!r.ok) throw new Error("start");
    await advance(db, d, OWNER, r.runId);
    const first = await pidOf(r.runId);
    await client`update harness_runs set status = 'queued', pending = null where id = ${r.runId}`; // the step asks again
    await advance(db, d, OWNER, r.runId);
    const second = await pidOf(r.runId);
    expect(second).not.toBe(first);
    expect(await resumeRun(db, d, OWNER, r.runId, { confirm: true, pendingId: first })).toMatchObject({ ok: false, reason: "invalid_answer" });
    expect((await resumeRun(db, d, OWNER, r.runId, { confirm: true, pendingId: second })).ok).toBe(true);
    expect(await drive(r.runId, d)).toBe("completed"); // the executor still saw its own id
  });

  it("item 1: acceptance is single use: a repeat of the same id is acknowledged once, any other id is refused", async () => {
    const id = await accepted();
    const pid = (await row(id)).pending!.pendingId;
    const count = async () => (await client`select resume_count from harness_runs where id = ${id}`)[0].resume_count as number;
    const before = await count();
    expect(await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: "ap_other" })).toMatchObject({ ok: false, reason: "invalid_answer" });
    expect(await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: pid })).toMatchObject({ ok: true, status: "queued" });
    expect(await count()).toBe(before);
  });

  it("item 1: the wall deadline, a legacy approval with no expiry and a missing preview are all refused at acceptance", async () => {
    const wall = await launch("weekly_test");
    await drive(wall);
    const wp = await pidOf(wall);
    await client`update harness_runs set deadline_at = now() - interval '1 minute' where id = ${wall}`;
    expect(await resumeRun(db, deps, OWNER, wall, { confirm: true, pendingId: wp })).toMatchObject({ ok: false, reason: "expired" });

    const legacy = await launch("weekly_test");
    await drive(legacy);
    const lp = await pidOf(legacy);
    await client`update harness_runs set pending = pending - 'expiresAt' where id = ${legacy}`;
    expect(await resumeRun(db, deps, OWNER, legacy, { confirm: true, pendingId: lp })).toMatchObject({ ok: false, reason: "expired" });

    const bare = await launch("weekly_test");
    await drive(bare);
    const bp = await pidOf(bare);
    await client`update harness_runs set pending = jsonb_set(pending, '{changes}', '[]'::jsonb) where id = ${bare}`;
    expect(await resumeRun(db, deps, OWNER, bare, { confirm: true, pendingId: bp })).toMatchObject({ ok: false, reason: "invalid_answer" });
    expect((await row(bare)).status).toBe("awaiting_input");
  });

  it("item 1: an approval is bound to the authority it was issued under: a role change before acceptance voids it", async () => {
    const id = await launch("weekly_test");
    await drive(id);
    const pid = await pidOf(id);
    await client`update users set role = 'teacher' where id = ${OWNER}`;
    expect(await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: pid })).toMatchObject({ ok: false, reason: "denied" });
    expect(await row(id)).toMatchObject({ status: "denied", stop_reason: "approval_authority_changed" });
    expect(await saved(id)).toBe(false);
  });

  it("item 1: the approval TTL is enforced again at the step's first effect boundary (expires after claim, before the write)", async () => {
    const id = await accepted();
    const w = parked(true);
    const worker = advance(db, w.deps, OWNER, id);
    await w.entered.p; // claimed, no effect yet
    await client.unsafe(`update harness_runs set pending = ${EXPIRED} where id = '${id}'`);
    w.hold.open();
    expect(await worker).toMatchObject({ ok: true, status: "deadline", stopReason: "approval_expired" });
    expect(await saved(id)).toBe(false);
  });

  /** Holds the run row lock from another connection until `release` opens. */
  const holdRunLock = async (id: string) => {
    const locked = gate();
    const release = gate();
    const done = client.begin(async (t) => {
      await t`select id from harness_runs where id = ${id} for update`;
      locked.open();
      await release.p;
    });
    await locked.p;
    return { release: release.open, done };
  };

  it("item 2: authority is re-read under the run lock at the fenced apply: revoked while waiting for the lock, the effect is not applied", async () => {
    let applied = false;
    const [entered, proceed] = [gate(), gate()];
    const executor: StepExecutor = async (ctx) => {
      entered.open();
      await proceed.p;
      await ctx.effect({ kind: "db", key: "k", apply: async () => ((applied = true), 1) });
      return ok();
    };
    const d: Deps = { loader: deps.loader, executor };
    const r = await startRun(db, d, OWNER, { actor: { purpose: "chat", inputRefs: [] }, plan: plan1 });
    if (!r.ok) throw new Error("start");
    const w = advance(db, d, OWNER, r.runId);
    await entered.p;
    const lock = await holdRunLock(r.runId);
    proceed.open();
    await sleep(400);
    await client`update users set active = false where id = ${OWNER}`;
    lock.release();
    await lock.done;
    const res = await w;
    await client`update users set active = true where id = ${OWNER}`;
    expect(applied).toBe(false);
    expect(res).toMatchObject({ ok: true, status: "denied" });
  });

  it("item 2: authority is re-read under the run lock at finalisation: revoked while waiting for the lock, the step is not recorded", async () => {
    const [entered, proceed] = [gate(), gate()];
    const executor: StepExecutor = async () => (entered.open(), await proceed.p, ok());
    const d: Deps = { loader: deps.loader, executor };
    const r = await startRun(db, d, OWNER, { actor: { purpose: "chat", inputRefs: [] }, plan: plan1 });
    if (!r.ok) throw new Error("start");
    const w = advance(db, d, OWNER, r.runId);
    await entered.p;
    const lock = await holdRunLock(r.runId);
    proceed.open();
    await sleep(400);
    await client`update users set active = false where id = ${OWNER}`;
    lock.release();
    await lock.done;
    const res = await w;
    await client`update users set active = true where id = ${OWNER}`;
    expect(res).toMatchObject({ ok: true, status: "denied" });
    expect((await client`select state from harness_steps where run_id = ${r.runId} and idx = 0`)[0].state).not.toBe("done");
  });

  const withTrigger = async (table: "harness_effects" | "harness_usage", body: () => Promise<void>) => {
    await client.unsafe(`create or replace function h09_stop_after_commit() returns trigger as $$ begin update harness_gate set engaged = true where id = 1; return new; end $$ language plpgsql`);
    await client.unsafe(`create trigger h09_stop_t after insert on ${table} for each row execute function h09_stop_after_commit()`);
    try {
      await body();
    } finally {
      await client.unsafe(`drop trigger if exists h09_stop_t on ${table}`);
      await client`update harness_gate set engaged = false where id = 1`;
    }
  };

  it("item 3: a stop committed with the intent receipt means the external call is never dispatched", async () => {
    let applied = false;
    const executor: StepExecutor = async (ctx) => (await ctx.effect({ kind: "external", key: "ext", apply: async () => ((applied = true), 1) }), ok());
    const d: Deps = { loader: deps.loader, executor };
    const r = await startRun(db, d, OWNER, { actor: { purpose: "chat", inputRefs: [] }, plan: plan1 });
    if (!r.ok) throw new Error("start");
    await withTrigger("harness_effects", async () => {
      const res = await advance(db, d, OWNER, r.runId);
      expect(res).toMatchObject({ ok: true, status: "killed" });
    });
    expect(applied).toBe(false);
    expect((await client`select state from harness_effects where run_id = ${r.runId}`)[0].state).toBe("started");
  });

  it("item 3: a stop committed with the reservation means the paid call is never sent and the reservation is refunded", async () => {
    let called = false;
    const executor: StepExecutor = async (ctx) => (await ctx.paid("model", 1, async () => ((called = true), 1)), ok());
    const d: Deps = { loader: deps.loader, executor };
    const r = await startRun(db, d, OWNER, { actor: { purpose: "chat", inputRefs: [] }, plan: plan1 });
    if (!r.ok) throw new Error("start");
    await withTrigger("harness_usage", async () => {
      expect(await advance(db, d, OWNER, r.runId)).toMatchObject({ ok: true, status: "killed" });
    });
    expect(called).toBe(false);
    expect((await client`select state from harness_usage where run_id = ${r.runId}`)[0].state).toBe("released");
  });

  it("item 3: the stop switch racing external effects never deadlocks and never lets a step finish after the stop commits (repeated)", async () => {
    for (let i = 0; i < 8; i++) {
      const executor: StepExecutor = async (ctx) => {
        await ctx.effect({ kind: "external", key: "a", apply: async () => 1 });
        await ctx.paid("model", 1, async () => 1);
        await ctx.effect({ kind: "db", key: "b", apply: async () => 2 });
        return ok();
      };
      const d: Deps = { loader: deps.loader, executor };
      const r = await startRun(db, d, OWNER, { actor: { purpose: "chat", inputRefs: [] }, plan: plan1 });
      if (!r.ok) throw new Error("start");
      const [adv, stop] = await Promise.allSettled([advance(db, d, OWNER, r.runId), setGate(db, deps.loader, OWNER, true, "race")]);
      expect(stop.status).toBe("fulfilled"); // a deadlock aborts one side with 40P01
      if (adv.status === "rejected") throw adv.reason;
      const killed = stop.status === "fulfilled" && stop.value.ok ? stop.value.killed : -1;
      const st = (await row(r.runId)).status;
      expect(st === "killed" || (st === "completed" && killed === 0)).toBe(true);
      await setGate(db, deps.loader, OWNER, false, "over");
    }
  });
});
