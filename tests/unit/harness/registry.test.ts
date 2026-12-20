import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { PERMISSIONS, ROLES } from "@/lib/permissions";
import { emptyLedger, recordEffect } from "@/server/harness/core/contract";
import { CAPABILITIES, RUN_MODES, type Capability, type RunMode } from "@/server/harness/core/ids";
import { createRegistry, lintOutputSchema, offerBlock, offerStateFromLedger, ToolRegistrationError, ToolRegistry, validateTool } from "@/server/harness/core/registry";
import { labelled, type AnyHarnessTool } from "@/server/harness/core/tool";
import { stubTool } from "@/server/harness/test-kit";

const PERMS = Object.keys(PERMISSIONS);
const isWriteCap = (c: Capability) => c === "write_domain" || c === "write_money";
function mk(name: string, capability: Capability, perm: string, over: Partial<AnyHarnessTool> = {}): AnyHarnessTool {
  const w = isWriteCap(capability);
  return stubTool({
    name,
    perm,
    capability,
    data: { reads: capability === "egress" ? ["D0"] : [], emits: "D0" },
    taint: { produces: capability === "read_untrusted", requiresClean: w ? true : undefined },
    idempotent: !w,
    concurrency: w ? "serial" : "parallel_safe",
    ...(w ? { prepare: async () => ({ kind: "error" as const, message: "x" }) } : {}),
    ...over,
  });
}

describe("validateTool", () => {
  it("accepts a good tool", () => expect(validateTool(stubTool())).toEqual([]));
  it("rejects missing output schema, capability and data class", () => {
    expect(validateTool(stubTool({ output: undefined as never }))).toContain("output schema is required");
    expect(validateTool(stubTool({ capability: undefined as never }))[0]).toMatch(/capability/);
    expect(validateTool(stubTool({ data: undefined as never })).join()).toMatch(/data\.reads/);
    expect(validateTool(stubTool({ data: { reads: [], emits: "D9" as never } })).join()).toMatch(/data\.reads/);
  });
  it("rejects unknown permissions (no fallback) and bad names", () => {
    expect(validateTool(stubTool({ perm: "harness.bogus" })).join()).toMatch(/not configured/);
    expect(validateTool(stubTool({ name: "Bad Name" })).join()).toMatch(/snake_case/);
  });
  it("write tools need prepare, serial, requiresClean and cannot be idempotent", () => {
    const bad = validateTool(stubTool({ capability: "write_money" }));
    expect(bad.join()).toMatch(/prepare/);
    expect(bad.join()).toMatch(/idempotent/);
    expect(bad.join()).toMatch(/requiresClean/);
    expect(bad.join()).toMatch(/serial/);
    expect(validateTool(mk("pay", "write_money", "fees.collect"))).toEqual([]);
  });
  it("read_untrusted must produce taint; egress reads D0 only; compute cannot emit D3", () => {
    expect(validateTool(stubTool({ capability: "read_untrusted" })).join()).toMatch(/taint\.produces/);
    expect(validateTool(stubTool({ capability: "egress", data: { reads: ["D2"], emits: "D0" } })).join()).toMatch(/D0/);
    expect(validateTool(stubTool({ capability: "compute", data: { reads: [], emits: "D3" } })).join()).toMatch(/D3/);
  });
});

describe("output-schema lint (unbounded free text)", () => {
  it("fails on unbounded strings anywhere, passes bounded or labelled ones", () => {
    expect(lintOutputSchema(z.object({ a: z.string() }))).toHaveLength(1);
    expect(lintOutputSchema(z.object({ a: z.array(z.object({ b: z.string().optional() })) }))).toEqual(["$.a[].b: unbounded string (add .max(n) or labelled())"]);
    expect(lintOutputSchema(z.object({ a: z.string().max(20), b: z.string().length(4), c: z.string().uuid(), d: labelled(z.string(), "untrusted"), e: z.enum(["x"]), f: z.number() }))).toEqual([]);
    expect(lintOutputSchema(z.record(z.string(), z.string()))).toHaveLength(2);
    expect(lintOutputSchema(z.union([z.string(), z.number()]))).toHaveLength(1);
    expect(lintOutputSchema(z.unknown())[0]).toMatch(/unknown/);
  });
  it("registry refuses a tool whose output has unbounded text", () => {
    expect(() => createRegistry([stubTool({ output: z.object({ text: z.string() }) })])).toThrow(ToolRegistrationError);
  });
});

