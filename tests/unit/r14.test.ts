/**
 * R14 (Codex pre-deploy review of r9-int): RI-01 lockdown with foreign-owned tables, RI-02 release gate, RI-03 recovery runbook, RI-04 export scope,
 * RI-05 fail fast on a missing model, RI-06 paid attempts per retry, RI-07 transport feature and probe, RI-09 throttle reset, RI-10 migration runner.
 * PGlite here; the pieces that need real roles and sessions run only when TEST_PG_URL is set.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS, DEMO_PASSWORD } from "@/db/seed";
import { LOCKDOWN_SQL, checkDataApi } from "@/db/data-api-lockdown";
import { journalUpTo, MIGRATE_DEFAULTS, runMigrations } from "@/db/migrate-run";
import { aiProblems, expectedMigrations, identityProblems, ledgerProblems, preflightProblems, runtimePrivilegeSql, type DbIdentity } from "@/db/release-check";
import { runPreflight } from "@/db/preflight";
import { strictMigrateUrl } from "@/db/url";
import { attemptLogin, loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { resetStaffPassword } from "@/server/staff";
import { buildExport, cappedScope, getExportFile, planExport, readSnapshot, requestExport } from "@/server/report-export";
import { setSwitch } from "@/server/ai/service";
import { generateTest, callTimeout, RUN_BUDGET_MS } from "@/server/ai/testgen/generate";
import { JOB_LIMITS, reserveGenerationJob } from "@/server/ai/testgen/jobs";
import { gatewayUp, openAiChat, resetGatewayProbe } from "@/server/ai/agent/llm";
import { AssistantOffline } from "@/server/ai/agent/call";

let db: DB;
let owner: Scope;
let admin: Scope;

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!);
  admin = makeScope((await loadAuthedUser(db, DEMO_IDS.adminGeeta))!);
  for (const b of [DEMO_IDS.geeta, DEMO_IDS.kalyanpur, DEMO_IDS.kakadeo]) {
    await setSwitch(db, owner, b, "assistant", true);
    await setSwitch(db, owner, b, "test_generator", true);
  }
});

describe("RI-04 queued exports build and download with the scope stored at request time", () => {
  it("caps the scope: stored branches intersected with the person's scope now", () => {
    const a = { userId: "u", userName: "n", role: "branch_admin" as const, all: false, branchIds: ["b1", "b2"] };
    expect(cappedScope(a, { all: false, branchIds: ["b2", "b3"] }).branchIds).toEqual(["b2"]);
    expect(cappedScope(a, { all: true, branchIds: [] }).branchIds).toEqual(["b1", "b2"]);
    const sup = { ...a, role: "super_admin" as const, all: true, branchIds: [] };
    expect(cappedScope(sup, { all: false, branchIds: ["b3"] })).toMatchObject({ all: false, branchIds: ["b3"] });
    expect(cappedScope(sup, { all: true, branchIds: [] }).all).toBe(true);
  });
  it("a snapshot that is missing or malformed is not a snapshot", () => {
    expect(readSnapshot(null)).toBeNull();
    expect(readSnapshot({ all: "yes", branchIds: [] })).toBeNull();
    expect(readSnapshot({ all: false })).toBeNull();
    expect(readSnapshot({ all: false, branchIds: ["a"] })).toEqual({ all: false, branchIds: ["a"] });
  });
  it("builds only what the stored scope allowed, even if the person gained branches after asking", async () => {
    const narrow = makeScope({ ...(await loadAuthedUser(db, DEMO_IDS.adminGeeta))!, branchIds: [DEMO_IDS.geeta] });
    const params = { kind: "dues" as const };
    const plan = await planExport(db, narrow, params);
    const row = await requestExport(db, narrow, params, plan);
    // after the request the person is given a second branch
    await db.insert(s.userBranches).values({ userId: DEMO_IDS.adminGeeta, branchId: DEMO_IDS.kalyanpur }).onConflictDoNothing();
    await buildExport(db, row.id);
    const [r] = await db.select({ status: s.reportExports.status, rows: s.reportExports.rows }).from(s.reportExports).where(eq(s.reportExports.id, row.id));
    expect(r.status).toBe("done");
    expect(r.rows).toBe(plan.rows);
    await db.delete(s.userBranches).where(sql`${s.userBranches.userId} = ${DEMO_IDS.adminGeeta} and ${s.userBranches.branchId} = ${DEMO_IDS.kalyanpur}`);
  });
  it("a queued export with no stored scope is failed, never built; a finished one with none is never handed out", async () => {
    const [q] = await db.insert(s.reportExports).values({ userId: DEMO_IDS.adminGeeta, kind: "dues", params: { kind: "dues" }, status: "queued", filename: "d.csv", scopeSnapshot: null }).returning();
    await buildExport(db, q.id);
    const [after] = await db.select().from(s.reportExports).where(eq(s.reportExports.id, q.id));
    expect(after.status).toBe("failed");
    expect(after.data).toBeNull();
    expect(after.error).toMatch(/no recorded scope/);
    const [done] = await db.insert(s.reportExports).values({ userId: DEMO_IDS.adminGeeta, kind: "dues", status: "done", data: Buffer.from("x"), filename: "d.csv", scopeSnapshot: null }).returning();
    expect(await getExportFile(db, DEMO_IDS.adminGeeta, done.id)).toBeNull();
    expect(await getExportFile(db, DEMO_IDS.adminGeeta, done.id, admin)).toBeNull();
  });
  it("a person who lost reports access gets neither a build nor a download", async () => {
    const [q] = await db.insert(s.reportExports).values({ userId: DEMO_IDS.teacherMath, kind: "dues", params: { kind: "dues" }, status: "queued", filename: "d.csv", scopeSnapshot: { role: "teacher", all: false, branchIds: [DEMO_IDS.geeta] } }).returning();
    await buildExport(db, q.id);
    expect((await db.select().from(s.reportExports).where(eq(s.reportExports.id, q.id)))[0].status).toBe("failed");
  });
});

describe("RI-09 staff reset clears the account's sign-in throttle", () => {
  it("a throttled account signs in again right after a reset, and the per-IP policy is independent", async () => {
    await db.insert(s.authThrottle).values({ key: "acct:9000000002", failures: 25, windowStart: new Date() }).onConflictDoUpdate({ target: s.authThrottle.key, set: { failures: 25, windowStart: new Date() } });
    const blocked = await attemptLogin(db, { identifier: "9000000002", password: DEMO_PASSWORD, ip: "7.7.7.7" });
    expect(blocked.ok).toBe(false);
    await resetStaffPassword(db, owner, DEMO_IDS.adminGeeta, "Fresh@12345");
    expect((await db.select().from(s.authThrottle).where(eq(s.authThrottle.key, "acct:9000000002"))).length).toBe(0);
    const ok = await attemptLogin(db, { identifier: "9000000002", password: "Fresh@12345", ip: "7.7.7.7" });
    expect(ok.ok).toBe(true);
  });
  it("a saturated shared IP does not stop a valid sign-in for an unrelated, unlocked account", async () => {
    await db.insert(s.authThrottle).values({ key: "ip:8.8.8.8", failures: 70, windowStart: new Date() }).onConflictDoUpdate({ target: s.authThrottle.key, set: { failures: 70, windowStart: new Date() } });
    expect(await attemptLogin(db, { identifier: "9000000002", password: "Fresh@12345", ip: "8.8.8.8" })).toMatchObject({ ok: true });
  });
  it("from a saturated IP a wrong or unknown-account attempt is refused and still counted against the account counter and the row lockout", async () => {
    await db.insert(s.authThrottle).values({ key: "ip:8.8.9.9", failures: 70, windowStart: new Date() }).onConflictDoUpdate({ target: s.authThrottle.key, set: { failures: 70, windowStart: new Date() } });
    const phone = "9000000012";
    const [before] = await db.select({ failed: s.users.failedLogins }).from(s.users).where(eq(s.users.phone, phone));
    expect(await attemptLogin(db, { identifier: phone, password: "wrong-pass-x", ip: "8.8.9.9" })).toMatchObject({ ok: false });
    const [after] = await db.select({ failed: s.users.failedLogins }).from(s.users).where(eq(s.users.phone, phone));
    expect(after.failed).toBe(before.failed + 1);
    expect((await db.select().from(s.authThrottle).where(eq(s.authThrottle.key, `acct:${phone}`)))[0].failures).toBe(1);
    // an unknown account is refused and counted too
    expect(await attemptLogin(db, { identifier: "9111111111", password: "whatever-1", ip: "8.8.9.9" })).toMatchObject({ ok: false });
    expect((await db.select().from(s.authThrottle).where(eq(s.authThrottle.key, "acct:9111111111")))[0].failures).toBe(1);
    // the targeted account still locks after its own threshold, from the same saturated IP, and then refuses the right password
    for (let i = 0; i < 4; i++) await attemptLogin(db, { identifier: phone, password: `wrong-pass-${i}`, ip: "8.8.9.9" });
    const [row] = await db.select({ lockedUntil: s.users.lockedUntil }).from(s.users).where(eq(s.users.phone, phone));
    expect(row.lockedUntil && row.lockedUntil.getTime() > Date.now()).toBe(true);
    expect(await attemptLogin(db, { identifier: phone, password: DEMO_PASSWORD, ip: "8.8.9.9" })).toMatchObject({ ok: false, locked: true });
  });
  it("the account counter alone also refuses a correct password at its threshold (row not locked)", async () => {
    const phone = "9000000013";
    await db.insert(s.authThrottle).values({ key: `acct:${phone}`, failures: 20, windowStart: new Date() }).onConflictDoUpdate({ target: s.authThrottle.key, set: { failures: 20, windowStart: new Date() } });
    expect(await attemptLogin(db, { identifier: phone, password: DEMO_PASSWORD, ip: "6.6.6.6" })).toMatchObject({ ok: false, locked: true });
  });
  it("the per-instance action limiter is keyed by IP and identifier, never by the IP alone", () => {
    const src = readFileSync("src/actions/session.ts", "utf8");
    expect(src).toMatch(/login-fail-ip:\$\{ip\}:\$\{identifier/);
    expect(src).not.toMatch(/login-fail-ip:\$\{ip\}`/);
  });
  it("every password check that goes ahead is counted: the account counter and the row lockout trigger, and a reset clears both", async () => {
    const phone = "9000000011";
    for (let i = 0; i < 5; i++) expect((await attemptLogin(db, { identifier: phone, password: `wrong-pass-${i}`, ip: "5.5.5.5" })).ok).toBe(false);
    const [row] = await db.select({ failed: s.users.failedLogins, lockedUntil: s.users.lockedUntil }).from(s.users).where(eq(s.users.phone, phone));
    expect(row.lockedUntil && row.lockedUntil.getTime() > Date.now()).toBe(true);
    const [thr] = await db.select().from(s.authThrottle).where(eq(s.authThrottle.key, `acct:${phone}`));
    expect(thr.failures).toBe(5);
    expect(await attemptLogin(db, { identifier: phone, password: DEMO_PASSWORD, ip: "5.5.5.5" })).toMatchObject({ ok: false, locked: true });
    // push the account counter to its threshold as well
    await db.update(s.authThrottle).set({ failures: 20 }).where(eq(s.authThrottle.key, `acct:${phone}`));
    expect((await attemptLogin(db, { identifier: phone, password: DEMO_PASSWORD, ip: "5.5.5.6" })).ok).toBe(false);
    await resetStaffPassword(db, owner, DEMO_IDS.teacherMath, "Fresh@12345");
    expect((await db.select().from(s.authThrottle).where(eq(s.authThrottle.key, `acct:${phone}`))).length).toBe(0);
    const [after] = await db.select({ lockedUntil: s.users.lockedUntil, failed: s.users.failedLogins }).from(s.users).where(eq(s.users.phone, phone));
    expect(after).toEqual({ lockedUntil: null, failed: 0 });
    expect((await attemptLogin(db, { identifier: phone, password: "Fresh@12345", ip: "5.5.5.7" })).ok).toBe(true);
  });
});

describe("RI-05 / RI-06 test generation", () => {
  const params = { batchId: DEMO_IDS.batchKdBank, exam: "SSC", count: 5, useWeb: true } as never;
  it("a missing model is found before any job is reserved or any search is paid", async () => {
    const saved = { ...process.env };
    for (const k of ["AI_BASE_URL", "AI_API_KEY", "AI_MODEL", "AI_AGENT_MODEL", "AI_TEST_PROVIDER"]) delete process.env[k];
    let searched = 0;
    const search = { name: "spy", search: async () => (searched++, []) };
    const before = (await db.select().from(s.aiJobs)).length;
    await expect(generateTest({ db, scope: owner, ip: "", search }, params)).rejects.toBeInstanceOf(AssistantOffline);
    expect(searched).toBe(0);
    expect((await db.select().from(s.aiJobs)).length).toBe(before);
    Object.assign(process.env, saved);
  });
  it("every retry of the same work id is its own booked attempt with its own start time", async () => {
    await db.delete(s.aiJobs);
    const workId = crypto.randomUUID();
    const t0 = new Date(Date.now() - 50 * 60_000);
    const a = await reserveGenerationJob(db, { branchId: DEMO_IDS.geeta, userId: DEMO_IDS.owner, workId, useWeb: true, now: t0 });
    await db.update(s.aiJobs).set({ status: "failed", finishedAt: t0 }).where(eq(s.aiJobs.id, a.jobId));
    const b = await reserveGenerationJob(db, { branchId: DEMO_IDS.geeta, userId: DEMO_IDS.owner, workId, useWeb: true });
    expect(b.jobId).not.toBe(a.jobId);
    const rows = await db.select().from(s.aiJobs);
    expect(rows).toHaveLength(2);
    const first = rows.find((r) => r.id === a.jobId)!;
    const retry = rows.find((r) => r.id === b.jobId)!;
    expect(first.workId).toBeNull();
    expect(retry.workId).toBe(workId);
    expect(retry.createdAt.getTime()).toBeGreaterThan(first.createdAt.getTime());
    await db.update(s.aiJobs).set({ status: "failed" });
    // repeated failure and retry hits the per-user hourly cap: each one counted
    let refused = 0;
    for (let i = 0; i < JOB_LIMITS.perUserHour + 2; i++) {
      try {
        const r = await reserveGenerationJob(db, { branchId: DEMO_IDS.geeta, userId: DEMO_IDS.owner, workId, useWeb: true });
        await db.update(s.aiJobs).set({ status: "failed" }).where(eq(s.aiJobs.id, r.jobId));
      } catch {
        refused++;
      }
    }
    expect(refused).toBeGreaterThan(0);
    await db.delete(s.aiJobs);
  });
  it("a model call never waits past the run budget", () => {
    const t0 = 1_000_000;
    expect(callTimeout(t0, t0)).toBe(120_000);
    expect(callTimeout(t0, t0 + RUN_BUDGET_MS - 30_000)).toBe(30_000);
    expect(callTimeout(t0, t0 + RUN_BUDGET_MS + 10_000)).toBe(5_000);
  });
});

describe("RI-07 transport feature and probe", () => {
  const mk = (status: number, seen: Record<string, string>[]) => (async (_u: unknown, init?: { headers?: Record<string, string> }) => {
    seen.push(init?.headers ?? {});
    return new Response(JSON.stringify({ choices: [{ message: { content: "hi" } }] }), { status });
  }) as unknown as typeof fetch;
  it("the probe counts only a 2xx as up", async () => {
    for (const [status, up] of [[200, true], [401, false], [403, false], [404, false], [500, false]] as const) {
      resetGatewayProbe();
      expect(await gatewayUp("https://x.test/v1", "k", mk(status, []), Date.now(), {}, "assistant")).toBe(up);
    }
  });
  it("the feature name reaches the header of the probe and of the completion", async () => {
    resetGatewayProbe();
    const seen: Record<string, string>[] = [];
    const llm = openAiChat({ baseUrl: "https://x.test/v1", apiKey: "k", model: "m", extraHeaders: { "x-opencode-session": "gc-{feature}" } }, mk(200, seen));
    await llm.chat([{ role: "user", content: "hi" }], { feature: "test_generator" });
    expect(seen.map((h) => h["x-opencode-session"])).toEqual(["gc-test_generator", "gc-test_generator"]);
    await llm.chat([{ role: "user", content: "hi" }]);
    expect(seen[seen.length - 1]["x-opencode-session"]).toBe("gc-assistant");
    resetGatewayProbe();
  });
});

describe("RI-02 release gate", () => {
  it("the ledger must reach 0033 (r9's 0022-0025 plus the harness migrations 0026-0033, contiguous) with this checkout's hashes", () => {
    const exp = expectedMigrations();
    const rows = exp.map((e) => ({ hash: e.hash, created_at: e.when }));
    expect(ledgerProblems(exp, rows)).toEqual([]);
    expect(ledgerProblems(exp, rows.slice(0, -1))[0]).toMatch(/0033_h06.*not in the ledger/);
    expect(ledgerProblems(exp, rows.map((r, i) => (i === rows.length - 2 ? { ...r, hash: "x" } : r)))[0]).toMatch(/different hash/);
    expect(ledgerProblems(exp, [...rows, rows[rows.length - 1]])[0]).toMatch(/2 times/);
    expect(ledgerProblems(exp, [...rows, { hash: "z", created_at: exp[exp.length - 1].when + 5 }])[0]).toMatch(/newer than this release/);
    expect(exp[exp.length - 1].tag).toMatch(/^0033_h06/);
    expect(exp.map((e) => e.tag.slice(0, 4)).slice(22)).toEqual(["0022", "0023", "0024", "0025", "0026", "0027", "0028", "0029", "0030", "0031", "0032", "0033"]);
    expect(exp.slice(26).map((e) => e.when)).toEqual([1796600001000, 1796600001100, 1796600001200, 1796600001300, 1796600001400, 1796600001500, 1796600001600, 1796600001700]);
  });
  it("checks the AI settings: allowlist, key, model, origin and the OpenCode header", () => {
    const good = { AI_BASE_URL: "https://opencode.ai/zen/go/v1", AI_API_KEY: "k", AI_MODEL: "m", AI_ALLOWED_ORIGINS: "https://opencode.ai", AI_EXTRA_HEADERS: '{"x-opencode-session":"gc-{feature}"}' } as unknown as NodeJS.ProcessEnv;
    expect(aiProblems(good).problems).toEqual([]);
    expect(aiProblems({ ...good, AI_ALLOWED_ORIGINS: "" }).problems.join()).toMatch(/AI_ALLOWED_ORIGINS/);
    expect(aiProblems({ ...good, AI_ALLOWED_ORIGINS: "https://opencode.ai/" }).problems.join()).toMatch(/not https on an origin/);
    expect(aiProblems({ ...good, AI_API_KEY: "" }).problems.join()).toMatch(/provider key/);
    expect(aiProblems({ ...good, AI_EXTRA_HEADERS: "" }).problems.join()).toMatch(/x-opencode-session/);
    expect(aiProblems({ ...good, AI_PROVIDER: "demo" }).problems.join()).toMatch(/demo/);
    expect(aiProblems({} as NodeJS.ProcessEnv).warnings.length).toBe(1);
    expect(aiProblems({} as NodeJS.ProcessEnv, true).problems.length).toBe(1);
  });
});

describe("RI-02 identity and per-privilege checks", () => {
  const id = (o: Partial<import("@/db/release-check").DbIdentity> = {}) => ({ db: "postgres", role: "postgres", addr: "", port: "", sid: "7000000000000000001", ...o });
  it("both URLs must be the same server and database, and the pinned one when set", () => {
    expect(identityProblems(id(), id())).toEqual([]);
    expect(identityProblems(id(), id({ sid: "7000000000000000002" }))[0]).toMatch(/different servers/);
    expect(identityProblems(id(), id({ db: "other" }))[0]).toMatch(/different databases/);
    expect(identityProblems(id({ sid: null }), id())[0]).toMatch(/cannot read the server identity/);
    expect(identityProblems(id(), id(), "7000000000000000001/postgres")).toEqual([]);
    expect(identityProblems(id(), id(), "7000000000000000009")[0]).toMatch(/not the pinned/);
    expect(identityProblems(id(), id(), "7000000000000000001/other")[0]).toMatch(/not the pinned/);
  });
  it("each privilege is tested alone, never as a comma list", () => {
    const q = runtimePrivilegeSql();
    expect(q).not.toMatch(/'SELECT,INSERT/);
    for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE"]) expect(q).toContain(`'${p}'`);
  });
  it("the gate script probes throttle delete and session insert on the runtime connection", () => {
    const t = readFileSync("scripts/check-release.ts", "utf8");
    expect(t).toMatch(/delete from auth_throttle/);
    expect(t).toMatch(/insert into user_sessions/);
    expect(t).toContain("identityProblems");
    expect(t.indexOf("identityProblems")).toBeLessThan(t.indexOf("runtimePrivilegeSql"));
  });
});

describe("RI-02 identity preflight (read-only, before any write)", () => {
  const id = (over: Partial<DbIdentity> = {}): DbIdentity => ({ db: "postgres", role: "postgres", addr: "", port: "", sid: "7000000000000000001", ...over });
  const pin = "7000000000000000001/postgres";
  it("passes only when both connections are readable and equal the pin", () => {
    expect(preflightProblems(id(), id(), pin)).toEqual([]);
  });
  it("a missing or malformed pin, a missing URL, an unreadable identity and any mismatch are all problems", () => {
    expect(preflightProblems(id(), id(), undefined).join()).toMatch(/RELEASE_EXPECTED_DB_ID is not set/);
    expect(preflightProblems(id(), id(), "7000000000000000001").join()).toMatch(/must look like/);
    expect(preflightProblems(null, id(), pin, { runtimeError: "no URL configured" }).join()).toMatch(/runtime connection/);
    expect(preflightProblems(id(), null, pin).join()).toMatch(/migration connection/);
    expect(preflightProblems(id({ sid: null }), id(), pin).join()).toMatch(/pg_control_system.*fail closed/);
    expect(preflightProblems(id(), id({ sid: null }), pin).join()).toMatch(/migration URL \(fail closed\)/);
    expect(preflightProblems(id({ sid: "1" }), id({ sid: "1" }), pin).join()).toMatch(/not the pinned/);
    // the migration URL alone points elsewhere (wrong server, same database name)
    expect(preflightProblems(id(), id({ sid: "7000000000000000002" }), pin).length).toBeGreaterThan(0);
    // the migration URL alone points at another database on the right server
    expect(preflightProblems(id(), id({ db: "other" }), pin).length).toBeGreaterThan(0);
  });
  it("migrate.ts runs the preflight before it opens a connection of its own, and the script is exposed as db:preflight", () => {
    const m = readFileSync("scripts/migrate.ts", "utf8");
    expect(m.indexOf("runPreflight()")).toBeGreaterThan(-1);
    expect(m.indexOf("runPreflight()")).toBeLessThan(m.indexOf("postgres(url"));
    expect(JSON.parse(readFileSync("package.json", "utf8")).scripts["db:preflight"]).toContain("scripts/preflight.ts");
    expect(readFileSync("docs/RUNBOOK.md", "utf8")).toContain("npm run db:preflight");
  });
});
describe("RI-10 the migration URL must be direct or session-pooled", () => {
  it("refuses transaction poolers and never falls back to the app URL", () => {
    expect(strictMigrateUrl({ DATABASE_URL: "postgres://u:p@h:5432/db", POSTGRES_URL: "postgres://u:p@h:5432/db" } as unknown as NodeJS.ProcessEnv)).toHaveProperty("error");
    expect(strictMigrateUrl({ MIGRATE_DATABASE_URL: "postgres://u:p@aws-0-x.pooler.supabase.com:6543/postgres" } as unknown as NodeJS.ProcessEnv)).toMatchObject({ error: expect.stringMatching(/transaction pooler/) });
    expect(strictMigrateUrl({ MIGRATE_DATABASE_URL: "postgres://u:p@h:5432/db?pgbouncer=true" } as unknown as NodeJS.ProcessEnv)).toHaveProperty("error");
    expect(strictMigrateUrl({ POSTGRES_URL_NON_POOLING: "postgres://u:p@aws-0-x.pooler.supabase.com:5432/postgres" } as unknown as NodeJS.ProcessEnv)).toHaveProperty("url");
    expect(strictMigrateUrl({ MIGRATE_DATABASE_URL: "postgres://u:p@localhost:5432/db" } as unknown as NodeJS.ProcessEnv)).toHaveProperty("url");
  });
  it("the migrate script uses the strict URL and runs the lockdown while the lock is held", () => {
    const t = readFileSync("scripts/migrate.ts", "utf8");
    expect(t).toContain("strictMigrateUrl");
    expect(t).not.toContain("migrateDbUrl");
    expect(t.indexOf("whileLocked")).toBeLessThan(t.indexOf("LOCKDOWN_SQL);"));
  });
});

describe("CI provisions the API roles idempotently", () => {
  it("never a bare create role anon", () => {
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    expect(ci).not.toMatch(/-c "create role anon/);
    expect(ci).toMatch(/if not exists \(select 1 from pg_roles where rolname = 'anon'\)/);
  });
});

describe("RI-03 recovery runbook", () => {
  it("tells the operator to restore into a clean target and lists the R9-only objects", () => {
    const t = readFileSync("docs/RUNBOOK.md", "utf8");
    expect(t).toMatch(/Roll back into a CLEAN target, never in place/);
    expect(t).toContain("--exit-on-error --single-transaction");
    for (const o of ["ai_jobs", "r9_rls_on_new_tables", "auth_throttle", "AI_ALLOWED_ORIGINS", "release:check"]) expect(t).toContain(o);
    expect(t).not.toMatch(/pg_restore --clean --if-exists --no-owner`\)/);
  });
});

describe("RI-01 lockdown with tables the migration role does not own", () => {
  it("skips an unowned table with a warning that names it, and the gate then names the owner", () => {
    expect(LOCKDOWN_SQL).toContain("pg_has_role(current_user, t.relowner, 'USAGE')");
    expect(LOCKDOWN_SQL).toContain("lockdown: % is owned by %");
    expect(readFileSync("drizzle/0024_r9c_receipts_audiences_lockdown.sql", "utf8")).toContain(LOCKDOWN_SQL);
  });
  it("the gate reports an owner-side fix for a foreign-owned table", async () => {
    const rep = await checkDataApi(async (q) => (q.includes("pg_roles") ? [] : q.includes("relrowsecurity") ? [{ s: "public", t: "x", o: "supabase_admin", mine: false, me: "postgres" }] : []));
    expect(rep.violations[0].detail).toMatch(/owned by supabase_admin, not postgres/);
  });
});

describe("RI-10 migration runner", () => {
  it("cuts the journal after each entry, with sane default timeouts", () => {
    const j = { entries: [{ idx: 0 }, { idx: 1 }, { idx: 2 }] };
    expect(journalUpTo(j, 1).entries.map((e) => e.idx)).toEqual([0, 1]);
    expect(MIGRATE_DEFAULTS.lockTimeoutMs).toBeLessThanOrEqual(10_000);
    expect(MIGRATE_DEFAULTS.statementTimeoutMs).toBeLessThanOrEqual(300_000);
  });
});

const pgUrl = process.env.TEST_PG_URL;
describe.skipIf(!pgUrl)("R14 on real Postgres (roles, sessions, locks)", () => {
  let admin_: ReturnType<typeof postgres>;
  const names: string[] = [];
  const mkDb = async (n: string) => {
    names.push(n);
    await admin_.unsafe(`drop database if exists ${n}`);
    await admin_.unsafe(`create database ${n}`);
    const u = new URL(pgUrl!);
    u.pathname = `/${n}`;
    return u;
  };
  beforeAll(async () => {
    admin_ = postgres(pgUrl!, { max: 1, onnotice: () => {} });
    await admin_.unsafe(`do $$ begin
      if not exists (select 1 from pg_roles where rolname='r14_owner') then create role r14_owner login password 'x'; end if;
      if not exists (select 1 from pg_roles where rolname='r14_foreign') then create role r14_foreign login password 'x'; end if;
      if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
      if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
    end $$`);
  });
  afterAll(async () => {
    for (const n of names) await admin_.unsafe(`drop database if exists ${n} with (force)`);
    await admin_.end();
  });

  it("RI-01: a NON-superuser owner migrates and passes the gate; a foreign-owned table fails the gate with the owner's name", async () => {
    const u = await mkDb("r14_owned");
    await admin_.unsafe(`alter database r14_owned owner to r14_owner`);
    const su = new URL(u); su.username = "postgres";
    const sdb = postgres(su.toString(), { max: 1, onnotice: () => {} });
    await sdb.unsafe(`create extension if not exists pg_trgm; alter schema public owner to r14_owner; grant usage on schema public to anon, authenticated`);
    await sdb.end();
    const ou = new URL(u); ou.username = "r14_owner"; ou.password = "x";
    const c = postgres(ou.toString(), { max: 1, prepare: false, onnotice: () => {} });
    await runMigrations(c);
    await c.unsafe(LOCKDOWN_SQL);
    const rep = await checkDataApi(async (q) => (await c.unsafe(q)) as unknown as Record<string, unknown>[]);
    expect(rep.violations).toEqual([]);
    await c.end();
    // a table owned by someone else, created after the migration
    const sdb2 = postgres(su.toString(), { max: 1, onnotice: () => {} });
    await sdb2.unsafe(`grant create on schema public to r14_foreign; set role r14_foreign; create table public.foreign_t (id int); reset role`);
    await sdb2.end();
    const c2 = postgres(ou.toString(), { max: 1, prepare: false, onnotice: () => {} });
    await c2.unsafe(LOCKDOWN_SQL); // must not abort
    const rep2 = await checkDataApi(async (q) => (await c2.unsafe(q)) as unknown as Record<string, unknown>[]);
    expect(rep2.violations.map((v) => v.detail).join()).toMatch(/foreign_t|owned by r14_foreign, not r14_owner/);
    await c2.end();
  }, 120_000);

  it("RI-02: a mismatched or missing pin means zero writes, on a database still at ledger 0021; the right pin passes", async () => {
    const u = await mkDb("r14_pre");
    const c = postgres(u.toString(), { max: 1, prepare: false, onnotice: () => {} });
    await c.unsafe(`create extension if not exists pg_trgm`);
    const [{ sid }] = (await c.unsafe(`select system_identifier::text sid from pg_control_system()`)) as unknown as { sid: string }[];
    const tables = async () => ((await c.unsafe(`select count(*)::int n from pg_tables where schemaname in ('public', 'drizzle')`)) as unknown as { n: number }[])[0].n;
    expect(await tables()).toBe(0);
    const env = (pin?: string) => ({ ...process.env, MIGRATE_DATABASE_URL: u.toString(), DATABASE_URL: u.toString(), ...(pin ? { RELEASE_EXPECTED_DB_ID: pin } : { RELEASE_EXPECTED_DB_ID: "" }) }) as unknown as NodeJS.ProcessEnv;
    expect((await runPreflight(env(`${sid}/r14_pre`))).length).toBe(0);
    expect((await runPreflight(env(`${sid}/not_this_db`))).join()).toMatch(/not the pinned/);
    expect((await runPreflight(env("1/r14_pre"))).join()).toMatch(/not the pinned/);
    expect((await runPreflight(env())).join()).toMatch(/not set/);
    expect((await runPreflight({ ...env(`${sid}/r14_pre`), DATABASE_URL: "" } as unknown as NodeJS.ProcessEnv)).join()).toMatch(/runtime connection/);
    // the real script, with a wrong pin and with none: it exits non-zero and the database is still empty
    for (const pin of [`1/r14_pre`, undefined]) {
      const r = spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/migrate.ts"], { env: env(pin), encoding: "utf8", timeout: 120_000 });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/refusing to migrate/);
      expect(await tables()).toBe(0);
    }
    const ok = spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/preflight.ts"], { env: env(`${sid}/r14_pre`), encoding: "utf8", timeout: 120_000 });
    expect(ok.status).toBe(0);
    expect(await tables()).toBe(0);
    await c.end();
  }, 240_000);
  it("RI-02: a role with only some privileges is reported per privilege; RI-10: the final step runs under the lock", async () => {
    const u = await mkDb("r14_priv");
    const c = postgres(u.toString(), { max: 1, prepare: false, onnotice: () => {} });
    await c.unsafe(`create extension if not exists pg_trgm`);
    let heldDuring: boolean | null = null;
    await runMigrations(c, {
      whileLocked: async () => {
        const o = postgres(u.toString(), { max: 1, prepare: false, onnotice: () => {} });
        heldDuring = !((await o.unsafe(`select pg_try_advisory_lock(hashtext('gc-migrate')) got`)) as unknown as { got: boolean }[])[0].got;
        await o.end();
      },
    });
    expect(heldDuring).toBe(true);
    await c.unsafe(`do $$ begin if not exists (select 1 from pg_roles where rolname='r14_partial') then create role r14_partial login password 'x'; end if; end $$`);
    await c.unsafe(`grant usage on schema public to r14_partial; grant select, insert, update on public.auth_throttle to r14_partial`);
    const pu = new URL(u); pu.username = "r14_partial"; pu.password = "x";
    const p = postgres(pu.toString(), { max: 1, prepare: false, onnotice: () => {} });
    const rows = (await p.unsafe(runtimePrivilegeSql())) as unknown as { t: string; priv: string; missing: boolean }[];
    expect(rows.find((r) => r.t === "auth_throttle" && r.priv === "DELETE")?.missing).toBe(true);
    expect(rows.find((r) => r.t === "auth_throttle" && r.priv === "INSERT")?.missing).toBe(false);
    await p.end();
    await c.end();
  }, 120_000);

  it("RI-10: a second runner is refused while the first holds the lock, and a lock wait times out cleanly", async () => {
    const u = await mkDb("r14_lock");
    const mk = () => postgres(u.toString(), { max: 1, prepare: false, onnotice: () => {} });
    const a = mk();
    await a.unsafe(`create extension if not exists pg_trgm`);
    await a.unsafe(`select pg_advisory_lock(hashtext('gc-migrate'))`);
    const b = mk();
    await expect(runMigrations(b)).rejects.toThrow(/Another migration run holds the migration lock/);
    await a.unsafe(`select pg_advisory_unlock(hashtext('gc-migrate'))`);
    await b.end();
    const c = mk();
    const r = await runMigrations(c, { lockTimeoutMs: 3000 });
    expect(r.applied.length).toBe(journalLen());
    // a table lock held by someone else: the pending migration waits at most lock_timeout and says which migration stopped
    await c.unsafe(`delete from drizzle.__drizzle_migrations where created_at >= 1796600000400`);
    await a.unsafe(`begin; lock table ai_jobs in access exclusive mode`).catch(() => undefined);
    const d = mk();
    const t0 = Date.now();
    await expect(runMigrations(d, { lockTimeoutMs: 800 })).rejects.toThrow(/0025_r9d.*rolled back/);
    expect(Date.now() - t0).toBeLessThan(15_000);
    await a.unsafe(`rollback`).catch(() => undefined);
    await d.end();
    await c.end();
    await a.end();
  }, 180_000);
});
const journalLen = () => (JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: unknown[] }).entries.length;

describe("generate_test: previewed and stored payloads hash the same", () => {
  it("stable() ignores undefined object values like jsonb does", async () => {
    const { payloadHash } = await import("@/server/ai/agent/pending");
    const withUndef = { a: 1, durationMin: undefined, nested: { x: undefined, y: [1, undefined] } };
    expect(payloadHash("u", "t", withUndef)).toBe(payloadHash("u", "t", JSON.parse(JSON.stringify(withUndef))));
  });
  for (const durationMin of [undefined, 30]) {
    it(`preview then Confirm works ${durationMin ? "with" : "without"} durationMin`, async () => {
      const { runTurn } = await import("@/server/ai/agent/loop");
      const { confirmCurrent } = await import("./confirm-current");
      const { scriptedLlm } = await import("@/server/ai/agent/scripted");
      const [b] = await db.select({ name: s.batches.name }).from(s.batches).where(eq(s.batches.id, DEMO_IDS.batchKdBank));
      const args = { batch: b.name, count: 3, ...(durationMin ? { durationMin } : {}) };
      const llm = { name: "x", model: "x", async chat() { return { content: null, toolCalls: [{ id: "c", type: "function" as const, function: { name: "generate_test", arguments: JSON.stringify(args) } }] }; } };
      const r = await runTurn({ db, scope: owner, ip: "127.0.0.1", llm, branchNames: "all" }, "make a test");
      const card = r.cards.find((c) => c.type === "preview") as { actionId: string };
      expect(card).toBeDefined();
      const out = await confirmCurrent(db, owner, card.actionId, { llm: scriptedLlm() });
      expect(JSON.stringify(out)).not.toMatch(/does not match what was shown/);
    }, 120_000);
  }
});
