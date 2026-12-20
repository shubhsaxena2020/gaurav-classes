/** WP-11 recurrence and policy: pure, no database. */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { addDaysIso, backoffDays, describeRule, isDay, latestDueSlot, matchesRule, nextSlotAfter, RuleSchema, weekdayOf, type Rule } from "@/server/harness/schedule/recurrence";
import { buildPlan, TEMPLATES } from "@/server/harness/schedule/templates";
import { planProblems, scheduledStepBlock, toolBlock } from "@/server/harness/schedule/policy";
import { createRegistry } from "@/server/harness/core/registry";
import { defineHarnessTool } from "@/server/harness/core/tool";
import { manifestTools } from "@/server/harness/tools/tools.generated";
import type { Authority } from "@/server/harness/core/contract";

const MON = "2026-12-21"; // a Monday
const weekly: Rule = { freq: "weekly", weekday: 1 };

describe("recurrence", () => {
  it("knows weekdays and day arithmetic", () => {
    expect(weekdayOf(MON)).toBe(1);
    expect(weekdayOf("2026-12-27")).toBe(7);
    expect(addDaysIso("2026-12-31", 1)).toBe("2027-01-01");
    expect(isDay("2026-02-30")).toBe(false);
    expect(isDay("2026-12-21")).toBe(true);
  });
  it("accepts only daily, weekly and monthly with sane values (minimum interval is one day)", () => {
    expect(RuleSchema.safeParse({ freq: "daily" }).success).toBe(true);
    expect(RuleSchema.safeParse({ freq: "weekly", weekday: 8 }).success).toBe(false);
    expect(RuleSchema.safeParse({ freq: "monthly", day: 31 }).success).toBe(false);
    expect(RuleSchema.safeParse({ freq: "hourly" }).success).toBe(false);
    expect(RuleSchema.safeParse({ freq: "daily", everyMinutes: 5 }).success).toBe(false);
  });
  it("a week of daily/weekly schedules yields exactly one slot per due day, never twice", () => {
    const created = "2026-12-20";
    const fired: string[] = [];
    let last: string | null = null;
    for (let i = 1; i <= 14; i++) {
      const today = addDaysIso(created, i);
      for (let dup = 0; dup < 3; dup++) {
        const s = latestDueSlot(weekly, { createdDay: created, lastSlot: last, today });
        if (s) {
          fired.push(s);
          last = s;
        }
      }
    }
    expect(fired).toEqual(["2026-12-21", "2026-12-28"]);
    const daily: string[] = [];
    last = null;
    for (let i = 1; i <= 7; i++) {
      const s = latestDueSlot({ freq: "daily" }, { createdDay: created, lastSlot: last, today: addDaysIso(created, i) });
      if (s) {
        daily.push(s);
        last = s;
      }
    }
    expect(daily).toHaveLength(7);
  });
  it("catches up ONCE after missed ticks: only the latest due slot, the older ones are dropped", () => {
    // Daily schedule, no tick for 5 days.
    expect(latestDueSlot({ freq: "daily" }, { createdDay: "2026-12-10", lastSlot: "2026-12-14", today: "2026-12-19" })).toBe("2026-12-19");
    // Weekly Monday, three Mondays missed.
    expect(latestDueSlot(weekly, { createdDay: "2026-11-30", lastSlot: "2026-11-30", today: "2026-12-23" })).toBe("2026-12-21");
    expect(latestDueSlot(weekly, { createdDay: "2026-11-30", lastSlot: "2026-12-21", today: "2026-12-23" })).toBeNull();
  });
  it("does not fire on the creation day, nor before the first matching day", () => {
    expect(latestDueSlot({ freq: "daily" }, { createdDay: "2026-12-20", lastSlot: null, today: "2026-12-20" })).toBeNull();
    expect(latestDueSlot(weekly, { createdDay: "2026-12-22", lastSlot: null, today: "2026-12-27" })).toBeNull();
  });
  it("monthly fires on its day only", () => {
    const m: Rule = { freq: "monthly", day: 5 };
    expect(matchesRule(m, "2027-01-05")).toBe(true);
    expect(latestDueSlot(m, { createdDay: "2026-12-20", lastSlot: null, today: "2027-01-04" })).toBeNull();
    expect(latestDueSlot(m, { createdDay: "2026-12-20", lastSlot: null, today: "2027-01-09" })).toBe("2027-01-05");
    expect(nextSlotAfter(m, "2027-01-05")).toBe("2027-02-05");
  });
  it("describes rules in plain English and backs off 1, 2, 4 ... capped at a week", () => {
    expect(describeRule(weekly)).toBe("Every Monday");
    expect(describeRule({ freq: "monthly", day: 2 })).toBe("On the 2nd of every month");
    expect([1, 2, 3, 4, 5, 9].map(backoffDays)).toEqual([1, 2, 4, 7, 7, 7]);
  });
});

