/**
 * WP-03 rights churn through the REAL download route handler (creation -> staging -> save -> GET).
 * `getUser`, `getDb` and the demo-mode flag are the only seams mocked: everything else (session row, authority loading, ACL, live batch
 * predicates, source digest, integrity, audit) is the production path.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import type { DB } from "@/db";
import { auditLog, batches, batchTeachers, branches, testQuestions, tests, userSessions, users } from "@/db/schema";
import { harnessArtifacts } from "@/db/harness/artifacts";
import { createArtifact } from "@/server/harness/artifacts/service";
import { purgeArtifacts } from "@/server/harness/artifacts/store";
import { authorityFor, freshDb, ids, REVOKE_BATCH, seedTest, stage, STABLE_BATCH } from "./artifacts-helpers";

type U = { id: string; name: string; role: string; sessionId: string; sessionVersion: number };
const h = vi.hoisted(() => ({ db: null as unknown, user: null as null | undefined | U, demo: true }));
vi.mock("@/lib/auth", () => ({ getUser: async () => { if (h.user === undefined) throw new Error("session store down"); return h.user; }, clientIp: async () => "127.0.0.1" }));
vi.mock("@/db", async (orig) => ({ ...(await orig<typeof import("@/db")>()), getDb: async () => h.db, isDemoMode: () => h.demo }));

let db: DB;
let GET: typeof import("@/app/api/harness/artifacts/[id]/route").GET;
const SID = "00000000-0000-4000-8000-00000000f001";

const as = (id: string | null, role = "teacher", sessionVersion = 1) => { h.user = id ? { id, name: "Test", role, sessionId: SID, sessionVersion } : null; };
const get = (id: string) => GET(new Request("http://x/api/harness/artifacts/" + id), { params: Promise.resolve({ id }) });
const body = async (r: Response) => JSON.stringify(await r.clone().json().catch(() => null));
const downloads = async (id: string) => (await db.select().from(auditLog).where(eq(auditLog.action, "harness.artifact.download"))).filter((x) => x.entityId === id).length;

beforeAll(async () => {
  ({ db } = await freshDb());
  h.db = db;
  ({ GET } = await import("@/app/api/harness/artifacts/[id]/route"));
});
beforeEach(() => { delete process.env.HARNESS_ENABLED; h.demo = true; });
afterAll(() => { delete process.env.HARNESS_ENABLED; });

async function made(o: Parameters<typeof stage>[1] = {}, kind: "pdf" | "csv" = "pdf") {
  return createArtifact(db, authorityFor, { kind, name: "Private title Asha Verma", manifest: await stage(db, o) });
}

describe("download route: the happy path and uniform denial", () => {
  it("the owner downloads: no-store, generic filename, fixed content type, sandbox CSP with frame-ancestors none, one audit row", async () => {
    const a = await made({}, "csv");
    as(ids.teacherMath);
    const r = await get(a.artifactId);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(r.headers.get("content-disposition")).toMatch(/^attachment; filename="document-[0-9a-f]{8}\.csv"$/);
    expect(r.headers.get("content-disposition")).not.toContain("Asha");
    expect(r.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await r.text()).toContain("Gaurav Classes. Internal.");
    expect(await downloads(a.artifactId)).toBe(1);
  });
  it("H3-12: unauthenticated is 401; every object denial is the SAME 404 (no existence oracle)", async () => {
    const a = await made();
    as(null);
    expect((await get(a.artifactId)).status).toBe(401);
    as(ids.teacherEnglish); // signed in, not in the ACL
    const denied = await get(a.artifactId);
    const unknown = await get("art_00000000-0000-4000-8000-000000000000");
    const malformed = await get("../../etc/passwd");
    for (const r of [denied, unknown, malformed]) {
      expect(r.status).toBe(404);
      expect(r.headers.get("cache-control")).toBe("private, no-store");
    }
    expect(await body(denied)).toBe(await body(unknown));
    expect(await body(denied)).toBe(await body(malformed));
    as(ids.student, "student");
    expect((await get(a.artifactId)).status).toBe(404);
  });
  it("H3N-09: a session store failure is a typed no-store 503, not an escaped error", async () => {
    h.user = undefined;
    const r = await get("art_00000000-0000-4000-8000-000000000000");
    expect(r.status).toBe(503);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("rights churn blocks later downloads through creation plus the real route", () => {
  it("a document stops downloading after the teacher is reassigned off the batch, and works again when restored", async () => {
    const a = await made({ batch: REVOKE_BATCH });
    as(ids.teacherMath);
    expect((await get(a.artifactId)).status).toBe(200);
    await db.delete(batchTeachers).where(and(eq(batchTeachers.batchId, REVOKE_BATCH), eq(batchTeachers.teacherId, ids.teacherMath)));
    expect((await get(a.artifactId)).status).toBe(404);
    await db.insert(batchTeachers).values({ batchId: REVOKE_BATCH, teacherId: ids.teacherMath });
    expect((await get(a.artifactId)).status).toBe(200);
  });
  it("a role downgrade, a deactivated account and a disabled harness are denied", async () => {
    const a = await made();
    as(ids.teacherMath);
    await db.update(users).set({ role: "student" }).where(eq(users.id, ids.teacherMath));
    expect((await get(a.artifactId)).status).toBe(404);
    const audit = (await db.select().from(auditLog).where(eq(auditLog.action, "harness.artifact.denied"))).filter((x) => x.entityId === a.artifactId);
    expect(audit.length).toBeGreaterThan(0);
    await db.update(users).set({ role: "teacher" }).where(eq(users.id, ids.teacherMath));
    await db.update(users).set({ active: false }).where(eq(users.id, ids.teacherMath));
    expect((await get(a.artifactId)).status).toBe(404);
    await db.update(users).set({ active: true }).where(eq(users.id, ids.teacherMath));
    expect((await get(a.artifactId)).status).toBe(200);
    process.env.HARNESS_ENABLED = "0";
    expect((await get(a.artifactId)).status).toBe(404);
  });
  it("an inactive batch or an inactive branch denies the file", async () => {
    const a = await made();
    as(ids.teacherMath);
    await db.update(batches).set({ active: false }).where(eq(batches.id, STABLE_BATCH));
    expect((await get(a.artifactId)).status).toBe(404);
    await db.update(batches).set({ active: true }).where(eq(batches.id, STABLE_BATCH));
    expect((await get(a.artifactId)).status).toBe(200);
    await db.update(branches).set({ active: false }).where(eq(branches.id, ids.geeta));
    expect((await get(a.artifactId)).status).toBe(404);
    await db.update(branches).set({ active: true }).where(eq(branches.id, ids.geeta));
    expect((await get(a.artifactId)).status).toBe(200);
  });
  it("a revised question, a withdrawn or re-assigned test, a status change and a results publication each deny the old file", async () => {
    as(ids.teacherMath);
    const fresh = async (kind: "paper" | "key" = "paper") => { const tid = await seedTest(db); return { tid, a: await made({ contentKind: kind, testId: tid }) }; };
    let x = await fresh();
    expect((await get(x.a.artifactId)).status).toBe(200);
    await db.update(testQuestions).set({ body: "REVISED" }).where(eq(testQuestions.testId, x.tid));
    expect((await get(x.a.artifactId)).status).toBe(404);
    x = await fresh("key");
    await db.update(tests).set({ deletedAt: new Date() }).where(eq(tests.id, x.tid));
    expect((await get(x.a.artifactId)).status).toBe(404);
    x = await fresh();
    await db.update(tests).set({ batchId: ids.batchKdBank }).where(eq(tests.id, x.tid));
    expect((await get(x.a.artifactId)).status).toBe(404);
    x = await fresh();
    await db.update(tests).set({ status: "draft" }).where(eq(tests.id, x.tid));
    expect((await get(x.a.artifactId)).status).toBe(404);
    x = await fresh("key");
    await db.update(tests).set({ resultsPublishedAt: new Date() }).where(eq(tests.id, x.tid));
    expect((await get(x.a.artifactId)).status).toBe(404);
  });
  it("a revoked session or a bumped session version is a 401 on a real database (the session is checked in the release transaction)", async () => {
    h.demo = false;
    await db.insert(userSessions).values({ id: SID, userId: ids.teacherMath });
    const a = await made();
    as(ids.teacherMath);
    expect((await get(a.artifactId)).status).toBe(200);
    as(ids.teacherMath, "teacher", 2); // the session cookie was issued for another version
    expect((await get(a.artifactId)).status).toBe(401);
    as(ids.teacherMath);
    await db.update(userSessions).set({ revokedAt: new Date() }).where(eq(userSessions.id, SID));
    expect((await get(a.artifactId)).status).toBe(401);
    expect(await downloads(a.artifactId)).toBe(1);
    await db.delete(userSessions).where(eq(userSessions.id, SID));
  });
});

describe("integrity and audit failures are typed, no-store responses", () => {
  it("a tampered row is 503 and a tombstone is 404, never an uncaught error", async () => {
    const a = await made({}, "csv");
    as(ids.teacherMath);
    const [row] = await db.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, a.artifactId));
    await db.update(harnessArtifacts).set({ content: Buffer.alloc(row.bytes, 120) }).where(eq(harnessArtifacts.id, a.artifactId)); // same length, different bytes
    const bad = await get(a.artifactId);
    expect(bad.status).toBe(503);
    expect(bad.headers.get("cache-control")).toBe("private, no-store");
    expect(await body(bad)).toContain("temporarily unavailable");
    await db.update(harnessArtifacts).set({ content: row.content }).where(eq(harnessArtifacts.id, a.artifactId));
    expect((await get(a.artifactId)).status).toBe(200);
    await purgeArtifacts(db, new Date(Date.now() + 400 * 86400_000), 200);
    expect((await db.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, a.artifactId)))[0].status).toBe("deleted");
    expect((await get(a.artifactId)).status).toBe(404);
  });
  it("a failed audit write denies delivery (fail closed) instead of silently releasing the file", async () => {
    const a = await made({}, "csv");
    as(ids.teacherMath);
    const real = db;
    const failAudit = (d: object): object => new Proxy(d, {
      get(t, p) {
        if (p === "insert") return (tbl: unknown) => { if (tbl === auditLog) throw new Error("audit down"); return (t as DB).insert(tbl as never); };
        if (p === "transaction") return (cb: (tx: object) => unknown, cfg?: unknown) => (t as DB).transaction(((tx: object) => cb(failAudit(tx))) as never, cfg as never);
        const v = Reflect.get(t, p, t);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    h.db = failAudit(real as object);
    const r = await get(a.artifactId);
    h.db = real;
    expect(r.status).toBe(503);
    expect(await r.text()).not.toContain("tests.manage");
    expect(await downloads(a.artifactId)).toBe(0);
    expect((await get(a.artifactId)).status).toBe(200);
  });
});
