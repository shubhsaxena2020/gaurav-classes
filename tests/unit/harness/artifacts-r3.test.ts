/**
 * Round 3 (Codex r13): every test here fails against the round-2 behaviour it guards.
 * Real route handler for rights churn; real SQL packet upgrade from the 1c658ae packet; real purge state machine.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { auditLog, batches, batchTeachers, branches, testQuestions, tests } from "@/db/schema";
import { harnessArtifacts, harnessArtifactBudget } from "@/db/harness/artifacts";
import type { AuthorityLoader } from "@/server/harness/core/contract";
import { memoryBucket, singleBucket, supabaseBucket, type ArtifactBucket } from "@/server/harness/artifacts/bucket";
import { createArtifact } from "@/server/harness/artifacts/service";
import { ArtifactCancelled, purgeArtifacts, saveArtifact } from "@/server/harness/artifacts/store";
import { stageManifest, stageTestDocument, StagingDenied, isStaged } from "@/server/harness/artifacts/stage";
import { checkDocSpecSize, DocSpecTooLarge } from "@/server/harness/artifacts/docspec";
import { LIMITS } from "@/server/harness/artifacts/limits";
import { renderDocSpec } from "@/server/harness/artifacts/render";
import tool from "@/server/harness/tools/artifact-create.tool";
import { fakeCtx } from "@/server/harness/test-kit";
import { newRunId } from "@/server/harness/core/ids";
import { freshDb, ids, ledger, pdfText, seedTest, SQL_FILE, stage, STABLE_BATCH, REVOKE_BATCH } from "./artifacts-helpers";

const h = vi.hoisted(() => ({ db: null as unknown, user: null as null | { id: string; name: string; role: string }, resolve: null as unknown }));
vi.mock("@/lib/auth", () => ({ getUser: async () => { if (h.user === undefined) throw new Error("session store down"); return h.user; }, clientIp: async () => "127.0.0.1" }));
vi.mock("@/db", async (orig) => ({ ...(await orig<typeof import("@/db")>()), getDb: async () => h.db }));
vi.mock("@/server/harness/artifacts/runtime", async (orig) => ({ ...(await orig<typeof import("@/server/harness/artifacts/runtime")>()), artifactResolver: () => h.resolve }));

let db: DB;
let loader: AuthorityLoader;
let bucket: ReturnType<typeof memoryBucket>;
let GET: typeof import("@/app/api/harness/artifacts/[id]/route").GET;
const as = (id: string, role = "teacher") => { h.user = { id, name: "T", role }; };
const get = (id: string) => GET(new Request("http://x/api/harness/artifacts/" + id), { params: Promise.resolve({ id }) });
const downloads = async (id: string) => (await db.select().from(auditLog).where(eq(auditLog.action, "harness.artifact.download"))).filter((x) => x.entityId === id).length;

beforeAll(async () => {
  ({ db, loader } = await freshDb());
  h.db = db;
  ({ GET } = await import("@/app/api/harness/artifacts/[id]/route"));
});
beforeEach(() => { bucket = memoryBucket(); h.resolve = singleBucket(bucket); delete process.env.HARNESS_ENABLED; });
afterAll(() => { delete process.env.HARNESS_ENABLED; });

const made = async (o: Parameters<typeof stage>[2] = {}, kind: "pdf" | "csv" = "csv") => createArtifact(db, bucket, { kind, name: "n", manifest: await stage(db, loader, o), spec: { v: 1, title: "R", blocks: [{ type: "paragraph", text: "x" }] } });

describe("H3N-01 / H3N-02: the rendered content is the authorised source", () => {
  it("papers and keys are built by the server from the test rows; model origin cannot claim D2 sources, papers or keys", async () => {
    const authority = (await loader(ids.teacherMath))!;
    const base = { authority, loadAuthority: loader, runId: newRunId(), purpose: "p", heldPrivate: false, tainted: false, origin: "model" as const };
    await expect(stageManifest(db, { ...base, contentKind: "report", source: { perm: "fees.view", rights: [{ kind: "branch", id: ids.geeta }] } })).rejects.toBeInstanceOf(StagingDenied);
    await expect(stageManifest(db, { ...base, contentKind: "key", source: { perm: "tests.manage", rights: [{ kind: "batch", id: STABLE_BATCH }] } })).rejects.toBeInstanceOf(StagingDenied);
    await expect(stageManifest(db, { ...base, origin: "server", contentKind: "paper", source: { perm: "tests.manage", rights: [{ kind: "batch", id: STABLE_BATCH }] } })).rejects.toBeInstanceOf(StagingDenied);
    const tid = await seedTest(db);
    const b = memoryBucket();
    const m = await stageTestDocument(db, { authority, loadAuthority: loader, runId: newRunId(), purpose: "p", testId: tid, contentKind: "paper", heldPrivate: false, tainted: false });
    // A caller-supplied spec is ignored for a projection manifest: the stored bytes come from the test rows.
    await createArtifact(db, b, { kind: "pdf", name: "n", manifest: m, spec: { v: 1, title: "FORGED", blocks: [{ type: "paragraph", text: "forged text" }] } });
    const t = (await pdfText([...b.objects.values()][0])).pages.join("\n");
    expect(t).toContain("What is 12 x 12?");
    expect(t).not.toContain("forged text");
    // The batch right is derived from the test, not from caller input.
    expect(m.requires).toEqual([`batch:${STABLE_BATCH}`]);
  });
  it("the tool: a paper takes a test id and no spec; a report cannot claim fees.view; bad combinations are refused", async () => {
    const ctx = fakeCtx({ runId: newRunId() } as never);
    const tid = await seedTest(db);
    expect(() => tool.input.parse({ kind: "pdf", contentKind: "report", spec: "{}", source: { perm: "fees.view", rights: [{ kind: "branch", id: ids.geeta }] }, name: "x" })).toThrow();
    await expect(tool.run(ctx as never, tool.input.parse({ kind: "pdf", contentKind: "paper", spec: "{\"v\":1}", testId: tid, name: "x" }))).rejects.toThrow(/testId and no spec/);
    await expect(tool.run(ctx as never, tool.input.parse({ kind: "pdf", contentKind: "report", name: "x" }))).rejects.toThrow(/report needs spec/);
  });
  it("a staged manifest is deep-frozen, and caller arrays mutated during staging change nothing", async () => {
    const rights = [{ kind: "batch" as const, id: STABLE_BATCH }];
    const extra = [ids.teacherPhysics];
    const p = stageManifest(db, { authority: (await loader(ids.teacherMath))!, loadAuthority: loader, runId: newRunId(), purpose: "p", contentKind: "report", source: { perm: "tests.manage", rights }, heldPrivate: false, tainted: false, extraAudience: extra });
    rights.push({ kind: "batch", id: ids.batchKdBank }); // mutated while staging is in flight
    extra.push(ids.student);
    const m = await p;
    expect(m.requires).toEqual([`batch:${STABLE_BATCH}`]);
    expect(() => (m.acl as { actorIds: string[] }).actorIds.push("x")).toThrow(TypeError);
    expect(() => (m.requires as string[]).push("batch:x")).toThrow(TypeError);
    expect(isStaged({ ...m })).toBe(false);
  });
  it("a revised, withdrawn or re-assigned test denies the old file through the real route", async () => {
    const tid = await seedTest(db);
    const a = await made({ contentKind: "paper", testId: tid });
    as(ids.teacherMath);
    expect((await get(a.artifactId)).status).toBe(200);
    await db.update(testQuestions).set({ body: "REVISED" }).where(eq(testQuestions.testId, tid));
    expect((await get(a.artifactId)).status).toBe(404);
    const t2 = await seedTest(db);
    const b = await made({ contentKind: "key", testId: t2 });
    expect((await get(b.artifactId)).status).toBe(200);
    await db.update(tests).set({ deletedAt: new Date() }).where(eq(tests.id, t2));
    expect((await get(b.artifactId)).status).toBe(404);
    const t3 = await seedTest(db);
    const c = await made({ contentKind: "paper", testId: t3 });
    await db.update(tests).set({ batchId: ids.batchKdBank }).where(eq(tests.id, t3));
    expect((await get(c.artifactId)).status).toBe(404);
  });
  it("a deactivated source branch revokes a branch-sourced report", async () => {
    const a = await made({ actor: ids.adminGeeta, perm: "fees.view", rights: [{ kind: "branch", id: ids.geeta }] });
    as(ids.adminGeeta, "branch_admin");
    expect((await get(a.artifactId)).status).toBe(200);
    await db.update(branches).set({ active: false }).where(eq(branches.id, ids.geeta));
    expect((await get(a.artifactId)).status).toBe(404);
    await db.update(branches).set({ active: true }).where(eq(branches.id, ids.geeta));
  });
});

describe("H3N-03: rights are re-checked and the audit commits in the release transaction", () => {
  it("a batch right revoked WHILE the object is being read denies the file and records no download", async () => {
    const a = await made({ rights: [{ kind: "batch", id: REVOKE_BATCH }] });
    as(ids.teacherMath);
    const orig = bucket.get;
    bucket.get = async (k, s) => {
      const v = await orig(k, s);
      await db.delete(batchTeachers).where(and(eq(batchTeachers.batchId, REVOKE_BATCH), eq(batchTeachers.teacherId, ids.teacherMath)));
      return v;
    };
    const r = await get(a.artifactId);
    bucket.get = orig;
    await db.insert(batchTeachers).values({ batchId: REVOKE_BATCH, teacherId: ids.teacherMath });
    expect(r.status).toBe(404);
    expect(await downloads(a.artifactId)).toBe(0);
  });
  it("an expired artifact or an emergency gate flipped during the read is denied at release", async () => {
    const a = await made();
    as(ids.teacherMath);
    const orig = bucket.get;
    bucket.get = async (k, s) => { const v = await orig(k, s); process.env.HARNESS_ENABLED = "0"; return v; };
    const r = await get(a.artifactId);
    bucket.get = orig;
    delete process.env.HARNESS_ENABLED;
    expect(r.status).toBe(404);
  });
  it("H3N-09: a session store failure is a typed no-store 503, not an escaped error", async () => {
    (h as { user: unknown }).user = undefined;
    const r = await get("art_00000000-0000-4000-8000-000000000000");
    expect(r.status).toBe(503);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("H3N-06 / H3N-07 / H3N-08: one purge state machine, deadlines and retry", () => {
  const slowPut = (mem: ReturnType<typeof memoryBucket>) => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: ArtifactBucket = { name: mem.name, get: mem.get, delete: mem.delete, async put(k, b, c) { await gate; return mem.put(k, b, c); } };
    return { slow, release };
  };
  it("an upload that times out and lands LATER stays charged and is removed by the second delete pass", async () => {
    const mem = memoryBucket();
    const { slow, release } = slowPut(mem);
    const before = await ledger(db);
    const ac = new AbortController();
    const p = saveArtifact(db, slow, { kind: "csv", bytes: Buffer.from("a\r\n"), name: "n", manifest: await stage(db, loader), signal: ac.signal });
    await new Promise((r) => setTimeout(r, 100));
    ac.abort(); // the sender gives up but the provider may still accept the bytes
    // put ignores the signal here, so settle it by releasing the gate AFTER the abort has been observed by the caller
    release();
    await p.catch(() => {});
    // Whatever happened, the charge matches the rows, and an ambiguous row is not tombstoned by the sender.
    const l = await ledger(db);
    expect(l.retained).toBe(l.rows);
    const rows = (await db.select().from(harnessArtifacts)).filter((r) => r.status === "purge_pending" || r.status === "ready");
    expect(rows.length).toBeGreaterThan(0);
    expect(l.retained).toBeGreaterThanOrEqual(before.retained);
    await purgeArtifacts(db, singleBucket(mem), new Date(Date.now() + 400 * 86400_000), 200);
    await purgeArtifacts(db, singleBucket(mem), new Date(Date.now() + 401 * 86400_000), 200);
    expect(mem.objects.size).toBe(0);
  });
  it("a timed-out write keeps the charge after the sender's own delete succeeds (round 2 released it at once)", async () => {
    const mem = memoryBucket();
    mem.put = async () => { throw Object.assign(new Error("timed out"), { name: "TimeoutError" }); };
    const before = (await ledger(db)).retained;
    await expect(saveArtifact(db, mem, { kind: "csv", bytes: Buffer.from("abc\r\n"), name: "n", manifest: await stage(db, loader) })).rejects.toThrow(/timed out/);
    expect((await ledger(db)).retained).toBe(before + 5); // still charged
    const [row] = (await db.select().from(harnessArtifacts)).filter((r) => r.status === "purge_pending" && r.sweptAt);
    expect(row).toBeTruthy();
    // Pass 1 inside the settle window keeps the charge; pass 2 after it releases.
    const t0 = Date.now() + 1000;
    await purgeArtifacts(db, singleBucket(mem), new Date(t0));
    expect((await ledger(db)).retained).toBe(before + 5);
    await purgeArtifacts(db, singleBucket(mem), new Date(t0 + LIMITS.settleMs + 1000));
    expect((await ledger(db)).retained).toBe(before);
  });
  it("a deadline that passes while waiting for the reservation lock or during the write creates nothing ready", async () => {
    const before = (await ledger(db)).retained;
    await expect(saveArtifact(db, memoryBucket(), { kind: "csv", bytes: Buffer.from("x\r\n"), name: "n", manifest: await stage(db, loader), deadlineAt: Date.now() - 1 })).rejects.toBeInstanceOf(ArtifactCancelled);
    expect((await ledger(db)).retained).toBe(before);
    const mem = memoryBucket();
    const op = mem.put;
    mem.put = async (k, b, c, s) => { await new Promise((r) => setTimeout(r, 60)); return op(k, b, c, s); };
    await expect(saveArtifact(db, mem, { kind: "csv", bytes: Buffer.from("x\r\n"), name: "n", manifest: await stage(db, loader), deadlineAt: Date.now() + 25 })).rejects.toBeInstanceOf(ArtifactCancelled);
    expect((await db.select().from(harnessArtifacts)).some((r) => r.status === "ready" && r.bytes === 3 && r.finalisedAt === null)).toBe(false);
    expect(mem.objects.size).toBe(0); // the late object was removed
  });
  it("a definitely-failed write can be retried with the same effect key", async () => {
    const mem = memoryBucket();
    mem.failNextPut = true;
    const key = "run_r3:effect";
    await expect(saveArtifact(db, mem, { kind: "csv", bytes: Buffer.from("x\r\n"), name: "n", manifest: await stage(db, loader), effectKey: key })).rejects.toThrow();
    const ok = await saveArtifact(db, mem, { kind: "csv", bytes: Buffer.from("x\r\n"), name: "n", manifest: await stage(db, loader), effectKey: key });
    expect(ok.artifactId).toBeTruthy();
  });
  it("tombstones drop run, purpose, source and effect identifiers", async () => {
    const a = await made();
    await purgeArtifacts(db, singleBucket(bucket), new Date(Date.now() + 400 * 86400_000), 200);
    const [r] = await db.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, a.artifactId));
    expect(r).toMatchObject({ status: "deleted", runId: "", purpose: "", sourcePerm: "", effectKey: null, sourceId: null });
  });
});

describe("H3N-04 / H3N-05: the adapter re-verifies, checks identity and accepts only typed absence", () => {
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  const cfg = { url: "https://example.supabase.co", serviceKey: "k", bucket: "harness-artifacts" };
  const KEY = "art/00000000/art_00000000-0000-4000-8000-000000000000.csv";
  it("a bucket reporting another id is refused; success is not cached forever", async () => {
    const info = { id: "other", public: false, file_size_limit: LIMITS.artifactBytes };
    const f1 = (async (u: string) => (u.includes("/storage/v1/bucket/") ? json(info) : json({}))) as unknown as typeof fetch;
    await expect(supabaseBucket(cfg, f1).put(KEY, Buffer.from("x"), "text/csv")).rejects.toThrow(/identity/);
    let pub = false;
    const f2 = (async (u: string) => (u.includes("/storage/v1/bucket/") ? json({ id: "harness-artifacts", public: pub, file_size_limit: LIMITS.artifactBytes }) : json({}))) as unknown as typeof fetch;
    const b = supabaseBucket(cfg, f2);
    await b.put(KEY, Buffer.from("x"), "text/csv");
    pub = true; // drifted to public
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now + 120_000);
    await expect(b.put(KEY, Buffer.from("x"), "text/csv")).rejects.toThrow(/not private/);
    vi.useRealTimers();
  });
  it("the recorded identity includes the storage project, and an oversized declared body is cancelled", async () => {
    expect(supabaseBucket(cfg, (async () => json({})) as unknown as typeof fetch).name).toBe("example.supabase.co/harness-artifacts");
    expect(supabaseBucket({ ...cfg, url: "https://other.supabase.co" }, (async () => json({})) as unknown as typeof fetch).name).not.toBe(supabaseBucket(cfg, (async () => json({})) as unknown as typeof fetch).name);
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(new Uint8Array(10)); }, cancel() { cancelled = true; } });
    const f = (async (u: string) => (u.includes("/storage/v1/bucket/") ? json({ id: "harness-artifacts", public: false, file_size_limit: LIMITS.artifactBytes }) : new Response(body, { headers: { "content-length": String(LIMITS.artifactBytes + 1) } }))) as unknown as typeof fetch;
    await expect(supabaseBucket(cfg, f).get(KEY)).rejects.toThrow(/too large/);
    expect(cancelled).toBe(true);
  });
});

describe("H3N-12 / H3N-16: upgrading from the 1c658ae packet", () => {
  it("drops legacy permissive policies, revokes table AND column grants, and seeds the current month from the legacy counter", async () => {
    const d = await createTestDb(false);
    const c = (d as unknown as { $client: { exec(s: string): Promise<unknown>; query(s: string): Promise<{ rows: Record<string, unknown>[] }> } }).$client;
    await c.exec("CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE other_reader NOLOGIN;");
    await c.exec(readFileSync(resolve(__dirname, "h03_legacy_1c658ae.sql.txt"), "utf8"));
    const month = new Date().toISOString().slice(0, 7);
    await c.exec(`UPDATE harness_artifact_budget SET month_key = '${month}', month_bytes = 1234 WHERE id = 'global'`);
    await c.exec("CREATE POLICY legacy_open ON harness_artifacts FOR ALL USING (true) WITH CHECK (true); CREATE POLICY legacy_open2 ON harness_artifact_budget FOR SELECT USING (true);");
    await c.exec("GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON harness_artifacts TO anon, other_reader; GRANT SELECT (id) ON harness_artifact_budget TO authenticated; GRANT ALL ON harness_artifact_budget TO PUBLIC;");
    await c.exec(SQL_FILE);
    const pol = await c.query("SELECT tablename, policyname, permissive FROM pg_policies WHERE tablename LIKE 'harness_artifact%'");
    expect(pol.rows.every((r) => r.permissive === "RESTRICTIVE")).toBe(true);
    expect(pol.rows.map((r) => r.policyname).sort()).toEqual(["harness_artifact_budget_deny_all", "harness_artifacts_deny_all"]);
    for (const role of ["anon", "authenticated", "other_reader", "public"]) {
      for (const t of ["harness_artifacts", "harness_artifact_budget"]) {
        const r = await c.query(`SELECT has_table_privilege('${role}', '${t}', 'SELECT') OR has_table_privilege('${role}', '${t}', 'INSERT') OR has_table_privilege('${role}', '${t}', 'UPDATE') OR has_table_privilege('${role}', '${t}', 'DELETE') OR has_table_privilege('${role}', '${t}', 'TRUNCATE') AS any, has_column_privilege('${role}', '${t}', 'id', 'SELECT') AS col`);
        expect(r.rows[0], `${role} on ${t}`).toEqual({ any: false, col: false });
      }
    }
    const m = await c.query(`SELECT month_bytes FROM harness_artifact_budget WHERE id = 'm:${month}'`);
    expect(Number(m.rows[0]?.month_bytes)).toBe(1234);
    await c.exec(SQL_FILE); // idempotent
  });
});

describe("H3N-13 / H3N-14 / H3N-15: bounds", () => {
  it("an object full of escape-heavy strings is measured like its JSON text", () => {
    const spec = { v: 1, title: "t", blocks: Array.from({ length: 30 }, () => ({ type: "paragraph", text: '"'.repeat(5000) })) };
    const asString = JSON.stringify(spec);
    expect(Buffer.byteLength(asString)).toBeGreaterThan(LIMITS.docSpecBytes);
    expect(() => checkDocSpecSize(asString)).toThrow(DocSpecTooLarge);
    expect(() => checkDocSpecSize(spec)).toThrow(DocSpecTooLarge);
  });
  it("a wide object stops at the node budget", () => {
    const o: Record<string, number> = {};
    for (let i = 0; i < 60_000; i++) o["k" + i] = 1;
    expect(() => checkDocSpecSize({ v: 1, title: "t", blocks: [], extra: o })).toThrow(DocSpecTooLarge);
  });
  it("cancelled queued renders leave the queue at once, so a new request is not 'busy'", async () => {
    const big = { v: 1, title: "Long", blocks: Array.from({ length: 28 }, () => ({ type: "paragraph", text: "word ".repeat(1000) })) };
    const opts = (signal?: AbortSignal) => ({ marking: "m", signal });
    const r1 = renderDocSpec(big, "pdf", "student", opts());
    await new Promise((r) => setTimeout(r, 0));
    const a1 = new AbortController(), a2 = new AbortController();
    const q1 = renderDocSpec(big, "pdf", "student", opts(a1.signal));
    const q2 = renderDocSpec(big, "pdf", "student", opts(a2.signal));
    q1.catch(() => {}); q2.catch(() => {});
    a1.abort(); a2.abort();
    const r4 = renderDocSpec(big, "pdf", "student", opts());
    await expect(r4).resolves.toBeTruthy();
    await r1;
  });
  it("a multi-line heading plus a tall row cannot loop or exhaust the page count", async () => {
    const head = Array.from({ length: 20 }, () => "heading line").join("\n");
    const cell = Array.from({ length: 120 }, (_, i) => (i === 119 ? "end-marker" : "x")).join("\n");
    const out = await renderDocSpec({ v: 1, title: "T", blocks: [{ type: "table", columns: [head, "B"], rows: [[cell, "y"]] }] }, "pdf", "student", { marking: "m" });
    const t = await pdfText(out.bytes);
    expect(t.pageCount).toBeLessThan(10);
    expect(t.pages.join("\n")).toContain("end-marker");
  });
});

void batches;
void harnessArtifactBudget;
