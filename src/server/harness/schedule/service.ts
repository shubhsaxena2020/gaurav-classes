/**
 * WP-11 schedule service: CRUD, due-slot firing, driving the runs it started, settling, backoff and the owner's in-app notice.
 *
 * Rules this file keeps:
 *  - A slot fires at most once: the (schedule, slot day) pair is a unique row that is claimed BEFORE anything starts, so duplicate or racing ticks
 *    cannot start it twice. A tick that finds the slot already claimed does nothing.
 *  - Missed ticks catch up ONCE: only the latest due slot fires (see `latestDueSlot`).
 *  - A scheduled run is an ordinary WP-02 run with mode "scheduled": same engine, leases, budgets, fencing, authority re-checks and emergency gate. Nothing
 *    here bypasses them. The plan comes from a code-owned template and passes the W0 check (no write, no send, no confirm) before it starts.
 *  - The emergency gate (and the AI kill flag) stops the whole tick before it touches a schedule.
 *  - Nothing runs without HARNESS_ENABLED=1.
 */
import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import { z } from "zod";
import type { AuthorityLoader } from "../core/contract";
import { harnessEnabled } from "../core/enabled";
import { createRegistry, type ToolRegistry } from "../core/registry";
import { advance, cancelRun, resumeRun, startRun, type Deps } from "../runtime/engine";
import { authorise, dbAuthorityLoader } from "../runtime/authority";
import { fromJson, rows, toJsonb } from "../runtime/db";
import { gateEngaged } from "../runtime/gate";
import { istDay, isTerminalStatus, type PlanStep } from "../runtime/state";
import { manifestTools } from "../tools/tools.generated";
import { scheduledToolExecutor } from "./executor";
import { planProblems } from "./policy";
import { backoffDays, describeRule, latestDueSlot, MAX_CONSECUTIVE_FAILURES, nextSlotAfter, RuleSchema, addDaysIso, type Rule } from "./recurrence";
import { buildPlan, isTemplate, TEMPLATE_INFO, TEMPLATES, type TemplateId } from "./templates";

export const MAX_ACTIVE_PER_OWNER = 5;
export const MAX_SCHEDULES = 20;
/** The schedule page and the tick look at no more than this many schedules at once. */
const TICK_LIMIT = 50;

let registryMemo: ToolRegistry | null = null;
export const scheduleRegistry = (): ToolRegistry => (registryMemo ??= createRegistry(manifestTools));

export const BudgetInputSchema = z.object({ steps: z.number().int().min(1).max(30), modelCalls: z.number().int().min(0).max(0), proCalls: z.number().int().min(0).max(0), webCalls: z.number().int().min(0).max(0) }).partial().strict();
export const CreateScheduleSchema = z.object({
  name: z.string().trim().min(1).max(80),
  template: z.enum(TEMPLATES),
  rule: RuleSchema,
  monthlyRunCap: z.number().int().min(1).max(31).default(31),
  budget: BudgetInputSchema.default({}),
}).strict();
export type CreateScheduleInput = z.input<typeof CreateScheduleSchema>;

export type ScheduleRow = {
  id: string; ownerId: string; name: string; template: TemplateId; rule: Rule; status: "active" | "paused" | "disabled"; pauseReason: string | null;
  budget: Record<string, number>; monthlyRunCap: number; consecutiveFailures: number; backoffUntil: string | null; createdDay: string;
};
const toSchedule = (r: Record<string, unknown>): ScheduleRow => ({
  id: r.id as string, ownerId: r.owner_id as string, name: r.name as string, template: r.template as TemplateId, rule: fromJson<Rule>(r.rule), status: r.status as ScheduleRow["status"],
  pauseReason: (r.pause_reason as string | null) ?? null, budget: fromJson<Record<string, number>>(r.budget) ?? {}, monthlyRunCap: Number(r.monthly_run_cap),
  consecutiveFailures: Number(r.consecutive_failures), backoffUntil: (r.backoff_until as string | null) ?? null, createdDay: r.created_day as string,
});
const COLS = sql.raw("id, owner_id, name, template, rule, status, pause_reason, budget, monthly_run_cap, consecutive_failures, backoff_until::text as backoff_until, created_day::text as created_day");

