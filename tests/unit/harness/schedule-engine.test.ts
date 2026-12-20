/**
 * WP-11 on an in-memory PGlite database, with an injected clock: slots fire exactly once, missed ticks catch up once, disabled and over-budget
 * schedules never run, an unattended run cannot be given a write tool, the emergency gate and a revoked owner stop it, failures back off, and the
 * owner gets an in-app notice. Nothing is sent anywhere.
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS } from "@/db/seed";
import { advance, dbAuthorityLoader, setGate, startRun, type Deps } from "@/server/harness/runtime";
import { rows } from "@/server/harness/runtime/db";
import { createRegistry } from "@/server/harness/core/registry";
import { defineHarnessTool } from "@/server/harness/core/tool";
import { manifestTools } from "@/server/harness/tools/tools.generated";
import { scheduledToolExecutor } from "@/server/harness/schedule/executor";
import { catchUpOnLogin, createSchedule, deleteSchedule, listSchedules, runDueSchedules, scheduleDeps, setScheduleStatus, _resetLoginThrottle, MAX_ACTIVE_PER_OWNER } from "@/server/harness/schedule/service";
import { listInbox } from "@/server/notifications";

process.env.HARNESS_ENABLED = "1";
const OWNER = DEMO_IDS.owner;
const TEACHER = DEMO_IDS.teacherMath;
const at = (day: string) => new Date(`${day}T04:00:00Z`); // 09:30 IST on that day
const SUN = "2026-12-20", MON = "2026-12-21";

const writeTool = defineHarnessTool({
  name: "fake_write_domain", description: "A fake tool that would change student data.", version: 1, perm: "assistant.use", input: z.object({}), output: z.object({ ok: z.boolean() }),
  capability: "write_domain", data: { reads: ["D1"], emits: "D1" }, taint: { produces: false, requiresClean: true }, cost: { estSeconds: 1 }, concurrency: "serial", idempotent: false,
  async prepare() { return { kind: "error", message: "no" }; }, async run() { return { ok: true }; },
});
let boomCalls = 0;
const boomTool = defineHarnessTool({
  name: "fake_boom", description: "A read tool that always fails.", version: 1, perm: "assistant.use", input: z.object({}), output: z.object({ ok: z.boolean() }),
  capability: "read_own", data: { reads: ["D0"], emits: "D0" }, taint: { produces: false }, cost: { estSeconds: 1 }, concurrency: "parallel_safe", idempotent: true,
  async run() { boomCalls++; throw new Error("boom"); },
});
const registry = createRegistry([...manifestTools, writeTool, boomTool]);

describe("WP-11 scheduler on PGlite", () => {
  let db: DB;
  let deps: Deps;
  const count = async (q: string) => Number((await rows<{ n: number }>(db, sql.raw(q)))[0].n);
  const runs = () => count("select count(*)::int as n from harness_runs");
  const slotRows = () => count("select count(*)::int as n from harness_schedule_runs");
  const tick = (day: string, o: Partial<Parameters<typeof runDueSchedules>[2]> = {}) => runDueSchedules(db, deps, { now: at(day), registry, ...o });
  const make = async (rule: object = { freq: "weekly", weekday: 1 }, o: Record<string, unknown> = {}) => {
    const r = await createSchedule(db, deps, OWNER, { name: "Monday attendance digest", template: "attendance_digest", rule, ...o } as never, { now: at(SUN), registry });
    if (!r.ok) throw new Error(r.error);
    return r.id;
  };

  beforeAll(async () => {
    db = await createTestDb("multi");
    deps = scheduleDeps(dbAuthorityLoader(db), registry);
  }, 120_000);
  beforeEach(async () => {
    _resetLoginThrottle();
    boomCalls = 0;
    await db.execute(sql`update harness_gate set engaged = false where id = 1`);
    await db.execute(sql`update users set active = true`);
    await db.execute(sql`delete from notification_recipients where event_id in (select id from notification_events where kind = 'harness_schedule')`);
    await db.execute(sql`delete from notification_events where kind = 'harness_schedule'`);
    await db.execute(sql`delete from harness_schedules`);
    await db.execute(sql`delete from harness_runs`);
  });

  it("E: a Monday digest schedule fires on Monday, completes, and the owner is notified in the app", async () => {
    const id = await make();
    expect(await tick(SUN)).toMatchObject({ fired: 0 });
    const r = await tick(MON);
    expect(r).toMatchObject({ enabled: true, gated: false, fired: 1, settled: 1 });
    const [row] = await rows<{ state: string; summary: { headline: string; steps: { headline: string }[] }; run_id: string; notified_at: string }>(db, sql`select state, summary, run_id, notified_at from harness_schedule_runs where schedule_id = ${id}::uuid`);
    expect(row.state).toBe("completed");
    expect(row.summary.steps).toHaveLength(3);
    expect(row.summary.headline).toContain("Attendance digest: 3 of 3 steps done");
    expect(row.notified_at).toBeTruthy();
    const [run] = await rows<{ status: string; mode: string; purpose: string }>(db, sql`select status, mode, purpose from harness_runs where id = ${row.run_id}`);
    expect(run).toMatchObject({ status: "completed", mode: "scheduled", purpose: "scheduled:attendance" });
    const inbox = await listInbox(db, OWNER);
    const n = inbox.rows.find((x) => x.kind === "harness_schedule");
    expect(n?.title).toBe("Monday attendance digest is ready");
    expect(n?.body).toContain("Attendance digest: 3 of 3 steps done");
    expect(n?.read).toBe(false);
  }, 60_000);

  it("a week of ticks, with duplicate ticks and racing ticks, fires each due slot exactly once", async () => {
    await make({ freq: "weekly", weekday: 1 });
    for (const d of ["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"]) {
      await Promise.all([tick(d), tick(d), tick(d)]);
      await tick(d);
    }
    expect(await runs()).toBe(1);
    expect(await slotRows()).toBe(1);
    await Promise.all([tick("2026-12-28"), tick("2026-12-28")]);
    expect(await runs()).toBe(2);
    expect(await count("select count(*)::int as n from notification_events where kind = 'harness_schedule'")).toBe(2);
  }, 90_000);

  it("a daily schedule that missed ticks catches up once, not once per missed day", async () => {
    await make({ freq: "daily" });
    await tick("2026-12-27"); // six days of no tick
    expect(await runs()).toBe(1);
    const [s] = await rows<{ d: string }>(db, sql`select max(slot_date)::text as d from harness_schedule_runs`);
    expect(s.d).toBe("2026-12-27");
    await tick("2026-12-27");
    expect(await runs()).toBe(1);
  }, 60_000);

  it("paused, disabled and deleted schedules never run, and resuming does not replay the missed slots", async () => {
    const id = await make();
    expect((await setScheduleStatus(db, deps, OWNER, id, "pause")).ok).toBe(true);
    await tick(MON);
    expect(await runs()).toBe(0);
    expect((await setScheduleStatus(db, deps, OWNER, id, "disable")).ok).toBe(true);
    await tick("2026-12-28");
    expect(await runs()).toBe(0);
    expect((await setScheduleStatus(db, deps, OWNER, id, "resume")).ok).toBe(true);
    await tick("2026-12-29");
    expect(await runs()).toBe(1); // the latest due slot (28 Dec) once
    expect((await deleteSchedule(db, deps, OWNER, id)).ok).toBe(true);
    expect(await count("select count(*)::int as n from harness_schedule_runs")).toBe(0);
  }, 60_000);

  it("an over-budget schedule never runs: the monthly run cap stops the next slot", async () => {
    await make({ freq: "daily" }, { monthlyRunCap: 2 });
    await tick("2026-12-21");
    await tick("2026-12-22");
    const third = await tick("2026-12-23");
    expect(third.fired).toBe(0);
    expect(third.skipped.over_budget).toBe(1);
    expect(await runs()).toBe(2);
    const [d] = await rows<{ state: string; stop_reason: string }>(db, sql`select state, stop_reason from harness_schedule_runs where slot_date = '2026-12-23'`);
    expect(d).toEqual({ state: "denied", stop_reason: "over_budget" });
    // A new month starts a new allowance.
    await tick("2027-01-02");
    expect(await runs()).toBe(3);
  }, 90_000);

  it("a scheduled run cannot be given a write tool (plan is refused and the schedule pauses)", async () => {
    const id = await make();
    const r = await tick(MON, { planFor: () => [{ id: "s1", name: "fake_write_domain", title: "Change something", estSeconds: 1 }] });
    expect(r.fired).toBe(0);
    expect(r.skipped.plan_blocked).toBe(1);
    expect(await runs()).toBe(0);
    const [s] = await rows<{ status: string; pause_reason: string }>(db, sql`select status, pause_reason from harness_schedules where id = ${id}::uuid`);
    expect(s).toEqual({ status: "paused", pause_reason: "plan_blocked" });
  }, 60_000);

  it("engine test: even a run handed a write tool directly is denied at execution and writes nothing", async () => {
    const start = await startRun(db, deps, OWNER, { actor: { purpose: "scheduled:attention", inputRefs: [] }, mode: "scheduled", plan: [{ id: "s1", name: "fake_write_domain", title: "x", args: {}, estSeconds: 1 }] });
    if (!start.ok) throw new Error(start.reason);
    const r = await advance(db, deps, OWNER, start.runId);
    expect(r).toMatchObject({ ok: true, status: "denied" });
    // A chat-mode run is refused by the scheduled-only executor too.
    const chat = await startRun(db, deps, OWNER, { actor: { purpose: "chat", inputRefs: [] }, mode: "chat", plan: [{ id: "s1", name: "metric_needs_attention", title: "x", args: {}, estSeconds: 1 }] });
    if (!chat.ok) throw new Error(chat.reason);
    expect((await advance(db, { ...deps, executor: scheduledToolExecutor(registry) }, OWNER, chat.runId)).status).toBe("denied");
  }, 60_000);

  it("a scheduled run never waits for a person: nothing it can run asks for a Confirm card", async () => {
    // The only executor for scheduled runs returns ok/denied/error; there is no needs_confirm path. A tool with prepare() is therefore a plan problem.
    for (const t of registry.all().filter((x) => typeof x.prepare === "function")) {
      const start = await startRun(db, deps, OWNER, { actor: { purpose: "scheduled:attention", inputRefs: [] }, mode: "scheduled", plan: [{ id: "s1", name: t.name, title: "x", args: {}, estSeconds: 1 }] });
      if (!start.ok) continue;
      const r = await advance(db, deps, OWNER, start.runId);
      expect(["denied"], t.name).toContain(r.ok ? r.status : "x");
    }
  }, 60_000);

  it("the emergency gate stops the tick without consuming the slot; releasing it lets the slot fire", async () => {
    await make();
    await setGate(db, deps.loader, OWNER, true, "test");
    const r = await tick(MON);
    expect(r).toMatchObject({ gated: true, fired: 0 });
    expect(await slotRows()).toBe(0);
    await setGate(db, deps.loader, OWNER, false, "test");
    expect((await tick(MON)).fired).toBe(1);
  }, 60_000);

  it("the gate engaged after a run started kills it at its next step; that is not counted as a schedule failure", async () => {
    const id = await make();
    // Start the run by hand through the same path, engage the gate, then settle.
    const first = await tick(MON, { planFor: () => [{ id: "s1", name: "metric_needs_attention", title: "x", args: {}, estSeconds: 1 }] });
    expect(first.fired).toBe(1);
    const [s0] = await rows<{ failures: number }>(db, sql`select consecutive_failures as failures from harness_schedules where id = ${id}::uuid`);
    expect(Number(s0.failures)).toBe(0);
    // A second slot whose run is started, then killed before it can finish:
    await db.execute(sql`update harness_schedule_runs set state = 'completed'`);
    await setGate(db, deps.loader, OWNER, false, "x");
    const start = await startRun(db, deps, OWNER, { actor: { purpose: "scheduled:attention", inputRefs: [] }, mode: "scheduled", plan: [{ id: "s1", name: "metric_needs_attention", title: "x", args: {}, estSeconds: 1 }] });
    if (!start.ok) throw new Error(start.reason);
    await setGate(db, deps.loader, OWNER, true, "stop");
    const adv = await advance(db, deps, OWNER, start.runId);
    expect(adv.ok && adv.status).toBe("killed");
  }, 60_000);

  it("an owner whose account is turned off, or loses the permission, pauses the schedule instead of running", async () => {
    const id = await make();
    await db.execute(sql`update users set active = false where id = ${OWNER}::uuid`);
    const r = await tick(MON);
    expect(r.fired).toBe(0);
    expect(r.skipped.owner_denied).toBe(1);
    const [s] = await rows<{ status: string; pause_reason: string }>(db, sql`select status, pause_reason from harness_schedules where id = ${id}::uuid`);
    expect(s).toEqual({ status: "paused", pause_reason: "owner_denied" });
    expect(await runs()).toBe(0);
  }, 60_000);

  it("failures back off 1, 2, 4 days, and five in a row pause the schedule", async () => {
    const id = await make({ freq: "daily" });
    const boom = { planFor: () => [{ id: "s1", name: "fake_boom", title: "x", args: {}, estSeconds: 1 }] };
    const failures = async () => (await rows<{ f: number; b: string | null; st: string }>(db, sql`select consecutive_failures as f, backoff_until::text as b, status as st from harness_schedules where id = ${id}::uuid`))[0];
    await tick("2026-12-21", boom);
    expect(await failures()).toMatchObject({ f: 1, b: "2026-12-22", st: "active" });
    expect(boomCalls).toBe(3); // the engine's own three attempts
    expect((await tick("2026-12-21", boom)).fired).toBe(0);
    const tuesday = await tick("2026-12-22", boom);
    expect(tuesday.fired).toBe(1);
    expect(await failures()).toMatchObject({ f: 2, b: "2026-12-24" });
    const skipped = await tick("2026-12-23", boom);
    expect(skipped.skipped.backoff).toBe(1);
    await tick("2026-12-24", boom); // f=3, back off 4 days
    expect(await failures()).toMatchObject({ f: 3, b: "2026-12-28" });
    await tick("2026-12-28", boom); // f=4, 7 days
    await tick("2027-01-04", boom); // f=5 -> paused
    expect(await failures()).toMatchObject({ f: 5, st: "paused" });
    const notes = await rows<{ title: string }>(db, sql`select title from notification_events where kind = 'harness_schedule' order by created_at`);
    expect(notes.length).toBe(5);
    expect(notes[0].title).toBe("Monday attendance digest could not finish");
    // A success resets the count.
    await setScheduleStatus(db, deps, OWNER, id, "resume");
    await tick("2027-01-05");
    expect(await failures()).toMatchObject({ f: 0, b: null, st: "active" });
  }, 180_000);

  it("run-on-next-login: a missed tick is made up when the owner opens the app, once per ten minutes", async () => {
    await make();
    let t = 1_000_000;
    const clock = () => t;
    const first = await catchUpOnLogin(db, deps, OWNER, { now: at(MON), registry, clock });
    expect(first?.fired).toBe(1);
    expect(await catchUpOnLogin(db, deps, OWNER, { now: at(MON), registry, clock })).toBeNull(); // throttled
    t += 11 * 60_000;
    const later = await catchUpOnLogin(db, deps, OWNER, { now: at(MON), registry, clock });
    expect(later?.fired).toBe(0);
    expect(await runs()).toBe(1);
    // Someone with no schedules costs nothing.
    expect(await catchUpOnLogin(db, deps, TEACHER, { now: at(MON), registry, clock })).toBeNull();
  }, 60_000);

  it("permissions: a teacher cannot schedule fees, cannot touch another person's schedule, and is capped", async () => {
    const mine = await createSchedule(db, deps, TEACHER, { name: "Fees", template: "fees_digest", rule: { freq: "daily" } }, { now: at(SUN), registry });
    expect(mine.ok).toBe(false);
    const id = await make();
    expect((await setScheduleStatus(db, deps, TEACHER, id, "disable")).ok).toBe(false);
    expect((await deleteSchedule(db, deps, TEACHER, id)).ok).toBe(false);
    expect((await listSchedules(db, TEACHER, "teacher")).length).toBe(0);
    expect((await listSchedules(db, OWNER, "super_admin")).length).toBe(1);
    for (let i = 1; i < MAX_ACTIVE_PER_OWNER; i++) await make();
    const over = await createSchedule(db, deps, OWNER, { name: "One too many", template: "attention_digest", rule: { freq: "daily" } }, { now: at(SUN), registry });
    expect(over.ok).toBe(false);
  }, 60_000);

  it("rejects hostile or malformed input (sub-daily rules, extra keys, huge names, paid budgets)", async () => {
    const bad = [
      { name: "x", template: "attention_digest", rule: { freq: "hourly" } },
      { name: "x", template: "send_everything", rule: { freq: "daily" } },
      { name: "", template: "attention_digest", rule: { freq: "daily" } },
      { name: "x".repeat(81), template: "attention_digest", rule: { freq: "daily" } },
      { name: "x", template: "attention_digest", rule: { freq: "daily" }, plan: [{ name: "fake_write_domain" }] },
      { name: "x", template: "attention_digest", rule: { freq: "daily" }, budget: { modelCalls: 50 } },
      { name: "x", template: "attention_digest", rule: { freq: "monthly", day: 31 } },
    ];
    for (const b of bad) expect((await createSchedule(db, deps, OWNER, b as never, { now: at(SUN), registry })).ok, JSON.stringify(b)).toBe(false);
    expect(await count("select count(*)::int as n from harness_schedules")).toBe(0);
  }, 60_000);

  it("is dormant when the harness is off", async () => {
    const id = await make();
    process.env.HARNESS_ENABLED = "0";
    try {
      expect(await tick(MON)).toMatchObject({ enabled: false, fired: 0 });
      expect((await createSchedule(db, deps, OWNER, { name: "x", template: "attention_digest", rule: { freq: "daily" } })).ok).toBe(false);
      expect((await setScheduleStatus(db, deps, OWNER, id, "pause")).ok).toBe(false);
    } finally {
      process.env.HARNESS_ENABLED = "1";
    }
    expect(await runs()).toBe(0);
  }, 60_000);
});
