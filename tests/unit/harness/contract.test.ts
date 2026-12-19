import { describe, expect, it } from "vitest";
import { z } from "zod";
import { asPlanStepId, CAPABILITIES, DATA_CLASSES, isArtifactId, isRefHandle, isRunId, isSourceId, isStepId, maxData, newArtifactId, newRunId, newSourceId, newStepId } from "@/server/harness/core/ids";
import { defineHarnessTool, isStreaming, isWrite, labelled } from "@/server/harness/core/tool";
import { fakeCtx, ScriptedPlanProvider, stubTool } from "@/server/harness/test-kit";

describe("ids", () => {
  it("generates unique, prefixed, self-recognising ids", () => {
    const a = newRunId();
    expect(a).not.toBe(newRunId());
    expect(isRunId(a)).toBe(true);
    expect(isStepId(a)).toBe(false);
    expect(isStepId(newStepId())).toBe(true);
    expect(isArtifactId(newArtifactId())).toBe(true);
    expect(isSourceId(newSourceId())).toBe(true);
    expect(isRunId("run_not-a-uuid")).toBe(false);
    expect(isRunId(42)).toBe(false);
  });
  it("validates plan step ids and ref handles", () => {
    expect(asPlanStepId("s1")).toBe("s1");
    expect(() => asPlanStepId("S 1")).toThrow();
    expect(() => asPlanStepId("")).toThrow();
    expect(isRefHandle("$ref:src_17.q3")).toBe(true);
    expect(isRefHandle("$ref:")).toBe(false);
    expect(isRefHandle("ref:src_17")).toBe(false);
    expect(isRefHandle("$ref:" + "a".repeat(80))).toBe(false);
  });
  it("orders data classes", () => {
    expect(maxData([])).toBe("D0");
    expect(maxData(["D1", "D3", "D2"])).toBe("D3");
    expect(DATA_CLASSES).toEqual(["D0", "D1", "D2", "D3"]);
    expect(CAPABILITIES).toHaveLength(7);
  });
});

describe("HarnessTool contract", () => {
  it("defineHarnessTool is an identity that infers schemas", async () => {
    const t = stubTool();
    expect(t.name).toBe("stub_echo");
    const out = await t.run(fakeCtx(), { word: "hi" });
    expect(isStreaming(out)).toBe(false);
    expect(t.output.parse(out)).toEqual({ word: "hi" });
  });
  it("supports streaming run results", async () => {
    const t = defineHarnessTool({
      ...stubTool(),
      run: async function* () {
        yield { kind: "progress" as const, message: "working", pct: 50 };
        yield { word: "done" };
      },
    });
    const r = t.run(fakeCtx(), { word: "x" });
    expect(isStreaming(r)).toBe(true);
    const seen: unknown[] = [];
    for await (const x of r as AsyncIterable<unknown>) seen.push(x);
    expect(seen).toHaveLength(2);
  });
  it("isWrite flags only write_domain and write_money", () => {
    for (const c of CAPABILITIES) expect(isWrite({ capability: c })).toBe(c === "write_domain" || c === "write_money");
  });
  it("labelled() tags a field without changing validation", () => {
    const s = labelled(z.string(), "untrusted");
    expect(s.meta()).toEqual({ taint: "untrusted" });
    expect(s.parse("anything")).toBe("anything");
  });
  it("fakeCtx defaults are a chat-mode super admin", () => {
    const c = fakeCtx();
    expect(c.mode).toBe("chat");
    expect(c.scope.role).toBe("super_admin");
    expect(fakeCtx({ role: "teacher" }).scope.all).toBe(false);
  });
  it("ScriptedPlanProvider replays then throws", () => {
    const p = new ScriptedPlanProvider([{ toolCalls: [{ name: "stub_echo", args: {} }] }, { answer: "ok" }]);
    expect(p.next()).toHaveProperty("toolCalls");
    expect(p.remaining).toBe(1);
    expect(p.next()).toEqual({ answer: "ok" });
    expect(() => p.next()).toThrow(/exhausted/);
  });
});
