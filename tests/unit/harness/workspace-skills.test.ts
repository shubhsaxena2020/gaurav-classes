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
  it("the demo executor is off unless asked for, and never on Vercel production", () => {
    expect(demoExecutorEnabled({})).toBe(false);
    expect(demoExecutorEnabled({ HARNESS_DEMO_EXECUTOR: "true" })).toBe(false);
    expect(demoExecutorEnabled({ HARNESS_DEMO_EXECUTOR: "1" })).toBe(true);
    expect(demoExecutorEnabled({ HARNESS_DEMO_EXECUTOR: "1", VERCEL_ENV: "production" })).toBe(false);
    expect(demoExecutorEnabled({ HARNESS_DEMO_EXECUTOR: "1", VERCEL_ENV: "preview" })).toBe(true);
  });
});
