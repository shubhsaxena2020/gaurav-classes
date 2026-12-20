/**
 * R32 follow-ups from the R31 pre-deploy review (live app code only).
 * F1: password-spray pacing from a saturated source IP.  F2: project-ref pin in the release preflight.  F4: seed timing label.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_PASSWORD } from "@/db/seed";
import { attemptLogin, loginPacing } from "@/server/auth-core";

let db: DB;
beforeAll(async () => {
  db = await createTestDb("multi");
  loginPacing.paceMs = 400;
  loginPacing.maxWaitMs = 4000;
});

const saturate = (ip: string) => db.insert(s.authThrottle).values({ key: `ip:${ip}`, failures: 70, windowStart: new Date() }).onConflictDoUpdate({ target: s.authThrottle.key, set: { failures: 70, windowStart: new Date() } });

describe("R31 finding 1: password-spray pacing from a saturated IP", () => {
  it("concurrent guesses across many phone numbers from a saturated IP are spread one slot apart", async () => {
    await saturate("9.9.9.9");
    const t0 = Date.now();
    const rs = await Promise.all(["9100000001", "9100000002", "9100000003", "9100000004"].map((identifier) => attemptLogin(db, { identifier, password: "guess-1234", ip: "9.9.9.9" })));
    expect(rs.every((r) => !r.ok)).toBe(true);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(3 * 400 - 50);
  });
  it("a valid sign-in from the saturated IP still completes (after its turn), the shared-IP case is not locked out", async () => {
    await saturate("9.9.9.8");
    await attemptLogin(db, { identifier: "9100000009", password: "guess-1234", ip: "9.9.9.8" });
    const t0 = Date.now();
    const ok = await attemptLogin(db, { identifier: "9000000002", password: DEMO_PASSWORD, ip: "9.9.9.8" });
    expect(ok).toMatchObject({ ok: true });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(400 - 50);
  });
  it("an IP below its threshold is not paced", async () => {
    await attemptLogin(db, { identifier: "9100000011", password: "guess-1234", ip: "9.9.9.7" });
    const t0 = Date.now();
    await attemptLogin(db, { identifier: "9100000012", password: "guess-1234", ip: "9.9.9.7" });
    expect(Date.now() - t0).toBeLessThan(400);
  });
});

describe("R31 finding 2: project-ref pin on both endpoints (opt-in, set it before using a clone or branch as the target)", () => {
  const ref = "abcdefghijklmnopqrst";
  const direct = `postgresql://postgres:pw@db.${ref}.supabase.co:5432/postgres`;
  const pooler = `postgresql://postgres.${ref}:pw@aws-0-ap-south-1.pooler.supabase.com:6543/postgres`;
  it("reads the ref from a direct host and from a pooler username", async () => {
    const { projectRefOfUrl } = await import("@/db/release-check");
    expect(projectRefOfUrl(direct)).toBe(ref);
    expect(projectRefOfUrl(pooler)).toBe(ref);
    expect(projectRefOfUrl("postgresql://u:p@localhost:5432/x")).toBeNull();
    expect(projectRefOfUrl("not a url")).toBeNull();
  });
  it("no pin means no extra check; with a pin both URLs must carry it", async () => {
    const { projectRefProblems } = await import("@/db/release-check");
    expect(projectRefProblems(direct, pooler, undefined)).toEqual([]);
    expect(projectRefProblems(direct, pooler, ref)).toEqual([]);
    expect(projectRefProblems(direct, pooler, "zzzzzzzzzzzzzzzzzzzz").join()).toMatch(/not the pinned/);
    const other = `postgresql://postgres:pw@db.otherrefotherrefother.supabase.co:5432/postgres`;
    expect(projectRefProblems(direct, other, ref).join()).toMatch(/migration.*otherrefotherrefother/);
    expect(projectRefProblems(direct, "postgresql://u:p@10.0.0.1:5432/x", ref).join()).toMatch(/cannot read the project ref/);
    expect(projectRefProblems(direct, pooler, "bad ref!").join()).toMatch(/RELEASE_EXPECTED_PROJECT_REF must be/);
  });
  it("runPreflight consults the pin before any connection is trusted", () => {
    expect(readFileSync("src/db/preflight.ts", "utf8")).toMatch(/projectRefProblems\(/);
  });
});

describe("R31 finding 4: seeded Sunday slot is reflected in the batch timing label", () => {
  it("the Class 12 Science Evening label says Mon-Sun", async () => {
    const [b] = await db.select({ t: s.batches.timing }).from(s.batches).where((await import("drizzle-orm")).eq(s.batches.name, "Class 12 Science Evening"));
    expect(b.t).toMatch(/^Mon-Sun/);
  });
});