describe("registry", () => {
  it("rejects duplicates and lists in name order", () => {
    const r = createRegistry([stubTool({ name: "b_tool" }), stubTool({ name: "a_tool" })]);
    expect(r.all().map((t) => t.name)).toEqual(["a_tool", "b_tool"]);
    expect(() => r.register(stubTool({ name: "a_tool" }))).toThrow(/duplicate/);
    expect(r.get("a_tool")?.name).toBe("a_tool");
    expect(r.has("zzz")).toBe(false);
  });
  it("drops by permission, mode, taint and caps the offer", () => {
    const r = createRegistry([mk("read_fees", "read_own", "fees.view"), mk("pay", "write_money", "fees.collect"), mk("note", "write_artifact", "assistant.use"), mk("web", "egress", "assistant.use")]);
    expect(r.offer("teacher", "chat").dropped.find((d) => d.name === "read_fees")?.reason).toBe("permission");
    expect(r.offer("super_admin", "chat").tools.map((t) => t.name)).toEqual(["note", "pay", "read_fees", "web"]);
    expect(r.offer("super_admin", "scheduled").tools.map((t) => t.name)).toEqual(["note", "read_fees"]);
    expect(r.offer("super_admin", "quarantine").tools).toEqual([]);
    expect(r.offer("super_admin", "chat", { tainted: true }).tools.map((t) => t.name)).toEqual(["note", "read_fees"]);
    const capped = r.offer("super_admin", "chat", { maxTools: 2 });
    expect(capped.tools).toHaveLength(2);
    expect(capped.dropped.filter((d) => d.reason === "cap")).toHaveLength(2);
  });
  it("lethal trifecta removes egress, and ledger state is cumulative", () => {
    const egress = mk("web", "egress", "assistant.use");
    expect(offerBlock(egress, "super_admin", "chat", { holdsPrivateData: true, tainted: true })).toBe("taint");
    let l = emptyLedger();
    l = recordEffect(l, "read_untrusted", { label: "untrusted", data: "D0", from: [] });
    l = recordEffect(l, "read_own", { label: "trusted", data: "D2", from: [] });
    const st = offerStateFromLedger(l);
    expect(st).toMatchObject({ tainted: true, holdsPrivateData: true });
    expect(createRegistry([mk("pay", "write_money", "fees.collect"), mk("read_x", "read_own", "assistant.use")]).offer("super_admin", "chat", st).tools.map((t) => t.name)).toEqual(["read_x"]);
  });
});

describe("property: role x tool x mode x state offer filtering", () => {
  const spec = fc.record({
    capability: fc.constantFrom(...CAPABILITIES),
    perm: fc.constantFrom(...PERMS),
    requiresClean: fc.boolean(),
  });
  it("matches an independent oracle and never leaks a forbidden tool", () => {
    fc.assert(
      fc.property(fc.array(spec, { minLength: 1, maxLength: 20 }), fc.constantFrom(...ROLES, "janitor", ""), fc.constantFrom<RunMode>(...RUN_MODES), fc.boolean(), fc.boolean(), (specs, role, mode, tainted, priv) => {
        const reg = new ToolRegistry();
        specs.forEach((s, i) => reg.register(mk(`t_${i}`, s.capability, s.perm, isWriteCap(s.capability) ? {} : { taint: { produces: s.capability === "read_untrusted", requiresClean: s.requiresClean } })));
        const { tools } = reg.offer(role, mode, { tainted, holdsPrivateData: priv, maxTools: 1000 });
        const offered = new Set(tools.map((t) => t.name));
        for (const t of reg.all()) {
          const holds = (PERMISSIONS as Record<string, readonly string[]>)[t.perm].includes(role);
          const writeLike = t.capability === "write_domain" || t.capability === "write_money" || t.capability === "egress";
          const expected = holds && mode !== "quarantine" && !(mode === "scheduled" && writeLike) && !(tainted && (writeLike || t.taint.requiresClean));
          expect(offered.has(t.name)).toBe(expected);
        }
        if (mode === "quarantine") expect(tools).toEqual([]);
        if (!(ROLES as readonly string[]).includes(role)) expect(tools).toEqual([]);
      }),
      { numRuns: 300 },
    );
  });
});
