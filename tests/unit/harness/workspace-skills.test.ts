import { describe, expect, it } from "vitest";
import { ROLES } from "@/lib/permissions";
import { compileSkill, parseValues, skillById, skillsFor, SKILLS } from "@/components/harness/workspace/skills";
import { StartRunSchema } from "@/server/harness/runtime/state";
import { demoExecutorEnabled } from "@/server/harness/workspace/demo-executor";

describe("skill launcher catalogue", () => {
  it("a teacher sees the test skill and no fee or owner skill", () => {
    expect(skillsFor("teacher").map((s) => s.id)).toEqual(["weekly_test"]);
  });
  it("owner and centre admin see all three; students, parents and no role see none", () => {
    expect(skillsFor("super_admin").map((s) => s.id)).toEqual(SKILLS.map((s) => s.id));
    expect(skillsFor("branch_admin")).toHaveLength(3);
    for (const r of ROLES.filter((x) => x === "student" || x === "parent")) expect(skillsFor(r)).toEqual([]);
    expect(skillsFor(null)).toEqual([]);
    expect(skillsFor(undefined)).toEqual([]);
  });
  it("every skill compiles, for default values, to a plan the runtime accepts", () => {
    for (const s of SKILLS) {
      const p = parseValues(s, {});
      expect(p.ok).toBe(true);
      if (!p.ok) continue;
      expect(StartRunSchema.safeParse(compileSkill(s, p.values)).success).toBe(true);
      expect(compileSkill(s, p.values).plan.map((x) => x.id)).toEqual(s.steps.map((x) => x.id));
    }
  });
  it("rejects out-of-range numbers and unknown options with a field error, and drops unknown keys", () => {
    const s = skillById("weekly_test")!;
    expect(parseValues(s, { questions: 4 })).toMatchObject({ ok: false, fieldErrors: { questions: expect.any(String) } });
    expect(parseValues(s, { questions: "41" }).ok).toBe(false);
    expect(parseValues(s, { questions: "abc" }).ok).toBe(false);
    expect(parseValues(s, { subject: "rm -rf" }).ok).toBe(false);
    const ok = parseValues(s, { questions: "12", subject: "english", level: "hard", extra: "x" });
    expect(ok).toEqual({ ok: true, values: { subject: "english", questions: 12, level: "hard" } });
  });
  const LOCAL = { HARNESS_DEMO_EXECUTOR: "1", HARNESS_DEMO_LOCAL: "1", DATABASE_URL: "postgres://u:p@127.0.0.1:55449/gc_demo_local" };
  it("H9-05: the demo executor needs BOTH flags and a local database, and is never on in preview or production", () => {
    expect(demoExecutorEnabled({})).toBe(false);
    expect(demoExecutorEnabled({ HARNESS_DEMO_EXECUTOR: "1" })).toBe(false);
    expect(demoExecutorEnabled({ ...LOCAL, HARNESS_DEMO_EXECUTOR: "true" })).toBe(false);
    expect(demoExecutorEnabled({ ...LOCAL, HARNESS_DEMO_LOCAL: undefined })).toBe(false);
    expect(demoExecutorEnabled(LOCAL)).toBe(true);
    expect(demoExecutorEnabled({ ...LOCAL, VERCEL_ENV: "production" })).toBe(false);
    expect(demoExecutorEnabled({ ...LOCAL, VERCEL_ENV: "preview" })).toBe(false);
    expect(demoExecutorEnabled({ ...LOCAL, VERCEL: "1" })).toBe(false);
    expect(demoExecutorEnabled({ ...LOCAL, VERCEL_URL: "x.vercel.app" })).toBe(false);
  });
  it("H9-05: a remote or missing database host keeps the demo executor off even with both flags", () => {
    expect(demoExecutorEnabled({ ...LOCAL, DATABASE_URL: "postgres://u:p@db.example.supabase.co:5432/postgres" })).toBe(false);
    expect(demoExecutorEnabled({ ...LOCAL, DATABASE_URL: undefined })).toBe(false);
    expect(demoExecutorEnabled({ ...LOCAL, DATABASE_URL: "not a url" })).toBe(false);
  });
  it("item 4: a loopback database that is not an isolated gc_demo* database keeps the demo executor off", () => {
    for (const name of ["postgres", "gc", "gc_prod", "demo", "gc_demo/../x", ""]) expect(demoExecutorEnabled({ ...LOCAL, DATABASE_URL: `postgres://u:p@127.0.0.1:55449/${name}` })).toBe(false);
    expect(demoExecutorEnabled({ ...LOCAL, DATABASE_URL: "postgres://u:p@localhost:5432/gc_demo" })).toBe(true);
  });
  it("item 4: with no executor available, both launch entry points (action and route) go through launchSkill and it refuses with 503", async () => {
    const { launchSkill } = await import("@/server/harness/workspace/launch");
    expect(await launchSkill("00000000-0000-0000-0000-000000000000", "weekly_test", {})).toMatchObject({ ok: false, status: 503 });
    const { readFileSync } = await import("node:fs");
    for (const f of ["src/actions/harness.ts", "src/app/api/harness/runs/route.ts"]) expect(readFileSync(f, "utf8")).toMatch(/launchSkill\(/);
  });
  it("H9-18: report steps are filtered by scope", () => {
    const s = skillById("fee_attendance_report")!;
    const ids = (scope: string) => compileSkill(s, (parseValues(s, { scope }) as { ok: true; values: Record<string, string | number> }).values).plan.map((x) => x.id);
    expect(ids("fees")).toEqual(["fees", "report"]);
    expect(ids("attendance")).toEqual(["attend", "report"]);
    expect(ids("both")).toEqual(["fees", "attend", "report"]);
  });
  it("H9-17: duplicate step ids do not pass the start schema", () => {
    const base = { actor: { purpose: "skill:x", inputRefs: [] } };
    expect(StartRunSchema.safeParse({ ...base, plan: [{ id: "a", name: "n", title: "t" }, { id: "a", name: "n", title: "t" }] }).success).toBe(false);
  });
});

describe("H9-08 run visibility", () => {
  it("a skill run is visible only to roles that may still use that skill; other purposes stay visible", async () => {
    const { canViewRun } = await import("@/server/harness/workspace/access");
    expect(canViewRun("skill:fee_attendance_report", { role: "teacher" })).toBe(false);
    expect(canViewRun("skill:fee_attendance_report", { role: "super_admin" })).toBe(true);
    expect(canViewRun("skill:weekly_test", { role: "teacher" })).toBe(true);
    expect(canViewRun("skill:unknown", { role: "super_admin" })).toBe(false);
    expect(canViewRun("other", { role: "teacher" })).toBe(true);
  });
});
