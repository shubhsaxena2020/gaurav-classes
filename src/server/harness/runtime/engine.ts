/**
 * WP-02 run engine: start, claim (lease + fencing generation), bounded unit, resume, cancel.
 * Every state change after the claim happens in a transaction that re-reads the run row FOR UPDATE and checks
 * (status = running, generation, lease owner). A worker that lost its lease can therefore write nothing (H-06).
 */
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import { makeScope } from "@/server/scope";
import { newRunId } from "../core/ids";
import { ActorRefSchema, type Authority, type AuthorityLoader, type Deadline, type Lineage, type Outcome } from "../core/contract";
import { authorise, RUN_PERM } from "./authority";
import { getRun, rows, TERMINAL_SQL, toJsonb, type Q, type RunRow, type Tx } from "./db";
import { runEffect, type EffectSpec } from "./effects";
import { AuthorityError, FencedError, NotSentError, StopSignal } from "./errors";
import { emit, terminalEvent } from "./events";
import { gateEngaged } from "./gate";
import { reserve, settle, sweepStaleReservations, type PaidKind } from "./ledger";
import { APPROVAL_TTL_MS, isTerminalStatus, LIMITS, StartRunSchema, type Limits, type PlanStep, type RunStatus, type StartRunInput } from "./state";

export type Deps = { loader: AuthorityLoader; /** Optional: a loader bound to an open transaction, so the authority check inside a fenced transaction takes no second connection. */ txLoader?: (tx: Tx) => AuthorityLoader; executor: StepExecutor; limits?: Partial<Limits>; now?: () => number; workerId?: string };
const lim = (d: { limits?: Partial<Limits> }): Limits => ({ ...LIMITS, ...d.limits });

type Lease = { runId: string; gen: number; owner: string };

/** What an executor receives. Everything that has an effect or a cost goes through it. */
export type StepCtx = {
  db: DB;
  runId: string;
  stepIdx: number;
  step: PlanStep;
  attempt: number;
  actor: { actorId: string; purpose: string; inputRefs: string[] };
  mode: string;
  /** Authority loaded for this step (and reloaded by every checkpoint/effect/paid call). Valid for this step only. */
  authority: Authority;
  /** Legacy Scope derived from `authority` for existing server functions; never persisted. */
  scope: ReturnType<typeof makeScope>;
  deadline: Deadline;
  /** The answer a user gave to a previous needs_input, if any. */
  answer?: unknown;
  /** Re-checks fence, gate and authority. Call it between batches of work; throws a StopSignal when the run must stop. */
  checkpoint(perm?: string): Promise<void>;
  /** Durable effect with an idempotency receipt. */
  effect<T>(spec: EffectSpec<T>): Promise<T>;
  /** Reserve first, then call. Throws BudgetExceededError before `call` when the run budget or the daily cap would be crossed. */
  paid<T>(kind: PaidKind, units: number, call: () => Promise<T>): Promise<T>;
};
export type StepOutcome = Outcome<unknown>;
export type StepExecutor = (ctx: StepCtx) => Promise<StepOutcome>;

export type StartResult = { ok: true; runId: string } | { ok: false; reason: "denied" | "gate" | "too_many_active" | "invalid"; detail?: string };