const owner = (role: Authority["role"]): Authority => ({ actorId: "00000000-0000-4000-8000-000000000001", role, active: true, branchIds: [], all: role === "super_admin", loadedAt: 0 });
const writeTool = defineHarnessTool({
  name: "fake_write_domain", description: "A fake tool that would change student data.", version: 1, perm: "assistant.use", input: z.object({}), output: z.object({ ok: z.boolean() }),
  capability: "write_domain", data: { reads: ["D1"], emits: "D1" }, taint: { produces: false, requiresClean: true }, cost: { estSeconds: 1 }, concurrency: "serial", idempotent: false,
  async prepare() { return { kind: "error", message: "no" }; }, async run() { return { ok: true }; },
});
const egressTool = defineHarnessTool({
  name: "fake_send_message", description: "A fake tool that would send a message out.", version: 1, perm: "assistant.use", input: z.object({}), output: z.object({ ok: z.boolean() }),
  capability: "egress", data: { reads: ["D0"], emits: "D0" }, taint: { produces: false }, cost: { estSeconds: 1 }, concurrency: "serial", idempotent: true, async run() { return { ok: true }; },
});
const readUntrusted = defineHarnessTool({
  name: "fake_read_web", description: "A fake tool that reads outside pages.", version: 1, perm: "assistant.use", input: z.object({}), output: z.object({ ok: z.boolean() }),
  capability: "read_untrusted", data: { reads: ["D0"], emits: "D0" }, taint: { produces: true }, cost: { estSeconds: 1 }, concurrency: "parallel_safe", idempotent: true, async run() { return { ok: true }; },
});

describe("W0 policy", () => {
  const reg = createRegistry([...manifestTools, writeTool, egressTool, readUntrusted]);
  it("every shipped template is read-only and passes for the owner", () => {
    for (const t of TEMPLATES) expect(planProblems(buildPlan(t, MON), reg, "super_admin"), t).toEqual([]);
  });
  it("a write, send or untrusted-read tool can never be part of a scheduled plan", () => {
    for (const name of ["fake_write_domain", "fake_send_message", "fake_read_web", "artifact_create_document", "doc_receipt_reissue"]) {
      const p = planProblems([{ id: "s1", name, title: "x", estSeconds: 1 }], reg, "super_admin");
      expect(p.length, name).toBe(1);
    }
    expect(toolBlock(writeTool, "super_admin")).toBe("mode");
    expect(toolBlock(egressTool, "super_admin")).toBe("mode");
  });
  it("an unknown tool is refused, and a role without the tool's permission is refused", () => {
    expect(planProblems([{ id: "s1", name: "nope", title: "x", estSeconds: 1 }], reg, "super_admin")).toHaveLength(1);
    expect(planProblems(buildPlan("fees_digest", MON), reg, "teacher").length).toBeGreaterThan(0);
  });
  it("the execution-time check re-reads the role it is given", () => {
    expect(scheduledStepBlock(reg, "metric_fees", owner("super_admin"))).toBeNull();
    expect(scheduledStepBlock(reg, "metric_fees", owner("teacher"))?.reason).toBe("permission");
    expect(scheduledStepBlock(reg, "fake_write_domain", owner("super_admin"))?.reason).toBe("mode");
    expect(scheduledStepBlock(reg, "ghost", owner("super_admin"))?.reason).toBe("unknown_tool");
  });
});
