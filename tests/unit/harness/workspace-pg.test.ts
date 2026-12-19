/**
 * WP-09 on a REAL Postgres 17: the demo executor drives a skill through the WP-02 engine, the poll returns the events, and the
 * workspace reducer folds them. Covers confirm (fresh authority at write time), role limits, cancel and the kill switch.
 * Runs only when TEST_PG_URL points at a server where a scratch database may be created.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/db/schema";
import type { DB } from "@/db";
import { migrations } from "@/db/migrations.generated";
import { seed, DEMO_IDS } from "@/db/seed";
import { advance, cancelRun, dbAuthorityLoader, pollRuns, resumeRun, setGate, startRun, type Deps } from "@/server/harness/runtime";
import { _resetPollThrottle } from "@/server/harness/runtime/poll";
import { approvalId, demoExecutor, demoExecutorEnabled, savePreview } from "@/server/harness/workspace/demo-executor";
import { listRecentRuns, readGate } from "@/server/harness/workspace/queries";
import { canViewRun } from "@/server/harness/workspace/access";
import type { StepExecutor } from "@/server/harness/runtime";
import { applyEvents, emptyRun, toEnvelope, type RunView } from "@/components/harness/workspace/reducer";
import { compileSkill, parseValues, skillById } from "@/components/harness/workspace/skills";

const url = process.env.TEST_PG_URL;
const OWNER = DEMO_IDS.owner;
const TEACHER = DEMO_IDS.teacherMath;

describe.skipIf(!url)("WP-09 workspace on real Postgres", () => {
  let admin: ReturnType<typeof postgres>;
  let client: ReturnType<typeof postgres>;
  let dbName = "";
  let db: DB;
  let deps: Deps;

  beforeAll(async () => {
    process.env.HARNESS_DEMO_DELAY_MS = "0";
    admin = postgres(url!, { max: 1, onnotice: () => {} });
    dbName = `gc_h09_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    await admin.unsafe(`create database ${dbName}`);
    const u = new URL(url!);
    u.pathname = `/${dbName}`;
    client = postgres(u.toString(), { max: 8, prepare: false, onnotice: () => {} });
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
    await client`update users set active = true`;
    await client`delete from harness_runs`;
  });

  const launch = async (actor: string, skillId: string, raw: Record<string, unknown> = {}) => {
    const skill = skillById(skillId)!;
    const p = parseValues(skill, raw);
    if (!p.ok) throw new Error("bad form");
    const r = await startRun(db, deps, actor, compileSkill(skill, p.values));
    if (!r.ok) throw new Error(`start: ${r.reason}`);
    return r.runId;
  };
  const view = async (actor: string, runId: string, from: RunView = emptyRun(runId)): Promise<RunView> => {
    _resetPollThrottle();
    const r = await pollRuns(db, deps.loader, actor, [{ runId, afterSeq: from.lastSeq }]);
    if (!r.ok) throw new Error("denied");
    return applyEvents(from, (r.runs[0]?.events ?? []).map((e) => toEnvelope(runId, e)));
  };
  /** What the browser does: advance until the run stops, or needs a person. */
  const drive = async (actor: string, runId: string) => {
    for (let i = 0; i < 10; i++) {
      const row = (await client`select status from harness_runs where id = ${runId}`)[0].status as string;
      if (row === "paused") await resumeRun(db, deps, actor, runId);
      else if (row !== "queued" && row !== "running") return row;
      await advance(db, deps, actor, runId);
    }
    return (await client`select status from harness_runs where id = ${runId}`)[0].status as string;
  };

  it("owner: weekly test runs, stops at Confirm with the exact preview, Confirm finishes it (events fold cleanly)", async () => {
    const id = await launch(OWNER, "weekly_test", { questions: "12", subject: "english" });
    expect(await drive(OWNER, id)).toBe("awaiting_input");
    let v = await view(OWNER, id);
    expect(v.steps.map((s) => s.state)).toEqual(["done", "done", "done", "waiting"]);
    const pid = v.confirm!.pendingId;
    expect(pid).toMatch(/^ap_[0-9a-f]{40}\.[0-9a-f]{10}$/);
    // H9-04: typed changes carried by the event itself, not parsed out of message text.
    expect(v.confirm?.changes).toEqual(savePreview({ subject: "english", questions: 12 }));
    expect(v.confirm?.changes.map((c) => c.label)).toEqual(["Simulation", "Would create draft test", "Questions", "Visible to students", "Existing tests"]);
    expect(v.broken).toBe(false);
    expect(v.ignored).toBe(0);
    // Nothing is written until Confirm: no result yet, and an unconfirmed advance only asks again.
    expect(v.terminal).toBeNull();

    expect((await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: pid })).ok).toBe(true);
    expect(await drive(OWNER, id)).toBe("completed");
    v = await view(OWNER, id, v);
    expect(v.confirm).toBeNull();
    expect(v.steps.every((s) => s.state === "done")).toBe(true);
    expect(v.terminal?.kind).toBe("completed");
    expect(v.messages.some((m) => m.text.startsWith("Simulated: a draft test with 12 questions"))).toBe(true);
  });

  const pendingOf = async (id: string) => ((await client`select pending from harness_runs where id = ${id}`)[0].pending as { pendingId: string; expiresAt: string }).pendingId;
  const statusOf = async (id: string) => (await client`select status, stop_reason from harness_runs where id = ${id}`)[0] as { status: string; stop_reason: string | null };
  const saved = async (id: string) => (await view(OWNER, id)).messages.some((m) => m.text.startsWith("Simulated"));

  it("H9-03: a wrong, missing or bodyless confirm is refused with no state change; the right one still works after", async () => {
    const id = await launch(OWNER, "weekly_test");
    await drive(OWNER, id);
    const pid = await pendingOf(id);
    for (const bad of [undefined, {}, { confirm: true }, { confirm: true, pendingId: "something-else" }, { confirm: false, pendingId: pid }, { pendingId: pid }]) {
      const r = await resumeRun(db, deps, OWNER, id, bad as never);
      expect(r).toMatchObject({ ok: false, reason: "invalid_answer" });
    }
    expect((await statusOf(id)).status).toBe("awaiting_input");
    expect(await saved(id)).toBe(false);
    expect((await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: pid })).ok).toBe(true);
    expect(await drive(OWNER, id)).toBe("completed");
  });

  it("H9-02: the approval id is bound to the run and the exact changes, so it differs per run and per content", async () => {
    const a = await launch(OWNER, "weekly_test", { subject: "english" });
    const b = await launch(OWNER, "weekly_test", { subject: "english" });
    await drive(OWNER, a);
    await drive(OWNER, b);
    const [pa, pb] = [await pendingOf(a), await pendingOf(b)];
    expect(pa).not.toBe(pb);
    // A confirm minted for run A cannot approve run B.
    expect(await resumeRun(db, deps, OWNER, b, { confirm: true, pendingId: pa })).toMatchObject({ ok: false, reason: "invalid_answer" });
    expect(approvalId("r", 3, savePreview({ subject: "maths" }))).not.toBe(approvalId("r", 3, savePreview({ subject: "english" })));
  });

  it("H9-03: an expired approval cannot be confirmed and the run is ended; an overdue one is retired on the next start", async () => {
    const id = await launch(OWNER, "weekly_test");
    await drive(OWNER, id);
    const pid = await pendingOf(id);
    await client`update harness_runs set pending = jsonb_set(pending, '{expiresAt}', to_jsonb('2000-01-01T00:00:00.000Z'::text)) where id = ${id}`;
    expect(await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: pid })).toMatchObject({ ok: false, reason: "expired" });
    expect(await statusOf(id)).toMatchObject({ status: "deadline", stop_reason: "approval_expired" });
    expect(await saved(id)).toBe(false);
    // H9-10: overdue waits are retired when a new run starts, so they stop holding the active-run cap.
    const w = await launch(OWNER, "weekly_test");
    await drive(OWNER, w);
    await client`update harness_runs set pending = jsonb_set(pending, '{expiresAt}', to_jsonb('2000-01-01T00:00:00.000Z'::text)) where id = ${w}`;
    await launch(OWNER, "needs_attention");
    expect(await statusOf(w)).toMatchObject({ status: "deadline", stop_reason: "approval_expired" });
    const over = await launch(OWNER, "needs_attention");
    await client`update harness_runs set deadline_at = now() - interval '1 minute' where id = ${over}`;
    await launch(OWNER, "needs_attention");
    expect(await statusOf(over)).toMatchObject({ status: "deadline", stop_reason: "wall_clock" });
  });

  it("H9-03: an accepted confirm that expires before it is claimed ends the run without writing", async () => {
    const id = await launch(OWNER, "weekly_test");
    await drive(OWNER, id);
    const pid = await pendingOf(id);
    expect((await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: pid })).ok).toBe(true);
    await client`update harness_runs set pending = jsonb_set(pending, '{expiresAt}', to_jsonb('2000-01-01T00:00:00.000Z'::text)) where id = ${id}`;
    await advance(db, deps, OWNER, id);
    expect(await statusOf(id)).toMatchObject({ status: "deadline", stop_reason: "approval_expired" });
    expect(await saved(id)).toBe(false);
  });

  it("H9-03: confirm is single use and idempotent: a second confirm after acceptance does not run the write twice", async () => {
    const id = await launch(OWNER, "weekly_test");
    await drive(OWNER, id);
    const pid = await pendingOf(id);
    await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: pid });
    await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: pid }).catch(() => null);
    expect(await drive(OWNER, id)).toBe("completed");
    const v = await view(OWNER, id);
    expect(v.messages.filter((m) => m.text.startsWith("Simulated")).length).toBe(1);
  });

  it("Confirm re-checks authority at write time: a role lost between the card and the click saves nothing", async () => {
    const id = await launch(OWNER, "weekly_test");
    await drive(OWNER, id);
    const pid = await pendingOf(id);
    await client`update users set active = false where id = ${OWNER}`;
    const r = await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: pid });
    expect(r.ok).toBe(false);
    await client`update users set active = true where id = ${OWNER}`;
    expect(await saved(id)).toBe(false);
  });

  it("H9-07: a domain permission lost after the confirm but before the effect stops the write (guarded boundary re-checks perm)", async () => {
    const id = await launch(OWNER, "weekly_test");
    await drive(OWNER, id);
    const pid = await pendingOf(id);
    expect((await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: pid })).ok).toBe(true);
    // The owner is demoted to a role that keeps the assistant but not the test permission.
    const before = (await client`select role from users where id = ${OWNER}`)[0].role as string;
    await client`update users set role = 'student' where id = ${OWNER}`;
    try {
      await advance(db, deps, OWNER, id).catch(() => null);
    } finally {
      await client`update users set role = ${before} where id = ${OWNER}`;
    }
    expect(await saved(id)).toBe(false);
    expect((await statusOf(id)).status).not.toBe("completed");
  });

  it("H9-07: a custom executor's db effect carrying a perm is refused when that perm is gone, without running apply", async () => {
    let applied = false;
    const exec: StepExecutor = async (ctx) => {
      await ctx.effect({ kind: "db", key: "w", perm: "fees.view", apply: async () => { applied = true; return 1; } });
      return { status: "ok", output: {} } as never;
    };
    const d2: Deps = { loader: deps.loader, executor: exec };
    const r = await startRun(db, d2, TEACHER, { actor: { purpose: "skill:weekly_test", inputRefs: [] }, plan: [{ id: "x", name: "x", title: "X" }] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    await advance(db, d2, TEACHER, r.runId).catch(() => null);
    expect(applied).toBe(false);
  });

  it("H9-06: AI_AGENT_DISABLED blocks start and resume, is shown by the gate reader, and cancel still works", async () => {
    const id = await launch(OWNER, "weekly_test");
    await drive(OWNER, id);
    const pid = await pendingOf(id);
    process.env.AI_AGENT_DISABLED = "1";
    try {
      expect(await readGate(db)).toMatchObject({ engaged: true });
      await expect(launch(OWNER, "needs_attention")).rejects.toThrow(/gate/);
      expect(await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: pid })).toMatchObject({ ok: false, reason: "gate" });
      expect((await cancelRun(db, deps, OWNER, id)).ok).toBe(true);
    } finally {
      delete process.env.AI_AGENT_DISABLED;
    }
    expect((await statusOf(id)).status).toBe("cancelled");
    expect(await saved(id)).toBe(false);
  });

  it("H9-09: the kill switch racing an advance never lets a step finish after the gate engages (repeated)", async () => {
    for (let i = 0; i < 6; i++) {
      const id = await launch(OWNER, "needs_attention");
      await Promise.all([advance(db, deps, OWNER, id).catch(() => null), setGate(db, deps.loader, OWNER, true, "race")]);
      const st = await statusOf(id);
      expect(["killed", "queued", "running", "paused", "completed"]).toContain(st.status);
      // After the gate is on, nothing may move this run forward any more.
      const before = await client`select count(*)::int as n from harness_events where run_id = ${id}`;
      await advance(db, deps, OWNER, id).catch(() => null);
      const after = await client`select count(*)::int as n from harness_events where run_id = ${id}`;
      if (st.status !== "completed") expect(after[0].n).toBe(before[0].n);
      await setGate(db, deps.loader, OWNER, false, "race over");
    }
  });

  it("teacher: a hand-built fee plan is denied by the step itself, not just hidden in the UI", async () => {
    const sneaky = await startRun(db, deps, TEACHER, { actor: { purpose: "skill:fee_attendance_report", inputRefs: [] }, plan: [{ id: "fees", name: "demo.fee_attendance_report.fees", title: "Add up fees" }] });
    expect(sneaky.ok).toBe(true);
    if (!sneaky.ok) return;
    expect(await drive(TEACHER, sneaky.runId)).toBe("denied");
    const v = await view(TEACHER, sneaky.runId);
    expect(v.messages).toEqual([]);
    expect(v.steps[0].state).toBe("stopped");
  });

  it("owner reads: fee report and needs-attention complete with a result", async () => {
    for (const sk of ["fee_attendance_report", "needs_attention"]) {
      const id = await launch(OWNER, sk);
      expect(await drive(OWNER, id)).toBe("completed");
      const v = await view(OWNER, id);
      expect(v.terminal?.kind).toBe("completed");
      expect(v.messages.length).toBeGreaterThan(0);
      expect(v.confirm).toBeNull();
    }
  });

  it("H9-18: the report scope runs and summarises only the selected steps", async () => {
    const id = await launch(OWNER, "fee_attendance_report", { scope: "fees" });
    expect(await drive(OWNER, id)).toBe("completed");
    const v = await view(OWNER, id);
    expect(v.steps.map((s) => s.id)).toEqual(["fees", "report"]);
    const text = v.messages.map((m) => m.text).join(" ");
    expect(text).toContain("Fees");
    expect(text).not.toContain("Attendance:");
    expect(text).not.toContain("absences");
  });

  it("cancel stops a run at the card and leaves nothing saved; a confirm after cancel is refused", async () => {
    const id = await launch(OWNER, "weekly_test");
    await drive(OWNER, id);
    const pid = await pendingOf(id);
    expect((await cancelRun(db, deps, OWNER, id)).ok).toBe(true);
    const v = await view(OWNER, id);
    expect(v.terminal?.kind).toBe("cancelled");
    expect(v.confirm).toBeNull();
    expect(await saved(id)).toBe(false);
    expect((await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: pid })).ok).toBe(false);
  });

  it("kill switch: start is refused, a live run is stopped, and the gate is readable for the banner", async () => {
    const id = await launch(OWNER, "weekly_test");
    await drive(OWNER, id);
    const pid = await pendingOf(id);
    expect((await setGate(db, deps.loader, OWNER, true, "test")).ok).toBe(true);
    expect(await readGate(db)).toEqual({ engaged: true, reason: "test" });
    await expect(launch(OWNER, "needs_attention")).rejects.toThrow(/gate/);
    const v = await view(OWNER, id);
    expect(v.terminal?.kind).toBe("failed");
    expect(v.confirm).toBeNull();
    const list = await listRecentRuns(db, OWNER, "super_admin");
    expect(list[0]).toMatchObject({ runId: id, status: "killed", stopReason: "kill_switch" });
    expect((await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: pid })).ok).toBe(false);
  });

  it("H9-08: poll and list hide runs of a skill the caller's role may no longer use", async () => {
    const id = await launch(OWNER, "fee_attendance_report");
    await drive(OWNER, id);
    // Same account, but now only a teacher: the fee run must disappear from both views.
    const teacherLike = (await client`select role from users where id = ${OWNER}`)[0].role as string;
    await client`update users set role = 'teacher' where id = ${OWNER}`;
    try {
      _resetPollThrottle();
      const r = await pollRuns(db, deps.loader, OWNER, [{ runId: id, afterSeq: 0 }], { canView: canViewRun });
      expect(r.ok && r.runs.length).toBe(0);
      expect((await listRecentRuns(db, OWNER, "teacher")).map((x) => x.runId)).not.toContain(id);
    } finally {
      await client`update users set role = ${teacherLike} where id = ${OWNER}`;
    }
    _resetPollThrottle();
    const ok = await pollRuns(db, deps.loader, OWNER, [{ runId: id, afterSeq: 0 }], { canView: canViewRun });
    expect(ok.ok && ok.runs.length).toBe(1);
  });

  it("H9-21: runs waiting for approval stay in the list even when more than the page limit of newer runs exist", async () => {
    const w = await launch(OWNER, "weekly_test");
    await drive(OWNER, w);
    for (let i = 0; i < 4; i++) {
      const r = await launch(OWNER, "needs_attention");
      await drive(OWNER, r);
    }
    const list = await listRecentRuns(db, OWNER, "super_admin", 2);
    expect(list.map((x) => x.runId)).toContain(w);
  });

  it("H9-17: duplicate step ids are rejected at start", async () => {
    const r = await startRun(db, deps, OWNER, { actor: { purpose: "skill:needs_attention", inputRefs: [] }, plan: [{ id: "a", name: "demo.needs_attention.scan", title: "A" }, { id: "a", name: "demo.needs_attention.scan", title: "B" }] });
    expect(r).toMatchObject({ ok: false, reason: "invalid" });
  });

  it("the recent-runs list is the caller's own only", async () => {
    await launch(OWNER, "needs_attention");
    await launch(TEACHER, "weekly_test");
    expect((await listRecentRuns(db, TEACHER, "teacher")).map((r) => r.purpose)).toEqual(["skill:weekly_test"]);
    expect((await listRecentRuns(db, OWNER, "super_admin")).map((r) => r.purpose)).toEqual(["skill:needs_attention"]);
  });

  it("H9-05: the demo executor is simulation only: its save writes no rows", async () => {
    const before = await client`select (select count(*) from users)::int as u, (select count(*) from tests)::int as t`.catch(() => null);
    const id = await launch(OWNER, "weekly_test");
    await drive(OWNER, id);
    await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: await pendingOf(id) });
    await drive(OWNER, id);
    const after = await client`select (select count(*) from users)::int as u, (select count(*) from tests)::int as t`.catch(() => null);
    expect(after).toEqual(before);
    expect(demoExecutorEnabled({})).toBe(false);
  });
});
