/**
 * WP-03 rights churn through the REAL download route handler (creation -> staging -> storage -> GET), plus the storage adapter and runtime.
 * `getUser` and `getDb` are the only seams mocked: everything else (authority loading, ACL, source permission, live batch predicates,
 * integrity, audit) is the production path.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import type { DB } from "@/db";
import { auditLog, batchTeachers, users } from "@/db/schema";
import { harnessArtifacts } from "@/db/harness/artifacts";
import type { AuthorityLoader } from "@/server/harness/core/contract";
import { memoryBucket, singleBucket, supabaseBucket, type ArtifactBucket } from "@/server/harness/artifacts/bucket";
import { createArtifact } from "@/server/harness/artifacts/service";
import { LIMITS } from "@/server/harness/artifacts/limits";
import { demoSpec, freshDb, ids, REVOKE_BATCH, stage } from "./artifacts-helpers";

const h = vi.hoisted(() => ({ db: null as unknown, user: null as null | { id: string; name: string; role: string }, resolve: null as unknown }));
vi.mock("@/lib/auth", () => ({ getUser: async () => h.user, clientIp: async () => "127.0.0.1" }));
vi.mock("@/db", async (orig) => ({ ...(await orig<typeof import("@/db")>()), getDb: async () => h.db }));
vi.mock("@/server/harness/artifacts/runtime", async (orig) => ({ ...(await orig<typeof import("@/server/harness/artifacts/runtime")>()), artifactResolver: () => h.resolve }));

let db: DB;
let loader: AuthorityLoader;
let bucket: ReturnType<typeof memoryBucket>;
let GET: typeof import("@/app/api/harness/artifacts/[id]/route").GET;

const as = (id: string | null, role = "teacher") => { h.user = id ? { id, name: "Test", role } : null; };
const get = (id: string) => GET(new Request("http://x/api/harness/artifacts/" + id), { params: Promise.resolve({ id }) });
const body = async (r: Response) => JSON.stringify(await r.clone().json().catch(() => null));

beforeAll(async () => {
  ({ db, loader } = await freshDb());
  h.db = db;
  ({ GET } = await import("@/app/api/harness/artifacts/[id]/route"));
});
beforeEach(() => {
  bucket = memoryBucket();
  h.resolve = singleBucket(bucket);
  delete process.env.HARNESS_ENABLED;
});
afterAll(() => {
  delete process.env.HARNESS_ENABLED;
});

async function made(o: Parameters<typeof stage>[2] = {}, kind: "pdf" | "csv" | "html" = "pdf") {
  return createArtifact(db, bucket, { spec: demoSpec(), kind, name: "Private title Asha Verma", manifest: await stage(db, loader, o) });
}
const adminReport = { actor: ids.adminGeeta, perm: "fees.view" as const, rights: [{ kind: "branch" as const, id: ids.geeta }] };

describe("download route: the happy path and uniform denial", () => {
  it("the owner downloads: no-store, generic filename, fixed content type, sandbox CSP with frame-ancestors none", async () => {
    const a = await made({}, "html");
    as(ids.teacherMath);
    const r = await get(a.artifactId);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(r.headers.get("content-disposition")).toMatch(/^attachment; filename="document-[0-9a-f]{8}\.html"$/);
    expect(r.headers.get("content-disposition")).not.toContain("Asha");
    expect(r.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await r.text())).toContain("Gaurav Classes. Internal.");
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, "harness.artifact.download"));
    expect(audits.some((x) => x.entityId === a.artifactId)).toBe(true);
  });
  it("H3-12: unauthenticated is 401; every object denial is the SAME 404 (no existence oracle)", async () => {
    const a = await made();
    as(null);
    expect((await get(a.artifactId)).status).toBe(401);
    as(ids.teacherEnglish); // signed in, not in the ACL
    const denied = await get(a.artifactId);
    as(ids.teacherEnglish);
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
});

describe("H3-01: rights churn blocks later downloads through creation plus the real route", () => {
  it("an admin's fee report stops downloading after a role downgrade to teacher, and works again when restored", async () => {
    const a = await made(adminReport);
    as(ids.adminGeeta, "branch_admin");
    expect((await get(a.artifactId)).status).toBe(200);
    await db.update(users).set({ role: "teacher" }).where(eq(users.id, ids.adminGeeta));
    expect((await get(a.artifactId)).status).toBe(404); // owner is still in the ACL and still holds assistant.use: only the SOURCE permission blocks it
    const audit = (await db.select().from(auditLog).where(eq(auditLog.action, "harness.artifact.denied"))).filter((x) => x.entityId === a.artifactId);
    expect(audit.some((x) => (x.details as { why?: string }).why === "source_permission")).toBe(true);
    await db.update(users).set({ role: "branch_admin" }).where(eq(users.id, ids.adminGeeta));
    expect((await get(a.artifactId)).status).toBe(200);
  });
  it("a batch-sourced document stops downloading after the teacher is reassigned off the batch", async () => {
    const a = await made({ rights: [{ kind: "batch", id: REVOKE_BATCH }] });
    as(ids.teacherMath);
    expect((await get(a.artifactId)).status).toBe(200);
    await db.delete(batchTeachers).where(and(eq(batchTeachers.batchId, REVOKE_BATCH), eq(batchTeachers.teacherId, ids.teacherMath)));
    expect((await get(a.artifactId)).status).toBe(404);
    expect(bucket.objects.size).toBe(1); // access was revoked, the stored bytes were not touched
    await db.insert(batchTeachers).values({ batchId: REVOKE_BATCH, teacherId: ids.teacherMath });
    expect((await get(a.artifactId)).status).toBe(200);
  });
  it("a deactivated account and a disabled harness are denied", async () => {
    const a = await made();
    as(ids.teacherMath);
    await db.update(users).set({ active: false }).where(eq(users.id, ids.teacherMath));
    expect((await get(a.artifactId)).status).toBe(404);
    await db.update(users).set({ active: true }).where(eq(users.id, ids.teacherMath));
    expect((await get(a.artifactId)).status).toBe(200);
    process.env.HARNESS_ENABLED = "0";
    expect((await get(a.artifactId)).status).toBe(404);
  });
  it("papers and keys are separate content: a named co-teacher reads both only with the live source rights; an outsider reads neither", async () => {
    const paper = await made({ contentKind: "paper", extra: [ids.teacherPhysics] });
    const key = await made({ contentKind: "key", extra: [ids.teacherPhysics] });
    as(ids.teacherPhysics);
    expect((await get(paper.artifactId)).status).toBe(200);
    expect((await get(key.artifactId)).status).toBe(200);
    await db.delete(batchTeachers).where(and(eq(batchTeachers.batchId, ids.batchGnScience12), eq(batchTeachers.teacherId, ids.teacherPhysics)));
    expect((await get(paper.artifactId)).status).toBe(404);
    expect((await get(key.artifactId)).status).toBe(404);
    await db.insert(batchTeachers).values({ batchId: ids.batchGnScience12, teacherId: ids.teacherPhysics });
    as(ids.teacherCommerce);
    expect((await get(paper.artifactId)).status).toBe(404);
    expect((await get(key.artifactId)).status).toBe(404);
  });
});

describe("H3-12: storage and integrity failures are typed, no-store responses", () => {
  it("a storage outage, an unknown recorded bucket and a corrupted object are 503, never an uncaught error", async () => {
    const a = await made({}, "csv");
    as(ids.teacherMath);
    const orig = bucket.get;
    bucket.get = async () => { throw new Error("storage down"); };
    const down = await get(a.artifactId);
    expect(down.status).toBe(503);
    expect(down.headers.get("cache-control")).toBe("private, no-store");
    expect(await body(down)).toContain("temporarily unavailable");
    bucket.get = orig;
    h.resolve = singleBucket(memoryBucket("some-other-bucket"));
    expect((await get(a.artifactId)).status).toBe(503);
    h.resolve = singleBucket(bucket);
    const k = [...bucket.objects.keys()][0];
    bucket.objects.set(k, Buffer.from("tampered"));
    expect((await get(a.artifactId)).status).toBe(503);
    bucket.objects.delete(k);
    expect((await get(a.artifactId)).status).toBe(404);
  });
  it("a failed audit write denies delivery (fail closed) instead of silently releasing the file", async () => {
    const a = await made({}, "csv");
    as(ids.teacherMath);
    const real = db;
    const failAudit = (d: object): object => new Proxy(d, {
      get(t, p) {
        if (p === "insert") return (tbl: unknown) => { if (tbl === auditLog) throw new Error("audit down"); return (t as DB).insert(tbl as never); };
        if (p === "transaction") return (cb: (tx: object) => unknown) => (t as DB).transaction(((tx: object) => cb(failAudit(tx))) as never);
        const v = Reflect.get(t, p, t);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    h.db = failAudit(real as object);
    const r = await get(a.artifactId);
    h.db = real;
    expect(r.status).toBe(503);
    expect(await r.text()).not.toContain("tests.manage");
    expect((await get(a.artifactId)).status).toBe(200);
  });
});

describe("H3-05: durable storage is required with a real database", () => {
  it("artifactBucket refuses a process-local bucket when DATABASE_URL is set and no Supabase storage is configured; the demo DB may use memory", async () => {
    const { artifactBucket, StorageNotConfigured } = await vi.importActual<typeof import("@/server/harness/artifacts/runtime")>("@/server/harness/artifacts/runtime");
    const save = { ...process.env };
    try {
      delete process.env.SUPABASE_URL;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      delete process.env.POSTGRES_URL;
      delete process.env.DATABASE_URL;
      expect(artifactBucket().name).toBe("harness-artifacts-demo");
      process.env.DATABASE_URL = "postgres://u:p@localhost:5432/x";
      expect(() => artifactBucket()).toThrow(StorageNotConfigured);
      process.env.SUPABASE_URL = "https://example.supabase.co";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "k";
      expect(artifactBucket().name).toBe("example.supabase.co/harness-artifacts");
    } finally {
      for (const k of ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "POSTGRES_URL", "DATABASE_URL"]) { if (save[k] === undefined) delete process.env[k]; else process.env[k] = save[k]; }
    }
  });
});

describe("H3-02 / H3-05: the Supabase adapter verifies the bucket and only treats an explicit absence as absence", () => {
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  function fakeFetch(opts: { info?: unknown; infoStatus?: number; del?: Response; get?: Response }) {
    const calls: string[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      const m = init?.method ?? "GET";
      calls.push(`${m} ${url}`);
      if (url.endsWith("/storage/v1/bucket/harness-artifacts")) return json({ id: "harness-artifacts", ...((opts.info as object) ?? { public: false, file_size_limit: LIMITS.artifactBytes }) }, opts.infoStatus ?? 200);
      if (url.includes("/object/authenticated/")) return opts.get ?? new Response("", { status: 404 });
      if (m === "DELETE") return opts.del ?? json({}, 200);
      if (m === "POST") return json({ Key: "ok" }, 200);
      return json({}, 500);
    }) as unknown as typeof fetch;
    return { f, calls };
  }
  const cfg = { url: "https://example.supabase.co", serviceKey: "k", bucket: "harness-artifacts" };
  const KEY = "art/00000000/art_00000000-0000-4000-8000-000000000000.csv";

  it("refuses to write to an existing PUBLIC bucket, one with no size limit, or one above the cap; accepts a private capped bucket", async () => {
    for (const info of [{ public: true, file_size_limit: LIMITS.artifactBytes }, { public: false, file_size_limit: null }, { public: false, file_size_limit: LIMITS.artifactBytes * 20 }]) {
      const { f, calls } = fakeFetch({ info });
      await expect(supabaseBucket(cfg, f).put(KEY, Buffer.from("x"), "text/csv")).rejects.toThrow(/not private|size limit/);
      expect(calls.some((c) => c.startsWith("POST") && c.includes("/object/"))).toBe(false); // nothing was uploaded
    }
    const ok = fakeFetch({});
    await expect(supabaseBucket(cfg, ok.f).put(KEY, Buffer.from("x"), "text/csv")).resolves.toBeUndefined();
  });
  it("creates a missing bucket as private with the cap, then verifies it", async () => {
    const calls: string[] = [];
    let created = false;
    const f = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/storage/v1/bucket") && init?.method === "POST") { created = true; expect(JSON.parse(String(init.body))).toMatchObject({ public: false, file_size_limit: LIMITS.artifactBytes }); return json({}); }
      if (url.endsWith("/storage/v1/bucket/harness-artifacts")) return created ? json({ id: "harness-artifacts", public: false, file_size_limit: LIMITS.artifactBytes }) : json({ error: "not_found" }, 404);
      return json({});
    }) as unknown as typeof fetch;
    await supabaseBucket(cfg, f).put(KEY, Buffer.from("x"), "text/csv");
    expect(created).toBe(true);
  });
  it("delete: success and explicit not-found resolve; a generic 400 or a 5xx throws (the object stays charged)", async () => {
    await expect(supabaseBucket(cfg, fakeFetch({ del: json({}, 200) }).f).delete(KEY)).resolves.toBeUndefined();
    await expect(supabaseBucket(cfg, fakeFetch({ del: json({ statusCode: "404", error: "not_found", message: "Object not found" }, 400) }).f).delete(KEY)).resolves.toBeUndefined();
    await expect(supabaseBucket(cfg, fakeFetch({ del: json({ statusCode: "404", error: "not_found", message: "Object not found" }, 404) }).f).delete(KEY)).resolves.toBeUndefined();
    // A bare 404 (gateway, wrong project, empty body) is NOT proof of absence: the charge must stay.
    await expect(supabaseBucket(cfg, fakeFetch({ del: new Response("", { status: 404 }) }).f).delete(KEY)).rejects.toThrow(/delete failed/);
    await expect(supabaseBucket(cfg, fakeFetch({ del: json({ statusCode: "400", error: "InvalidJWT", message: "bad token" }, 400) }).f).delete(KEY)).rejects.toThrow(/delete failed/);
    await expect(supabaseBucket(cfg, fakeFetch({ del: json({}, 503) }).f).delete(KEY)).rejects.toThrow(/delete failed/);
  });
  it("get: absent is null; a body larger than the cap is refused even without a content-length", async () => {
    expect(await supabaseBucket(cfg, fakeFetch({ get: json({ statusCode: "404", error: "not_found" }, 404) }).f).get(KEY)).toBeNull();
    expect((await supabaseBucket(cfg, fakeFetch({ get: new Response("hello") }).f).get(KEY))?.toString()).toBe("hello");
    const big = new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < 5; i++) c.enqueue(new Uint8Array(LIMITS.artifactBytes / 2)); c.close(); } });
    await expect(supabaseBucket(cfg, fakeFetch({ get: new Response(big) }).f).get(KEY)).rejects.toThrow(/too large/);
    await expect(supabaseBucket(cfg, fakeFetch({ get: new Response("", { status: 500 }) }).f).get(KEY)).rejects.toThrow(/read failed/);
  });
});

describe("tombstones", () => {
  it("scrubbed rows cannot be downloaded", async () => {
    const a = await made({}, "csv");
    const { purgeArtifacts } = await import("@/server/harness/artifacts/store");
    await purgeArtifacts(db, singleBucket(bucket), new Date(Date.now() + 400 * 86400_000));
    expect((await db.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, a.artifactId)))[0].status).toBe("deleted");
    as(ids.teacherMath);
    expect((await get(a.artifactId)).status).toBe(404);
  });
});

void (null as unknown as ArtifactBucket);
