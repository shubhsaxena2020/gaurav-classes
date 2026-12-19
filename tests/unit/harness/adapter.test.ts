import { beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { allTools, type ToolCtx } from "@/server/ai/agent/tools";
import { adaptLegacyTool, LEGACY_CLASSES, legacyTools } from "@/server/harness/core/legacy-adapter";
import { createRegistry, validateTool } from "@/server/harness/core/registry";
import { fakeCtx } from "@/server/harness/test-kit";

let db: DB;
let owner: Scope;
beforeAll(async () => {
  db = await createTestDb("multi");
  const u = await loadAuthedUser(db, DEMO_IDS.owner);
  if (!u) throw new Error("seed owner missing");
  owner = makeScope(u);
});

describe("legacy adapter", () => {
  it("adapts all 14 current tools and every one validates in the registry", () => {
    const tools = legacyTools();
    expect(tools).toHaveLength(14);
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(LEGACY_CLASSES).sort());
    for (const t of tools) expect(validateTool(t), t.name).toEqual([]);
    expect(createRegistry(tools).all()).toHaveLength(14);
  });
  it("classification is stable (snapshot of capability, taint, class)", () => {
    expect(legacyTools().map((t) => `${t.name}:${t.capability}:${t.taint.produces ? "T" : "-"}:${t.data.emits}`).sort()).toMatchInlineSnapshot(`
      [
        "add_student:write_domain:T:D2",
        "ask_user:compute:-:D0",
        "attendance_status:read_own:T:D2",
        "fee_dues:read_own:-:D2",
        "find_students:read_own:T:D2",
        "generate_test:write_domain:T:D1",
        "list_batches:read_own:-:D1",
        "list_paper_sources:read_own:T:D1",
        "list_tests:read_own:T:D1",
        "mark_attendance:write_domain:T:D2",
        "post_notice:write_domain:T:D1",
        "publish_test:write_domain:T:D1",
        "record_fee:write_money:T:D2",
        "top_dues:read_own:T:D2",
      ]
    `);
  });
  it("writes keep the legacy preview byte for byte; reads keep the legacy answer", async () => {
    const hctx = { ...fakeCtx({ role: "super_admin" }), db, scope: owner };
    const lctx: ToolCtx = { db, scope: owner, ip: hctx.ip, now: hctx.now, tainted: false };
    const cases: [string, unknown][] = [
      ["list_batches", {}],
      ["find_students", { query: "a" }],
      ["fee_dues", {}],
      ["top_dues", { top: 3 }],
      ["list_tests", {}],
      ["list_paper_sources", {}],
      ["record_fee", { student: "Nobody Atall", amountRupees: 100, mode: "cash" }],
      ["publish_test", { test: "no such test" }],
      ["ask_user", { question: "Which batch?", options: ["A", "B"] }],
    ];
    for (const [name, args] of cases) {
      const legacy = allTools().find((t) => t.name === name)!;
      const adapted = adaptLegacyTool(legacy);
      const parsedArgs = legacy.schema.parse(args);
      const want = await legacy.prepare(lctx, parsedArgs);
      const got = await (adapted.prepare ? adapted.prepare(hctx, parsedArgs) : adapted.run(hctx, parsedArgs));
      expect(got, name).toEqual(want);
      if (!adapted.prepare) expect(adapted.output.safeParse(got).success, `${name} output schema`).toBe(true);
    }
  });
  it("refuses an unclassified legacy tool", () => {
    expect(() => adaptLegacyTool({ name: "brand_new", description: "x", perm: "assistant.use", kind: "read", schema: allTools()[0].schema, prepare: async () => ({ kind: "error", message: "x" }) })).toThrow(/no harness classification/);
  });
});
