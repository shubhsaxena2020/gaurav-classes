/** R29: supabase_admin default privileges are a warning only while they are provably harmless. */
import { describe, expect, it } from "vitest";
import { checkDataApi } from "@/db/data-api-lockdown";

type M = { present: boolean; can_act: boolean; owns: boolean; trig: boolean };
const acl = [
  { owner: "supabase_admin", kind: "r", grantee: "anon" },
  { owner: "postgres", kind: "r", grantee: "authenticated" },
];

function runner(m: M) {
  return async (q: string): Promise<Record<string, unknown>[]> => {
    if (q.includes("from pg_roles where rolname in ('anon','authenticated')")) return [{ r: "anon" }, { r: "authenticated" }];
    if (q.includes("as can_act")) return [m];
    if (q.includes("pg_default_acl")) return acl;
    if (q.includes("has_schema_privilege")) return [{ anon: false, authenticated: false }];
    return [];
  };
}

const ok: M = { present: true, can_act: false, owns: false, trig: true };

describe("default ACL check", () => {
  it("downgrades supabase_admin entries to a warning when all mitigations hold, but still fails other owners", async () => {
    const rep = await checkDataApi(runner(ok));
    expect(rep.violations.map((v) => v.object)).toEqual(["default privileges of postgres (r)"]);
    expect(rep.warnings.some((w) => w.startsWith("default privileges of supabase_admin (r) would grant new objects to anon"))).toBe(true);
  });

  for (const [name, m] of [
    ["the role can act as supabase_admin", { ...ok, can_act: true }],
    ["supabase_admin owns a relation in public", { ...ok, owns: true }],
    ["the RLS event trigger is missing or disabled", { ...ok, trig: false }],
    ["there is no supabase_admin role", { ...ok, present: false }],
  ] as const) {
    it(`keeps supabase_admin entries as failures when ${name}`, async () => {
      const rep = await checkDataApi(runner(m));
      expect(rep.violations.map((v) => v.object)).toContain("default privileges of supabase_admin (r)");
    });
  }
});