/** Engine deps for scheduled runs: fresh authority from the DB and the scheduled-only tool executor. Never the chat or demo executor. */
export const scheduleDeps = (loader: AuthorityLoader, registry: ToolRegistry = scheduleRegistry()): Deps => ({ loader, txLoader: (tx) => dbAuthorityLoader(tx as unknown as DB), executor: scheduledToolExecutor(registry) });

// ---------------------------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------------------------
export type CreateResult = { ok: true; id: string } | { ok: false; error: string };

export async function createSchedule(db: DB, deps: Pick<Deps, "loader">, actorId: string, raw: CreateScheduleInput, o: { now?: Date; registry?: ToolRegistry } = {}): Promise<CreateResult> {
  if (!harnessEnabled()) return { ok: false, error: "Scheduled tasks are not available in this environment yet." };
  const a = await authorise(deps.loader, actorId);
  if (!a) return { ok: false, error: "You are not allowed to do this." };
  const p = CreateScheduleSchema.safeParse(raw);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? "Check the form and try again." };
  const registry = o.registry ?? scheduleRegistry();
  const today = istDay(o.now ?? new Date());
  // The template's plan must pass the same W0 check a run will pass, for THIS role.
  const problems = planProblems(buildPlan(p.data.template, today), registry, a.role);
  if (problems.length) return { ok: false, error: "Your role cannot schedule this task." };
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('harness:schedules', 0))`);
    const c = await rows<{ mine: number; total: number }>(tx, sql`select count(*) filter (where owner_id = ${actorId}::uuid and status <> 'disabled')::int as mine, count(*)::int as total from harness_schedules`);
    if (Number(c[0].mine) >= MAX_ACTIVE_PER_OWNER) return { ok: false as const, error: `You can have up to ${MAX_ACTIVE_PER_OWNER} scheduled tasks. Turn one off first.` };
    if (Number(c[0].total) >= MAX_SCHEDULES) return { ok: false as const, error: "The centre has reached its limit of scheduled tasks." };
    const r = await rows<{ id: string }>(tx, sql`insert into harness_schedules (owner_id, name, template, rule, budget, monthly_run_cap, created_day)
      values (${actorId}::uuid, ${p.data.name}, ${p.data.template}, ${toJsonb(p.data.rule)}, ${toJsonb(p.data.budget)}, ${p.data.monthlyRunCap}, ${today}::date) returning id`);
    return { ok: true as const, id: r[0].id };
  });
}

/** Owners see their own schedules; the super admin sees all of them. */
export async function listSchedules(db: DB, actorId: string, role: string): Promise<(ScheduleRow & { nextSlot: string | null; lastRun: { slot: string; state: string; stopReason: string | null; summary: unknown; runId: string | null } | null })[]> {
  const all = role === "super_admin";
  const r = await rows<Record<string, unknown>>(db, sql`select ${COLS} from harness_schedules ${all ? sql`` : sql`where owner_id = ${actorId}::uuid`} order by created_at desc limit 50`);
  const out = [];
  for (const raw of r) {
    const s = toSchedule(raw);
    const last = await rows<{ slot: string; state: string; stop_reason: string | null; summary: unknown; run_id: string | null }>(db, sql`select slot_date::text as slot, state, stop_reason, summary, run_id from harness_schedule_runs where schedule_id = ${s.id}::uuid order by slot_date desc limit 1`);
    const from = last[0]?.slot && last[0].slot > s.createdDay ? last[0].slot : s.createdDay;
    out.push({ ...s, nextSlot: s.status === "active" ? nextSlotAfter(s.rule, from) : null, lastRun: last[0] ? { slot: last[0].slot, state: last[0].state, stopReason: last[0].stop_reason, summary: fromJson(last[0].summary), runId: last[0].run_id } : null });
  }
  return out;
}

export type ScheduleAction = "pause" | "resume" | "disable";
/** Pause, resume or turn a schedule off. The owner (or the super admin) only; resuming clears the failure count and any backoff. */
export async function setScheduleStatus(db: DB, deps: Pick<Deps, "loader">, actorId: string, id: string, action: ScheduleAction): Promise<{ ok: boolean; error?: string }> {
  if (!harnessEnabled()) return { ok: false, error: "Scheduled tasks are not available in this environment yet." };
  const a = await authorise(deps.loader, actorId);
  if (!a) return { ok: false, error: "You are not allowed to do this." };
  if (!/^[0-9a-f-]{36}$/.test(id)) return { ok: false, error: "Not found." };
  const status = action === "resume" ? "active" : action === "pause" ? "paused" : "disabled";
  const reason = action === "pause" ? "paused_by_owner" : action === "disable" ? "disabled_by_owner" : null;
  const r = await rows<{ id: string }>(db, sql`update harness_schedules set status = ${status}, pause_reason = ${reason}, updated_at = now()
    ${action === "resume" ? sql`, consecutive_failures = 0, backoff_until = null` : sql``}
    where id = ${id}::uuid and (owner_id = ${actorId}::uuid or ${a.role === "super_admin"}) returning id`);
  return r.length ? { ok: true } : { ok: false, error: "Not found." };
}

export async function deleteSchedule(db: DB, deps: Pick<Deps, "loader">, actorId: string, id: string): Promise<{ ok: boolean }> {
  const a = await authorise(deps.loader, actorId);
  if (!a || !/^[0-9a-f-]{36}$/.test(id)) return { ok: false };
  const r = await rows(db, sql`delete from harness_schedules where id = ${id}::uuid and (owner_id = ${actorId}::uuid or ${a.role === "super_admin"}) returning id`);
  return { ok: r.length > 0 };
}

// ---------------------------------------------------------------------------------------------
// firing
// ---------------------------------------------------------------------------------------------
export type TickReport = {
  enabled: boolean;
  gated: boolean;
  fired: number;
  skipped: Record<string, number>;
  settled: number;
};
const bump = (m: Record<string, number>, k: string) => void (m[k] = (m[k] ?? 0) + 1);

const pauseSchedule = (db: DB, id: string, reason: string) => db.execute(sql`update harness_schedules set status = 'paused', pause_reason = ${reason}, updated_at = now() where id = ${id}::uuid and status = 'active'`);

export type TickOptions = {
  now?: Date;
  /** Only this owner's schedules (the on-page trigger). */
  ownerId?: string;
  registry?: ToolRegistry;
  /** Replaces the template plan (tests use it to prove a write tool is refused). Still passes through the W0 check. */
  planFor?: (s: ScheduleRow, slot: string) => PlanStep[];
  /** Wall-clock budget for this call. */
  budgetMs?: number;
};

/** Fire every schedule whose slot is due, then drive and settle the runs that are open. Safe to call as often as you like, from anywhere. */
export async function runDueSchedules(db: DB, deps: Deps, o: TickOptions = {}): Promise<TickReport> {
  const report: TickReport = { enabled: harnessEnabled(), gated: false, fired: 0, skipped: {}, settled: 0 };
  if (!report.enabled) return report;
  const now = o.now ?? new Date();
  const today = istDay(now);
  const registry = o.registry ?? scheduleRegistry();
  const endAt = Date.now() + (o.budgetMs ?? 25_000);
  if (await gateEngaged(db)) return { ...report, gated: true };

  const due = await rows<Record<string, unknown>>(db, sql`select ${COLS} from harness_schedules where status = 'active' ${o.ownerId ? sql`and owner_id = ${o.ownerId}::uuid` : sql``} order by created_at limit ${TICK_LIMIT}`);
  for (const raw of due) {
    if (Date.now() >= endAt) break;
    const s = toSchedule(raw);
    if (s.backoffUntil && s.backoffUntil > today) {
      bump(report.skipped, "backoff");
      continue;
    }
    const last = await rows<{ d: string | null }>(db, sql`select max(slot_date)::text as d from harness_schedule_runs where schedule_id = ${s.id}::uuid`);
    const slot = latestDueSlot(s.rule, { createdDay: s.createdDay, lastSlot: last[0]?.d ?? null, today });
    if (!slot) continue;
    const fired = await fireSlot(db, deps, registry, s, slot, o);
    if (fired === "started") report.fired++;
    else bump(report.skipped, fired);
  }
  report.settled = await settleOpenRuns(db, deps, { ownerId: o.ownerId, endAt, now });
  return report;
}

type FireResult = "started" | "claimed_elsewhere" | "over_budget" | "owner_denied" | "plan_blocked" | "gate" | "busy" | "invalid";

async function fireSlot(db: DB, deps: Deps, registry: ToolRegistry, s: ScheduleRow, slot: string, o: TickOptions): Promise<FireResult> {
  // Who is this unattended run acting as? The owner, on authority loaded NOW. A disabled or demoted owner pauses the schedule.
  const auth = await authorise(deps.loader, s.ownerId);
  if (!auth) {
    await pauseSchedule(db, s.id, "owner_denied");
    return "owner_denied";
  }
  const month = slot.slice(0, 7);
  // Claim the slot first. The unique (schedule, slot day) key decides which of two racing ticks proceeds.
  const claimed = await rows<{ id: string }>(db, sql`insert into harness_schedule_runs (schedule_id, slot_date) values (${s.id}::uuid, ${slot}::date) on conflict (schedule_id, slot_date) do nothing returning id`);
  if (!claimed.length) return "claimed_elsewhere";
  const claimId = claimed[0].id;
  const drop = (state: "denied", reason: string) => db.execute(sql`update harness_schedule_runs set state = ${state}, stop_reason = ${reason}, finished_at = now() where id = ${claimId}::uuid`);

  // Monthly run cap: runs that actually started in this slot's month.
  const used = await rows<{ n: number }>(db, sql`select count(*)::int as n from harness_schedule_runs where schedule_id = ${s.id}::uuid and run_id is not null and to_char(slot_date, 'YYYY-MM') = ${month}`);
  if (Number(used[0].n) >= s.monthlyRunCap) {
    await drop("denied", "over_budget");
    return "over_budget";
  }

  const plan = (o.planFor ?? ((x, d) => buildPlan(x.template, d)))(s, slot);
  if (planProblems(plan, registry, auth.role).length) {
    await drop("denied", "plan_blocked");
    await pauseSchedule(db, s.id, "plan_blocked");
    return "plan_blocked";
  }
  const budget = { ...s.budget, modelCalls: 0, proCalls: 0, webCalls: 0 };
  const r = await startRun(db, deps, s.ownerId, { actor: { purpose: TEMPLATE_INFO[s.template].purpose, inputRefs: [`schedule:${s.id}`, `slot:${slot}`] }, mode: "scheduled", plan, budget });
  if (!r.ok) {
    if (r.reason === "gate" || r.reason === "too_many_active") {
      // Nothing happened: give the slot back so the next tick or login tries again.
      await db.execute(sql`delete from harness_schedule_runs where id = ${claimId}::uuid and run_id is null`);
      return r.reason === "gate" ? "gate" : "busy";
    }
    await drop("denied", `start_${r.reason}`);
    if (r.reason === "denied") await pauseSchedule(db, s.id, "owner_denied");
    return r.reason === "denied" ? "owner_denied" : "invalid";
  }
  await db.execute(sql`update harness_schedule_runs set run_id = ${r.runId}, state = 'started' where id = ${claimId}::uuid`);
  return "started";
}

// ---------------------------------------------------------------------------------------------
// driving and settling
// ---------------------------------------------------------------------------------------------
const MAX_UNITS = 6;

/** Advance one scheduled run through its units. A scheduled run never waits for a person: if it asks, it is cancelled. */
async function driveRun(db: DB, deps: Deps, ownerId: string, runId: string, endAt: number): Promise<void> {
  for (let i = 0; i < MAX_UNITS && Date.now() < endAt; i++) {
    const r = await advance(db, deps, ownerId, runId);
    if (!r.ok) return; // busy (another worker holds the lease), not found, not runnable
    if (isTerminalStatus(r.status)) return;
    if (r.status === "awaiting_input") {
      await cancelRun(db, deps, ownerId, runId);
      return;
    }
    if (r.status === "paused") {
      const rr = await resumeRun(db, deps, ownerId, runId);
      if (!rr.ok) return;
    }
  }
}

type OpenRow = { id: string; schedule_id: string; slot: string; run_id: string; owner_id: string; name: string; template: string; failures: number };

/** Drive and settle every started scheduled run (optionally only one owner's). Returns how many reached a final state. */
export async function settleOpenRuns(db: DB, deps: Deps, o: { ownerId?: string; endAt?: number; now?: Date } = {}): Promise<number> {
  const endAt = o.endAt ?? Date.now() + 20_000;
  const open = await rows<OpenRow>(db, sql`select sr.id, sr.schedule_id, sr.slot_date::text as slot, sr.run_id, s.owner_id, s.name, s.template, s.consecutive_failures as failures
    from harness_schedule_runs sr join harness_schedules s on s.id = sr.schedule_id
    where sr.state = 'started' and sr.run_id is not null ${o.ownerId ? sql`and s.owner_id = ${o.ownerId}::uuid` : sql``} order by sr.created_at limit 20`);
  let settled = 0;
  for (const x of open) {
    if (Date.now() >= endAt) break;
    await driveRun(db, deps, x.owner_id, x.run_id, endAt);
    if (await settleOne(db, x, o.now ?? new Date())) settled++;
  }
  return settled;
}

const FAIL_STATES = new Set(["failed", "budget_exceeded", "deadline", "hop_cap", "denied"]);

async function settleOne(db: DB, x: OpenRow, now: Date): Promise<boolean> {
  const run = await rows<{ status: string; stop_reason: string | null }>(db, sql`select status, stop_reason from harness_runs where id = ${x.run_id}`);
  // A purged run (retention) is closed as failed so it cannot sit open forever.
  const status = run[0]?.status ?? "failed";
  const reason = run[0]?.stop_reason ?? (run[0] ? null : "run_missing");
  if (run[0] && !isTerminalStatus(status)) return false;
  const summary = await summarise(db, x.run_id, x.template as TemplateId);
  const completed = status === "completed";
  // "killed" (emergency stop) and "cancelled" are not the schedule's fault: they do not count toward backoff or auto-pause.
  const failure = FAIL_STATES.has(status) || !run[0];
  await db.transaction(async (tx) => {
    const closed = await rows<{ id: string }>(tx, sql`update harness_schedule_runs set state = ${completed ? "completed" : "failed"}, stop_reason = ${reason}, summary = ${toJsonb(summary)}, finished_at = now()
      where id = ${x.id}::uuid and state = 'started' returning id`);
    if (!closed.length) return; // another worker settled it
    if (completed) await tx.execute(sql`update harness_schedules set consecutive_failures = 0, backoff_until = null, updated_at = now() where id = ${x.schedule_id}::uuid`);
    else if (failure) {
      const n = Number(x.failures) + 1;
      const until = addDaysIso(istDay(now), backoffDays(n));
      await tx.execute(sql`update harness_schedules set consecutive_failures = ${n}, backoff_until = ${until}::date,
        status = ${n >= MAX_CONSECUTIVE_FAILURES ? "paused" : "active"}, pause_reason = ${n >= MAX_CONSECUTIVE_FAILURES ? "too_many_failures" : null}, updated_at = now() where id = ${x.schedule_id}::uuid`);
    }
    await notifyOwner(tx as unknown as DB, x, completed, summary, status);
  });
  return true;
}

export type StepSummary = { title: string; state: string; headline: string };
export type RunSummary = { steps: StepSummary[]; headline: string };

const attentionTotal = (output: unknown): number | null => {
  const o = output as { ok?: boolean; lists?: { total: number | null }[] } | null;
  if (!o || o.ok !== true || !Array.isArray(o.lists)) return null;
  return o.lists.reduce((n, l) => n + (typeof l.total === "number" ? l.total : 0), 0);
};

/** Code-built, bounded lines from the stored step outcomes. No model text, no names, no student rows: the tools only ever return counts and rates. */
export async function summarise(db: DB, runId: string, template: TemplateId): Promise<RunSummary> {
  const r = await rows<{ idx: number; state: string; outcome: unknown; plan_title: string | null }>(db, sql`select s.idx, s.state, s.outcome, (r.plan -> s.idx ->> 'title') as plan_title
    from harness_steps s join harness_runs r on r.id = s.run_id where s.run_id = ${runId} order by s.idx`);
  const steps: StepSummary[] = r.map((x) => {
    const out = x.outcome ? (fromJson<{ output?: unknown }>(x.outcome).output ?? null) : null;
    const failedTool = out && typeof out === "object" && (out as { ok?: boolean }).ok === false;
    const total = attentionTotal(out);
    const headline = x.state !== "done" ? "Did not run" : failedTool ? "Not available to you" : total !== null ? `${total} item${total === 1 ? "" : "s"} waiting` : "Done";
    return { title: (x.plan_title ?? "Step").slice(0, 80), state: x.state, headline };
  });
  const done = steps.filter((s) => s.state === "done").length;
  return { steps, headline: `${TEMPLATE_INFO[template].label}: ${done} of ${steps.length} steps done` };
}

async function notifyOwner(tx: DB, x: OpenRow, completed: boolean, summary: RunSummary, status: string): Promise<void> {
  const claim = await rows<{ id: string }>(tx, sql`update harness_schedule_runs set notified_at = now() where id = ${x.id}::uuid and notified_at is null returning id`);
  if (!claim.length) return;
  const owner = await rows<{ role: string; branch_id: string | null }>(tx, sql`select u.role::text as role, coalesce((select ub.branch_id from user_branches ub where ub.user_id = u.id order by ub.branch_id limit 1), (select b.id from branches b order by b.created_at limit 1)) as branch_id
    from users u where u.id = ${x.owner_id}::uuid and u.active and u.deleted_at is null`);
  if (!owner.length || !owner[0].branch_id) return;
  const lines = summary.steps.filter((s) => s.state === "done").map((s) => `${s.title}: ${s.headline}`);
  const title = completed ? `${x.name} is ready` : `${x.name} could not finish`;
  const body = (completed ? [summary.headline, ...lines] : [`It stopped (${status.replace(/_/g, " ")}). Open Scheduled tasks to see what happened.`]).join("\n").slice(0, 1500);
  const ev = await rows<{ id: string }>(tx, sql`insert into notification_events (kind, branch_id, starts_on, title, body, created_by, created_by_name)
    values ('harness_schedule', ${owner[0].branch_id}::uuid, ${x.slot}::date, ${title.slice(0, 160)}, ${body}, ${x.owner_id}::uuid, 'Scheduler') returning id`);
  await tx.execute(sql`insert into notification_recipients (event_id, role, user_id, student_id, branch_id)
    values (${ev[0].id}::uuid, ${owner[0].role === "teacher" ? "teacher" : "admin"}::notification_role, ${x.owner_id}::uuid, null, ${owner[0].branch_id}::uuid) on conflict do nothing`);
}

// ---------------------------------------------------------------------------------------------
// run-on-next-login fallback
// ---------------------------------------------------------------------------------------------
const lastLoginCheck = new Map<string, number>();
export const _resetLoginThrottle = () => lastLoginCheck.clear();
const LOGIN_CHECK_GAP_MS = 10 * 60_000;

/**
 * Fallback for a missed daily tick: when a person who owns an active schedule opens the app, their own due schedules fire. Same code path as the tick,
 * restricted to that owner, throttled to once per ten minutes per owner on this instance, and a no-op when the harness is off.
 */
export async function catchUpOnLogin(db: DB, deps: Deps, ownerId: string, o: TickOptions & { clock?: () => number } = {}): Promise<TickReport | null> {
  if (!harnessEnabled()) return null;
  const clock = o.clock ?? Date.now;
  const prev = lastLoginCheck.get(ownerId);
  if (prev !== undefined && clock() - prev < LOGIN_CHECK_GAP_MS) return null;
  lastLoginCheck.set(ownerId, clock());
  if (lastLoginCheck.size > 500) lastLoginCheck.clear();
  const mine = await rows<{ n: number }>(db, sql`select count(*)::int as n from harness_schedules where owner_id = ${ownerId}::uuid and status = 'active'`);
  const open = await rows<{ n: number }>(db, sql`select count(*)::int as n from harness_schedule_runs sr join harness_schedules s on s.id = sr.schedule_id where s.owner_id = ${ownerId}::uuid and sr.state = 'started'`);
  if (!Number(mine[0].n) && !Number(open[0].n)) return null;
  return runDueSchedules(db, deps, { ...o, ownerId, budgetMs: o.budgetMs ?? 20_000 });
}

export { describeRule };