export async function startRun(db: DB, deps: Deps, actorId: string, input: StartRunInput): Promise<StartResult> {
  const L = lim(deps);
  const a = await authorise(deps.loader, actorId);
  if (!a) return { ok: false, reason: "denied" };
  const parsed = StartRunSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "invalid", detail: parsed.error.issues[0]?.message };
  const { plan, mode, budget } = parsed.data;
  if (!ActorRefSchema.safeParse({ actorId, purpose: parsed.data.actor.purpose, inputRefs: parsed.data.actor.inputRefs }).success) return { ok: false, reason: "invalid" };
  const runId = newRunId();
  const wallMs = Math.min(budget?.wallMs ?? L.maxWallMs, L.maxWallMs);
  return db.transaction(async (tx) => {
    // One global lock serialises starts so the active caps cannot be passed by parallel starts (property-tested with 50).
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('harness:start', 0))`);
    if (await gateEngaged(tx, true)) return { ok: false as const, reason: "gate" as const };
    await retireOverdue(tx);
    const c = await rows<{ mine: number; total: number }>(tx, sql`select count(*) filter (where actor_id = ${actorId}::uuid)::int as mine, count(*)::int as total from harness_runs where status not in (${TERMINAL_SQL})`);
    if (Number(c[0].mine) >= L.maxActivePerActor || Number(c[0].total) >= L.maxActiveGlobal) return { ok: false as const, reason: "too_many_active" as const };
    await tx.execute(sql`insert into harness_runs (id, actor_id, purpose, mode, input_refs, status, plan, max_hops, steps_left, model_left, pro_left, web_left, deadline_at)
      values (${runId}, ${actorId}::uuid, ${parsed.data.actor.purpose}, ${mode}, ${toJsonb(parsed.data.actor.inputRefs)}, 'queued', ${toJsonb(plan)}, ${L.maxHops},
        ${budget?.steps ?? plan.length * L.maxStepAttempts}, ${budget?.modelCalls ?? 20}, ${budget?.proCalls ?? 2}, ${budget?.webCalls ?? 0}, now() + ${wallMs} * interval '1 millisecond')`);
    for (let i = 0; i < plan.length; i++) await tx.execute(sql`insert into harness_steps (run_id, idx, step_id) values (${runId}, ${i}, ${plan[i].id})`);
    await emit(tx, runId, "run.started", { purpose: parsed.data.actor.purpose, mode });
    await emit(tx, runId, "plan.created", { steps: plan.map((s) => ({ id: s.id, goal: s.title.slice(0, 500) })) });
    return { ok: true as const, runId };
  });
}

// ---------------------------------------------------------------------------------------------
// fencing
// ---------------------------------------------------------------------------------------------
/** Lock the run row and prove this worker still owns it. Throws FencedError otherwise. */
async function fence(tx: Q, lease: Lease): Promise<RunRow> {
  const run = await getRun(tx, lease.runId, true);
  if (!run) throw new FencedError("missing");
  if (run.status !== "running" || run.generation !== lease.gen || run.leaseOwner !== lease.owner) throw new FencedError(run.status);
  return run;
}

async function terminate(q: Q, runId: string, status: RunStatus, reason: string): Promise<boolean> {
  const r = await rows(q, sql`update harness_runs set status = ${status}, stop_reason = ${reason.slice(0, 120)}, lease_owner = null, lease_until = null, pending = null, finished_at = now(), updated_at = now() where id = ${runId} and status not in (${TERMINAL_SQL}) returning id`);
  if (!r.length) return false;
  const e = terminalEvent(status, reason);
  await emit(q, runId, e.type, e.data);
  return true;
}

export type AdvanceResult =
  | { ok: true; status: RunStatus; executed: number; stopReason?: string | null }
  | { ok: false; reason: "not_found" | "busy" | "not_runnable"; status?: RunStatus };

type ClaimResult = { kind: "claimed"; lease: Lease; run: RunRow } | { kind: "stopped"; status: RunStatus; reason: string } | { kind: "busy" } | { kind: "not_found" } | { kind: "not_runnable"; status: RunStatus };

async function claim(db: DB, runId: string, actorId: string, L: Limits, owner: string): Promise<ClaimResult> {
  return db.transaction(async (tx) => {
    const killed = await gateEngaged(tx, true);
    const run = await getRun(tx, runId, true);
    if (!run || run.actorId !== actorId) return { kind: "not_found" as const };
    if (isTerminalStatus(run.status)) return { kind: "stopped" as const, status: run.status, reason: run.stopReason ?? run.status };
    if (killed) {
      await terminate(tx, runId, "killed", "kill_switch");
      return { kind: "stopped" as const, status: "killed" as RunStatus, reason: "kill_switch" };
    }
    if (run.status !== "queued" && run.status !== "running") return { kind: "not_runnable" as const, status: run.status };
    // A live lease is never touched by a second caller: the worker holding it finishes (or loses) its own work (N1).
    if (run.leaseUntilMs !== null && run.leaseUntilMs > run.nowMs && run.status === "running") return { kind: "busy" as const };
    if (run.pending?.answered && run.pending.expiresAt && Date.parse(run.pending.expiresAt) <= run.nowMs && !(await effectBoundaryCrossed(tx, runId, run.cursor))) {
      // An approval that expired before the step's first effect is void: the write must not happen on a stale decision.
      await terminate(tx, runId, "deadline", "approval_expired");
      return { kind: "stopped" as const, status: "deadline" as RunStatus, reason: "approval_expired" };
    }
    if (run.deadlineMs <= run.nowMs && !(await effectBoundaryCrossed(tx, runId, run.cursor))) {
      await terminate(tx, runId, "deadline", "wall_clock");
      return { kind: "stopped" as const, status: "deadline" as RunStatus, reason: "wall_clock" };
    }
    if (run.hops >= Math.min(run.maxHops, L.maxHops)) {
      await terminate(tx, runId, "hop_cap", "hop_cap");
      return { kind: "stopped" as const, status: "hop_cap" as RunStatus, reason: "hop_cap" };
    }
    const upd = await rows<{ generation: number }>(tx, sql`update harness_runs set status = 'running', generation = generation + 1, lease_owner = ${owner}, lease_until = now() + ${L.leaseMs} * interval '1 millisecond', hops = hops + 1, updated_at = now() where id = ${runId} returning generation`);
    const gen = Number(upd[0].generation);
    await sweepStaleReservations(tx, runId, gen);
    return { kind: "claimed" as const, lease: { runId, gen, owner }, run: { ...run, generation: gen } };
  });
}

/** Worker-driven termination: only while this worker still holds the lease. A stale worker (fence fails) ends nothing, so it can never kill its replacement. */
async function stopFenced(db: DB, lease: Lease, status: RunStatus, reason: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    try {
      await fence(tx, lease);
    } catch (e) {
      if (e instanceof FencedError) return false;
      throw e;
    }
    return terminate(tx, lease.runId, status, reason);
  });
}
/** Authority re-read on the transaction that holds the run lock, so the answer cannot be older than the lock. */
async function authorisedIn(tx: Tx, deps: Deps, actorId: string): Promise<Authority | null> {
  return authorise(deps.txLoader ? deps.txLoader(tx) : deps.loader, actorId);
}
const authKey = (a: Authority): string => `${a.role}|${[...a.branchIds].sort().join(",")}`;
/**
 * True when the APPROVED effect of this step has committed. By convention the approved effect's key starts with `approved:`; an intent
 * (`started`) or any other receipt proves nothing about the approved action. Once it has committed, its outcome is finished and never
 * voided by approval expiry or the wall clock.
 */
const effectBoundaryCrossed = async (q: Q, runId: string, stepIdx: number): Promise<boolean> => (await rows(q, sql`select 1 from harness_effects where run_id = ${runId} and step_idx = ${stepIdx} and state = 'committed' and effect_key like 'approved:%' limit 1`)).length > 0;

/** One bounded unit of work. Safe to call concurrently: exactly one caller claims the lease. */
export async function advance(db: DB, deps: Deps, actorId: string, runId: string): Promise<AdvanceResult> {
  const L = lim(deps);
  const clock = deps.now ?? Date.now;
  const owner = deps.workerId ?? `w_${randomUUID()}`;

  const auth0 = await authorise(deps.loader, actorId);
  if (!auth0) {
    // Only the owner's own run is touched; a stranger learns nothing.
    const mine = await getRun(db, runId);
    if (mine && mine.actorId === actorId && !isTerminalStatus(mine.status)) await db.transaction((tx) => terminate(tx, runId, "denied", "authority_revoked"));
    return mine && mine.actorId === actorId ? { ok: true, status: (await getRun(db, runId))?.status ?? "denied", executed: 0, stopReason: "authority_revoked" } : { ok: false, reason: "not_found" };
  }
  const c = await claim(db, runId, actorId, L, owner);
  if (c.kind === "not_found") return { ok: false, reason: "not_found" };
  if (c.kind === "busy") return { ok: false, reason: "busy" };
  if (c.kind === "not_runnable") return { ok: false, reason: "not_runnable", status: c.status };
  if (c.kind === "stopped") return { ok: true, status: c.status, executed: 0, stopReason: c.reason };

  const { lease } = c;
  const unitEnd = clock() + L.unitMs;
  let executed = 0;
  try {
    for (let n = 0; n < L.maxStepsPerUnit; n++) {
      const authority = await authorise(deps.loader, actorId);
      if (!authority) throw new AuthorityError();

      const begun = await db.transaction(async (tx) => {
        // Lock order everywhere: gate, then run (the stop transaction takes them in that order).
        const killedNow = await gateEngaged(tx, true);
        const run = await fence(tx, lease);
        if (killedNow) {
          await terminate(tx, runId, "killed", "kill_switch");
          return { kind: "stopped" as const, status: "killed" as RunStatus };
        }
        if (run.deadlineMs <= run.nowMs && !(await effectBoundaryCrossed(tx, runId, run.cursor))) {
          await terminate(tx, runId, "deadline", "wall_clock");
          return { kind: "stopped" as const, status: "deadline" as RunStatus };
        }
        if (run.cursor >= run.plan.length) {
          await terminate(tx, runId, "completed", `${run.plan.length} steps`);
          return { kind: "stopped" as const, status: "completed" as RunStatus };
        }
        const step = run.plan[run.cursor];
        if (n > 0 && unitEnd - clock() < step.estSeconds * 1000 + L.finalizeMs) return { kind: "yield" as const };
        if (run.stepsLeft <= 0) {
          await terminate(tx, runId, "budget_exceeded", "steps");
          return { kind: "stopped" as const, status: "budget_exceeded" as RunStatus };
        }
        const st = await rows<{ attempts: number }>(tx, sql`select attempts from harness_steps where run_id = ${runId} and idx = ${run.cursor} for update`);
        const attempts = Number(st[0]?.attempts ?? 0);
        if (attempts >= L.maxStepAttempts) {
          await tx.execute(sql`update harness_steps set state = 'failed', error = 'attempts_exhausted', finished_at = now() where run_id = ${runId} and idx = ${run.cursor}`);
          await terminate(tx, runId, "failed", "attempts_exhausted");
          return { kind: "stopped" as const, status: "failed" as RunStatus };
        }
        await tx.execute(sql`update harness_steps set state = 'started', attempts = attempts + 1, gen = ${lease.gen}, started_at = now() where run_id = ${runId} and idx = ${run.cursor}`);
        await tx.execute(sql`update harness_runs set steps_left = steps_left - 1 where id = ${runId}`);
        await emit(tx, runId, "step.started", { stepId: step.id, title: step.title.slice(0, 500) });
        return { kind: "go" as const, run, step, attempt: attempts + 1 };
      });
      if (begun.kind === "stopped") return { ok: true, status: begun.status, executed };
      if (begun.kind === "yield") break;

      const { run, step, attempt } = begun;
      const out = await executeStep(db, deps, L, lease, run, step, attempt, authority, Math.min(unitEnd - L.finalizeMs, run.deadlineMs - run.nowMs + clock()), actorId);
      const fin = await finishStep(db, deps, lease, actorId, run, step, attempt, out.outcome, out.ms, L, out.perms);
      executed++;
      if (fin !== "continue") return fin === "yield" ? await release(db, lease, executed) : { ok: true, status: (await getRun(db, runId))!.status, executed, stopReason: (await getRun(db, runId))?.stopReason };
    }
    return await release(db, lease, executed);
  } catch (e) {
    if (e instanceof FencedError) {
      const now = await getRun(db, runId);
      return { ok: true, status: now?.status ?? "failed", executed, stopReason: now?.stopReason ?? "fenced" };
    }
    if (e instanceof AuthorityError) {
      await stopFenced(db, lease, "denied", "authority_revoked");
      const now = await getRun(db, runId);
      return { ok: true, status: now?.status ?? "denied", executed, stopReason: now?.stopReason ?? "authority_revoked" };
    }
    if (e instanceof StopSignal) return stopFrom(db, lease, e, executed);
    throw e;
  }
}

async function stopFrom(db: DB, lease: Lease, e: StopSignal, executed: number): Promise<AdvanceResult> {
  const map: Partial<Record<StopSignal["code"], [RunStatus, string]>> = {
    budget: ["budget_exceeded", Array.isArray(e.detail) ? e.detail.join(",") : "budget"],
    killed: ["killed", "kill_switch"],
    deadline: ["deadline", e.detail === "approval_expired" ? "approval_expired" : "wall_clock"],
    cancelled: ["cancelled", "cancelled"],
    effect_unknown: ["failed", "effect_unknown"],
  };
  const [status, reason] = map[e.code] ?? ["failed", e.code];
  await stopFenced(db, lease, status, reason);
  const now = await getRun(db, lease.runId);
  return { ok: true, status: now?.status ?? status, executed, stopReason: now?.stopReason ?? reason };
}

async function release(db: DB, lease: Lease, executed: number): Promise<AdvanceResult> {
  await db.execute(sql`update harness_runs set status = 'paused', lease_owner = null, lease_until = null, updated_at = now() where id = ${lease.runId} and status = 'running' and generation = ${lease.gen} and lease_owner = ${lease.owner}`);
  const now = await getRun(db, lease.runId);
  return { ok: true, status: now?.status ?? "paused", executed, stopReason: now?.stopReason };
}

// ---------------------------------------------------------------------------------------------
// step execution
// ---------------------------------------------------------------------------------------------
async function executeStep(db: DB, deps: Deps, L: Limits, lease: Lease, run: RunRow, step: PlanStep, attempt: number, authority: Authority, endAt: number, actorId: string): Promise<{ outcome: StepOutcome; ms: number; perms: string[] }> {
  const clock = deps.now ?? Date.now;
  const started = clock();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), Math.max(0, endAt - started));
  const deadline: Deadline = { at: endAt, signal: ac.signal };
  const stepIdx = run.cursor;
  const usedPerms = new Set<string>();

  /** Transaction that re-checks fence, gate and authority first: every effect and paid call goes through here. */
  const guarded = async <R>(fn: (tx: Tx) => Promise<R>, perm?: string): Promise<R> => {
    return db.transaction(async (tx) => {
      const killedNow = await gateEngaged(tx, true);
      const r = await fence(tx, lease);
      if (killedNow) throw new StopSignal("killed", "kill switch engaged");
      if (r.deadlineMs <= r.nowMs && !(await effectBoundaryCrossed(tx, run.id, stepIdx))) throw new StopSignal("deadline", "wall clock");
      // Authority (and the declared domain permission) is read AFTER the run lock is held, on this transaction, not from the step-entry snapshot (H9-07).
      const nowAuth = await authorisedIn(tx, deps, actorId);
      if (!nowAuth) throw new AuthorityError();
      if (perm && perm !== RUN_PERM) {
        if (!(await authorise(deps.txLoader ? deps.txLoader(tx) : deps.loader, actorId, perm))) throw new AuthorityError();
        usedPerms.add(perm);
      }
      // An accepted approval stays valid only for the role and branches it was issued under.
      if (r.pending?.answered && r.pending.authKey && r.pending.authKey !== authKey(nowAuth)) throw new AuthorityError();
      // The approval TTL is enforced at the first effect boundary of the step (a second check after acceptance and claim).
      if (r.pending?.answered && r.pending.expiresAt && Date.parse(r.pending.expiresAt) <= r.nowMs && !(await effectBoundaryCrossed(tx, run.id, stepIdx))) throw new StopSignal("deadline", "approval expired", "approval_expired");
      return fn(tx);
    });
  };
  const ctx: StepCtx = {
    db,
    runId: run.id,
    stepIdx,
    step,
    attempt,
    actor: { actorId, purpose: run.purpose, inputRefs: run.inputRefs },
    mode: run.mode,
    authority,
    scope: makeScope({ id: authority.actorId, name: "harness", role: authority.role, branchIds: authority.branchIds }),
    deadline,
    // The executor sees its own approval id; the revision suffix is an engine-level detail already checked at acceptance.
    answer: run.pending?.answered ? (run.pending.execId && run.pending.answer && typeof run.pending.answer === "object" ? { ...(run.pending.answer as object), pendingId: run.pending.execId } : run.pending.answer) : undefined,
    async checkpoint(perm?: string) {
      await guarded(async () => undefined, perm);
    },
    effect: (spec) => runEffect({ guarded, runId: run.id, stepIdx, gen: lease.gen, maxAttempts: L.maxEffectAttempts }, spec),
    async paid(kind, units, call) {
      const usageId = await guarded((tx) => reserve(tx, run.id, stepIdx, lease.gen, kind, units, new Date(clock()), L));
      // Stop, fence and authority are checked again at the moment of dispatch: a stop committed after the reservation means the call is never sent, and the reservation is refunded.
      try {
        await guarded(async () => undefined);
      } catch (e) {
        await settle(db, run.id, usageId, kind, units, new Date(clock()), "failed", new NotSentError());
        throw e;
      }
      try {
        const v = await call();
        await settle(db, run.id, usageId, kind, units, new Date(clock()), "ok");
        return v;
      } catch (e) {
        await settle(db, run.id, usageId, kind, units, new Date(clock()), "failed", e);
        throw e;
      }
    },
  };
  try {
    const outcome = await deps.executor(ctx);
    return { outcome, ms: Math.max(0, clock() - started), perms: [...usedPerms] };
  } catch (e) {
    if (e instanceof StopSignal) throw e;
    return { outcome: { status: "error", code: "tool_failed", message: e instanceof Error ? e.message.slice(0, 300) : "step failed", retryable: true }, ms: Math.max(0, clock() - started), perms: [...usedPerms] };
  } finally {
    clearTimeout(timer);
  }
}

type Fin = "continue" | "yield" | "stop";
async function finishStep(db: DB, deps: Deps, lease: Lease, actorId: string, run: RunRow, step: PlanStep, attempt: number, o: StepOutcome, ms: number, L: Limits, perms: string[]): Promise<Fin> {
  const idx = run.cursor;
  return db.transaction(async (tx): Promise<Fin> => {
    const killedNow = await gateEngaged(tx, true);
    const cur = await fence(tx, lease);
    if (killedNow) throw new StopSignal("killed", "kill switch engaged");
    // Current authority at the finalisation boundary, read under the run lock (a worker that lost the fence never reaches this line).
    const authNow = await authorisedIn(tx, deps, actorId);
    if (!authNow) throw new AuthorityError();
    // The skill authority the step declared at its effects, and the approval's own role/branch key, must still hold at finalisation.
    for (const p of perms) if (!(await authorise(deps.txLoader ? deps.txLoader(tx) : deps.loader, actorId, p))) throw new AuthorityError();
    if (cur.pending?.answered && cur.pending.authKey && cur.pending.authKey !== authKey(authNow)) throw new AuthorityError();
    const finished = (st: string) => emit(tx, run.id, "tool.finished", { stepId: step.id, tool: step.name.slice(0, 48), status: st, ms: Math.round(ms) });
    switch (o.status) {
      case "ok": {
        const stored = JSON.stringify({ output: o.output, lineage: o.lineage as Lineage });
        if (stored.length > L.maxOutcomeBytes) {
          await tx.execute(sql`update harness_steps set state = 'failed', error = 'outcome_too_large', finished_at = now() where run_id = ${run.id} and idx = ${idx}`);
          await terminate(tx, run.id, "failed", "outcome_too_large");
          return "stop";
        }
        await tx.execute(sql`update harness_steps set state = 'done', outcome = ${toJsonb(JSON.parse(stored))}, finished_at = now() where run_id = ${run.id} and idx = ${idx}`);
        await tx.execute(sql`update harness_runs set cursor = cursor + 1, pending = null where id = ${run.id}`);
        await finished("ok");
        if (idx + 1 >= run.plan.length) {
          await terminate(tx, run.id, "completed", `${run.plan.length} steps`);
          return "stop";
        }
        return "continue";
      }
      case "needs_input":
      case "needs_confirm": {
        await tx.execute(sql`update harness_steps set state = 'pending', attempts = greatest(0, attempts - 1) where run_id = ${run.id} and idx = ${idx}`);
        // The approval carries its own typed preview and a DB-clock expiry, written atomically with the wait transition (H9-03, H9-04).
        const exp = o.status === "needs_confirm" ? (await rows<{ e: string }>(tx, sql`select to_char((now() + ${APPROVAL_TTL_MS} * interval '1 millisecond') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as e`))[0].e : "";
        const changes = o.status === "needs_confirm" ? (o.changes ?? []).slice(0, 12).map((c) => ({ label: c.label.slice(0, 80), value: c.value.slice(0, 300) })) : [];
        // Every issuance gets its own revision (appended to the id the browser sees) and records the authority it was issued under; acceptance must match both.
        // execId is the executor's id in full (64 chars, as before) and round-trips to it; the id the browser sees is bounded to the event limit.
        const execId = o.status === "needs_confirm" ? o.pendingId.slice(0, 64) : "";
        const pendingId = `${execId.slice(0, 53)}.${randomUUID().replace(/-/g, "").slice(0, 10)}`;
        const pending = o.status === "needs_input" ? { question: o.question.slice(0, 500), options: o.options.slice(0, 10) } : { pendingId, execId, changes, expiresAt: exp, authKey: authKey(authNow) };
        await tx.execute(sql`update harness_runs set status = 'awaiting_input', pending = ${toJsonb(pending)}, lease_owner = null, lease_until = null, updated_at = now() where id = ${run.id}`);
        await finished(o.status);
        if (o.status === "needs_input") await emit(tx, run.id, "input.required", { question: o.question.slice(0, 500), options: o.options.slice(0, 10).map((x) => x.slice(0, 120)) });
        else await emit(tx, run.id, "confirm.required", { pendingId, title: step.title.slice(0, 500), expiresAt: exp, changes });
        return "stop";
      }
      case "error": {
        if (o.retryable && attempt < L.maxStepAttempts) {
          await tx.execute(sql`update harness_steps set state = 'pending', error = ${o.message.slice(0, 200)} where run_id = ${run.id} and idx = ${idx}`);
          await finished("error");
          return "yield";
        }
        await tx.execute(sql`update harness_steps set state = 'failed', error = ${o.message.slice(0, 200)}, finished_at = now() where run_id = ${run.id} and idx = ${idx}`);
        await finished("error");
        await terminate(tx, run.id, "failed", o.code);
        return "stop";
      }
      default: {
        const map = { denied: "denied", budget_exceeded: "budget_exceeded", cancelled: "cancelled", deadline: "deadline" } as const;
        await tx.execute(sql`update harness_steps set state = 'failed', error = ${o.status}, finished_at = now() where run_id = ${run.id} and idx = ${idx}`);
        await finished(o.status);
        await terminate(tx, run.id, map[o.status], o.status === "denied" ? o.reason : o.status);
        return "stop";
      }
    }
  });
}

// ---------------------------------------------------------------------------------------------
// resume and cancel (user actions; both re-check authority and ownership)
// ---------------------------------------------------------------------------------------------
export type ResumeResult = { ok: true; status: RunStatus } | { ok: false; reason: "denied" | "not_found" | "gate" | "terminal" | "invalid_answer" | "expired"; status?: RunStatus };

export async function resumeRun(db: DB, deps: Deps, actorId: string, runId: string, answer?: unknown): Promise<ResumeResult> {
  const auth = await authorise(deps.loader, actorId);
  if (!auth) return { ok: false, reason: "denied" };
  return db.transaction(async (tx) => {
    if (await gateEngaged(tx, true)) return { ok: false as const, reason: "gate" as const };
    const run = await getRun(tx, runId, true);
    if (!run || run.actorId !== actorId) return { ok: false as const, reason: "not_found" as const };
    if (isTerminalStatus(run.status)) return { ok: false as const, reason: "terminal" as const, status: run.status };
    // Single use: once accepted, only a repeat of the SAME approval id is acknowledged (without a second transition); anything else is refused.
    if (run.pending?.pendingId && run.pending.answered) {
      const prior = run.pending.answer as { pendingId?: unknown } | undefined;
      const again = answer as { confirm?: unknown; pendingId?: unknown } | undefined;
      if (answer !== undefined && !(again?.confirm === true && again.pendingId === prior?.pendingId)) return { ok: false as const, reason: "invalid_answer" as const, status: run.status };
      // A bodyless Resume (the browser's) of an accepted run that paused after a retryable error continues it; the approval itself is not re-asked.
      if (run.status === "paused") {
        await tx.execute(sql`update harness_runs set status = 'queued', resume_count = resume_count + 1, updated_at = now() where id = ${runId}`);
        return { ok: true as const, status: "queued" as RunStatus };
      }
      return { ok: true as const, status: run.status };
    }
    if (run.status === "awaiting_input" && run.pending?.pendingId) {
      // A Confirm card: the answer must be the exact approval for THIS pending request, once, and not past its expiry.
      if (run.pending.expiresAt && Date.parse(run.pending.expiresAt) <= run.nowMs) {
        await terminate(tx, runId, "deadline", "approval_expired");
        return { ok: false as const, reason: "expired" as const, status: "deadline" as RunStatus };
      }
      // Wall deadline and a missing expiry (legacy approval) are decided here too, under the same lock and clock.
      if (!run.pending.expiresAt || run.deadlineMs <= run.nowMs) {
        await terminate(tx, runId, "deadline", run.pending.expiresAt ? "wall_clock" : "approval_expired");
        return { ok: false as const, reason: "expired" as const, status: "deadline" as RunStatus };
      }
      const a = answer as { confirm?: unknown; pendingId?: unknown } | undefined;
      // Fail closed: an approval that carries no typed preview cannot be accepted.
      if (!a || a.confirm !== true || a.pendingId !== run.pending.pendingId || !run.pending.changes?.length) return { ok: false as const, reason: "invalid_answer" as const, status: run.status };
      // The authority the approval was issued under must still be the caller's authority.
      const authNow = await authorisedIn(tx, deps, actorId); // read after the run lock is held
      if (!authNow) return { ok: false as const, reason: "denied" as const };
      if (run.pending.authKey && run.pending.authKey !== authKey(authNow)) {
        await terminate(tx, runId, "denied", "approval_authority_changed");
        return { ok: false as const, reason: "denied" as const, status: "denied" as RunStatus };
      }
      await tx.execute(sql`update harness_runs set status = 'queued', resume_count = resume_count + 1, pending = ${toJsonb({ ...run.pending, answered: true, answer: { confirm: true, pendingId: a.pendingId } })}, updated_at = now() where id = ${runId}`);
      return { ok: true as const, status: "queued" as RunStatus };
    }
    if (run.status === "paused" || run.status === "awaiting_input") {
      const pending = run.status === "awaiting_input" && answer !== undefined ? { ...(run.pending ?? {}), answered: true, answer } : run.pending;
      await tx.execute(sql`update harness_runs set status = 'queued', resume_count = resume_count + 1, pending = ${toJsonb(pending)}, updated_at = now() where id = ${runId}`);
      return { ok: true as const, status: "queued" as RunStatus };
    }
    return { ok: true as const, status: run.status };
  });
}

export async function cancelRun(db: DB, deps: Pick<Deps, "loader">, actorId: string, runId: string): Promise<{ ok: boolean; status?: RunStatus }> {
  const a = await authorise(deps.loader, actorId);
  if (!a) return { ok: false };
  return db.transaction(async (tx) => {
    const run = await getRun(tx, runId, true);
    if (!run || run.actorId !== actorId) return { ok: false };
    if (isTerminalStatus(run.status)) return { ok: false, status: run.status };
    await terminate(tx, runId, "cancelled", "user_cancelled");
    return { ok: true, status: "cancelled" as RunStatus };
  });
}

/** Retention: delete finished runs (steps, events, effects and usage cascade). Registration of the job itself belongs to the integrator. */
export async function purgeFinishedRuns(db: DB, olderThanDays: number): Promise<number> {
  const r = await rows(db, sql`delete from harness_runs where status in (${TERMINAL_SQL}) and finished_at < now() - ${olderThanDays} * interval '1 day' returning id`);
  return r.length;
}

/**
 * Retires abandoned work so it cannot hold the active caps forever (H9-10): runs past their wall deadline, and approvals past
 * their expiry. Runs inside the start transaction (under the start lock) so admission always counts live runs only.
 */
async function retireOverdue(tx: Q): Promise<void> {
  const base = sql`update harness_runs set status = 'deadline', stop_reason = `;
  const tail = sql`, lease_owner = null, lease_until = null, pending = null, finished_at = now(), updated_at = now() where status not in (${TERMINAL_SQL})`;
  // Never a run whose lease is live (its worker finishes or loses its own work, N1), and never a step that already crossed an effect boundary.
  const idle = sql`not (status = 'running' and lease_until > now())`;
  const a = await rows<{ id: string }>(tx, sql`${base} 'approval_expired' ${tail} and ${idle} and (pending->>'expiresAt')::timestamptz < now()
    and (status = 'awaiting_input' or (status in ('queued', 'paused') and pending->>'answered' = 'true' and not exists (select 1 from harness_effects e where e.run_id = harness_runs.id and e.step_idx = harness_runs.cursor and e.state = 'committed' and e.effect_key like 'approved:%'))) returning id`);
  const b = await rows<{ id: string }>(tx, sql`${base} 'wall_clock' ${tail} and ${idle} and deadline_at < now()
    and not exists (select 1 from harness_effects e where e.run_id = harness_runs.id and e.step_idx = harness_runs.cursor and e.state = 'committed' and e.effect_key like 'approved:%') returning id`);
  for (const r of [...a, ...b]) {
    const e = terminalEvent("deadline", a.some((x) => x.id === r.id) ? "approval_expired" : "wall_clock");
    await emit(tx, r.id, e.type, e.data);
  }
}
