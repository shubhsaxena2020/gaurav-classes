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
import { CONFIRM_ID, demoExecutor } from "@/server/harness/workspace/demo-executor";
import { listRecentRuns, readGate } from "@/server/harness/workspace/queries";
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
    expect(v.confirm?.pendingId).toBe(CONFIRM_ID("save"));
    expect(v.confirm?.preview).toEqual(["Create draft test: Weekly English test", "Questions: 12 (mixed difficulty)", "Visible to students: No, it is saved as a draft", "Existing tests: not changed"]);
    expect(v.gap).toBe(false);
    expect(v.ignored).toBe(0);
    // Nothing is written until Confirm: no result yet, and an unconfirmed advance only asks again.
    expect(v.terminal).toBeNull();

    expect((await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: CONFIRM_ID("save") })).ok).toBe(true);
    expect(await drive(OWNER, id)).toBe("completed");
    v = await view(OWNER, id, v);
    expect(v.confirm).toBeNull();
    expect(v.steps.every((s) => s.state === "done")).toBe(true);
    expect(v.terminal?.kind).toBe("completed");
    expect(v.messages.some((m) => m.text.startsWith("Saved the draft test with 12 questions"))).toBe(true);
  });

  it("a wrong or missing pendingId does not save", async () => {
    const id = await launch(OWNER, "weekly_test");
    await drive(OWNER, id);
    await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: "something-else" });
    await drive(OWNER, id);
    const v = await view(OWNER, id);
    expect(v.terminal?.kind).toBe("failed");
    expect(v.messages.some((m) => m.text.startsWith("Saved"))).toBe(false);
  });

  it("Confirm re-checks authority at write time: a role lost between the card and the click saves nothing", async () => {
    const id = await launch(OWNER, "weekly_test");
    await drive(OWNER, id);
    await client`update users set active = false where id = ${OWNER}`;
    const r = await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: CONFIRM_ID("save") });
    expect(r.ok).toBe(false);
    await client`update users set active = true where id = ${OWNER}`;
    const v = await view(OWNER, id);
    expect(v.messages.some((m) => m.text.startsWith("Saved"))).toBe(false);
  });

  it("teacher: a hand-built fee plan is denied by the step itself, not just hidden in the UI", async () => {
    const id = await launch(TEACHER, "weekly_test"); // allowed
    expect(id).toMatch(/^run_/);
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

  it("cancel stops a run at the card and leaves nothing saved", async () => {
    const id = await launch(OWNER, "weekly_test");
    await drive(OWNER, id);
    expect((await cancelRun(db, deps, OWNER, id)).ok).toBe(true);
    const v = await view(OWNER, id);
    expect(v.terminal?.kind).toBe("cancelled");
    expect(v.confirm).toBeNull();
    expect(v.messages.some((m) => m.text.startsWith("Saved"))).toBe(false);
  });

  it("kill switch: start is refused, a live run is stopped, and the gate is readable for the banner", async () => {
    const id = await launch(OWNER, "weekly_test");
    await drive(OWNER, id);
    expect((await setGate(db, deps.loader, OWNER, true, "test")).ok).toBe(true);
    expect(await readGate(db)).toEqual({ engaged: true, reason: "test" });
    await expect(launch(OWNER, "needs_attention")).rejects.toThrow(/gate/);
    const v = await view(OWNER, id);
    expect(v.terminal?.kind).toBe("failed");
    expect(v.confirm).toBeNull();
    const list = await listRecentRuns(db, OWNER);
    expect(list[0]).toMatchObject({ runId: id, status: "killed", stopReason: "kill_switch" });
    // Confirm after the stop is refused.
    expect((await resumeRun(db, deps, OWNER, id, { confirm: true, pendingId: CONFIRM_ID("save") })).ok).toBe(false);
  });

  it("the recent-runs list is the caller's own only", async () => {
    await launch(OWNER, "needs_attention");
    await launch(TEACHER, "weekly_test");
    expect((await listRecentRuns(db, TEACHER)).map((r) => r.purpose)).toEqual(["skill:weekly_test"]);
    expect((await listRecentRuns(db, OWNER)).map((r) => r.purpose)).toEqual(["skill:needs_attention"]);
  });
});
