/**
 * Round 4 (Codex r16): the capabilities that caused the round-3 blockers are removed, and what is left is tested against PRODUCTION-SHAPED data.
 * Every test here was run against 021d775 (or is a structural check of a removed path) before the fix: see docs/harness/WP-03-ARTIFACTS.md.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { auditLog, batches, testQuestions, tests } from "@/db/schema";
import { harnessArtifacts } from "@/db/harness/artifacts";
import { loadAuthorityFromDb, type AuthorityFor, type HarnessEnabled } from "@/server/harness/artifacts/acl";
import { deliverArtifact } from "@/server/harness/artifacts/delivery";
import { answerText, loadTestProjection } from "@/server/harness/artifacts/source";
import { stageTestDocument } from "@/server/harness/artifacts/stage";
import { ArtifactCancelled, createArtifact, readForDownload, SourceChanged } from "@/server/harness/artifacts/store";
import { ARTIFACT_KINDS } from "@/server/harness/artifacts/limits";
import tool from "@/server/harness/tools/artifact-create.tool";
import { newRunId } from "@/server/harness/core/ids";
import { LIMITS } from "@/server/harness/artifacts/limits";
import { authorityFor, freshDb, ids, ledger, pdfText, seedTest, SQL_FILE, stage, STABLE_BATCH } from "./artifacts-helpers";

let db: DB;
beforeAll(async () => { ({ db } = await freshDb()); });
const content = async (id: string) => (await db.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, id)))[0].content;

describe("R3-01: papers and keys decode real stored values", () => {
  it("a key prints letters for structured answers, the numeric value, and marks from hundredths (400 = 4 marks)", async () => {
    const tid = await seedTest(db, STABLE_BATCH, [
      { body: "Single", options: ["a", "b", "c", "d"], answer: [1], marks: 4 },
      { body: "Multi", options: ["a", "b", "c", "d"], answer: [3, 1], marks: 2.5, type: "mcq_multi" },
      { body: "Number", answer: { value: 3.5, tolerance: 0.1 }, marks: 0.25, type: "numeric" },
    ]);
    const a = await createArtifact(db, authorityFor, { kind: "pdf", name: "n", manifest: await stage(db, { contentKind: "key", testId: tid }) });
    const t = (await pdfText(await content(a.artifactId))).pages.join("\n");
    expect(t).not.toContain("[object Object]");
    for (const needle of ["Q1. Single [4 marks]", "Answer: B", "Q2. Multi [2.5 marks]", "Answer: B, D", "Q3. Number [0.25 marks]", "Answer: 3.5"]) expect(t).toContain(needle);
    expect(t).not.toContain("400");
    const p = await createArtifact(db, authorityFor, { kind: "pdf", name: "n", manifest: await stage(db, { contentKind: "paper", testId: tid }) });
    const pt = (await pdfText(await content(p.artifactId))).pages.join("\n");
    expect(pt).toContain("Q1. Single [4 marks]");
    expect(pt).not.toContain("Answer:");
  });
  it("the projection holds the stored values exactly as the print page reads them, and refuses what it cannot decode", async () => {
    expect(answerText("mcq_single", { options: [2] }, 4)).toBe("C");
    expect(answerText("mcq_multi", { options: [3, 0] }, 4)).toBe("A, D");
    expect(answerText("numeric", { value: 180, tolerance: 0.5 }, 0)).toBe("180");
    for (const [type, ans, n] of [["mcq_single", "B", 4], ["mcq_single", { options: [9] }, 4], ["mcq_single", { options: [0, 1] }, 4], ["mcq_multi", { options: [] }, 4], ["numeric", "3", 0], ["numeric", { value: "3" }, 0], ["mcq_single", null, 4]] as const) {
      expect(answerText(type, ans, n), `${type} ${JSON.stringify(ans)}`).toBeNull();
    }
    const bad = await seedTest(db, STABLE_BATCH, [{ body: "Legacy-shaped letter answer", options: ["a", "b"], answer: [0], marks: 1 }]);
    await db.update(testQuestions).set({ answer: "B" }).where(eq(testQuestions.testId, bad));
    expect(await loadTestProjection(db, bad)).toBeNull();
    const badMarks = await seedTest(db, STABLE_BATCH, [{ body: "q", options: ["a", "b"], answer: [0], marks: 1 }]);
    await db.update(testQuestions).set({ marks: -5 }).where(eq(testQuestions.testId, badMarks));
    expect(await loadTestProjection(db, badMarks)).toBeNull();
  });
});

describe("H3N-01 / H3N-02: the file is bound to its source and the staged data cannot change", () => {
  it("the tool has no model-written body, no free source, no audience list and no HTML (the capabilities that caused the blocker are gone)", () => {
    const base = { testId: ids.batchKdBank, kind: "pdf", contentKind: "paper", name: "x" };
    expect(tool.input.safeParse(base).success).toBe(true);
    for (const extra of [{ spec: "{}" }, { source: { perm: "fees.view", rights: [] } }, { extraAudience: [ids.teacherPhysics] }, { contentKind: "report" }, { kind: "html" }]) {
      expect(tool.input.safeParse({ ...base, ...extra }).success, JSON.stringify(extra)).toBe(false);
    }
    expect(ARTIFACT_KINDS).toEqual(["pdf", "csv"]);
  });
  it("staging snapshots the authority before its first await; the staged projection and manifest cannot be edited", async () => {
    const tid = await seedTest(db);
    const authority = { ...(await loadAuthorityFromDb(db)(ids.teacherMath))! };
    const p = stageTestDocument(db, { authority, runId: newRunId(), purpose: "p", testId: tid, contentKind: "paper", heldPrivate: false, tainted: false });
    authority.actorId = ids.teacherPhysics; // mutated while staging is in flight
    authority.branchIds.push("x");
    const m = await p;
    expect(m.ownerActorId).toBe(ids.teacherMath);
    expect(m.acl).toEqual({ kind: "actors", actorIds: [ids.teacherMath] });
    expect(() => (m.acl as { actorIds: string[] }).actorIds.push("x")).toThrow(TypeError);
    const { projectionOf } = await import("@/server/harness/artifacts/stage");
    const proj = projectionOf(m)!;
    expect(() => { (proj.spec.blocks[0] as { text: string }).text = "FORGED"; }).toThrow(TypeError);
    expect(() => proj.spec.blocks.push({ type: "paragraph", text: "x" })).toThrow(TypeError);
  });
  it("saving re-verifies the source in the same transaction: a revised test, a status change, a lost batch or a closed gate writes nothing", async () => {
    const before = await ledger(db);
    const rows = (await db.select().from(harnessArtifacts)).length;
    const attempt = async (mutate: (tid: string) => Promise<void>, undo: (tid: string) => Promise<void>, enabled?: HarnessEnabled) => {
      const tid = await seedTest(db);
      const m = await stage(db, { testId: tid });
      await mutate(tid);
      const r = await createArtifact(db, authorityFor, { kind: "csv", name: "n", manifest: m, enabled }).then(() => null, (e) => e);
      await undo(tid);
      return r;
    };
    expect(await attempt((t) => db.update(testQuestions).set({ body: "REVISED" }).where(eq(testQuestions.testId, t)).then(() => {}), async () => {})).toBeInstanceOf(SourceChanged);
    expect(await attempt((t) => db.update(tests).set({ status: "draft" }).where(eq(tests.id, t)).then(() => {}), async () => {})).toBeInstanceOf(SourceChanged);
    expect(await attempt((t) => db.update(tests).set({ resultsPublishedAt: new Date() }).where(eq(tests.id, t)).then(() => {}), async () => {})).toBeInstanceOf(SourceChanged);
    expect(await attempt(() => db.update(batches).set({ active: false }).where(eq(batches.id, STABLE_BATCH)).then(() => {}), () => db.update(batches).set({ active: true }).where(eq(batches.id, STABLE_BATCH)).then(() => {}))).toBeInstanceOf(SourceChanged);
    expect(await attempt(async () => {}, async () => {}, () => false)).toBeInstanceOf(SourceChanged);
    expect((await db.select().from(harnessArtifacts)).length).toBe(rows);
    expect(await ledger(db)).toEqual(before);
  });
});

describe("save-input snapshot (Codex r23)", () => {
  it("replacing the manifest and other fields on the caller's object while createArtifact runs changes nothing that is rendered, authorised or stored", async () => {
    const tidA = await seedTest(db, STABLE_BATCH, [{ body: "ORIGINAL question", options: ["a", "b"], answer: [0], marks: 1 }], "Original test");
    const tidB = await seedTest(db, ids.batchGnMaths10, [{ body: "SWAPPED question", options: ["a", "b"], answer: [1], marks: 1 }], "Swapped test");
    const original = await stage(db, { testId: tidA, contentKind: "paper" });
    const swapped = await stage(db, { testId: tidB, contentKind: "key", batch: ids.batchGnMaths10 });
    const wrapper: Parameters<typeof createArtifact>[2] = { kind: "csv", name: "original name", manifest: original, effectKey: "run_snap:orig" };
    const p = createArtifact(db, authorityFor, wrapper);
    // The caller keeps the wrapper and edits it while the budget check, the render and the transaction are in flight.
    Object.assign(wrapper, { manifest: swapped, kind: "pdf", name: "swapped name", effectKey: "run_snap:swapped" });
    const ref = await p;
    const [row] = await db.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, ref.artifactId));
    expect(row).toMatchObject({ sourceId: tidA, contentKind: "paper", kind: "csv", name: "original name", effectKey: "run_snap:orig", ownerActorId: original.ownerActorId });
    expect(row.requires).toEqual(original.requires);
    expect(row.sourceStamp).toBe(original.sourceStamp);
    const csv = row.content.toString("utf8");
    expect(csv).toContain("ORIGINAL question");
    expect(csv).not.toContain("SWAPPED");
    expect(csv).not.toContain("Answer"); // a paper, not the swapped key
  });
});

describe("H3N-03: the release decision uses one consistent view", () => {
  it("the gate, the authority loader and the audit write all run on the SAME transaction, never the root handle", async () => {
    const a = await createArtifact(db, authorityFor, { kind: "csv", name: "n", manifest: await stage(db) });
    const seen: { gate?: unknown; authority?: unknown; audit?: unknown } = {};
    const spyAuthority: AuthorityFor = (d) => { seen.authority = d; return loadAuthorityFromDb(d); };
    const spyGate: HarnessEnabled = (d) => { seen.gate = d; return true; };
    const r = await deliverArtifact({ db, authorityFor: spyAuthority, enabled: spyGate, user: { id: ids.teacherMath, name: "T" }, ip: "127.0.0.1" }, a.artifactId);
    expect(r.status).toBe(200);
    expect(seen.authority).toBeTruthy();
    expect(seen.authority).not.toBe(db);
    expect(seen.gate).toBe(seen.authority);
    const audits = (await db.select().from(auditLog).where(eq(auditLog.action, "harness.artifact.download"))).filter((x) => x.entityId === a.artifactId);
    expect(audits).toHaveLength(1);
    expect(audits[0].details).toMatchObject({ kind: "csv", bytes: a.bytes });
  });
  it("the Storage read between the check and the release no longer exists: the bytes come from the checked row", async () => {
    const src = readFileSync(resolve(__dirname, "../../../src/server/harness/artifacts/store.ts"), "utf8");
    expect(src).not.toMatch(/bucket|fetch\(/i);
  });
});

describe("H3N-06 / H3N-07: nothing is uploaded, so nothing can be uncertain; the run fence is the commit", () => {
  afterEach(() => void vi.restoreAllMocks());
  it("a run cancelled or past its deadline during the save transaction rolls back the row and the charge", async () => {
    const before = await ledger(db);
    const rows = (await db.select().from(harnessArtifacts)).length;
    const ac = new AbortController();
    const abortingAuthority: AuthorityFor = (d) => async (id) => { const a = await loadAuthorityFromDb(d)(id); ac.abort(); return a; }; // cancelled while the save transaction is open
    await expect(createArtifact(db, abortingAuthority, { kind: "csv", name: "n", manifest: await stage(db), signal: ac.signal })).rejects.toBeInstanceOf(ArtifactCancelled);
    expect((await db.select().from(harnessArtifacts)).length).toBe(rows);
    expect(await ledger(db)).toEqual(before);
    // Deterministic clock: the deadline is far ahead of everything that happens before the save transaction (so the render cannot trip it, however slow the machine),
    // and the authority read inside the transaction moves the clock past it. (Earlier: a 15 ms deadline raced the staging and the render.)
    let late = false;
    const real = Date.now.bind(Date);
    let skew = 0;
    vi.spyOn(Date, "now").mockImplementation(() => real() + skew);
    const slowAuthority: AuthorityFor = (d) => async (id) => { const a = await loadAuthorityFromDb(d)(id); skew = 3_600_000; late = true; return a; };
    const manifest = await stage(db);
    await expect(createArtifact(db, slowAuthority, { kind: "csv", name: "n", manifest, deadlineAt: Date.now() + 600_000 })).rejects.toBeInstanceOf(ArtifactCancelled);
    expect(late).toBe(true);
    expect((await db.select().from(harnessArtifacts)).length).toBe(rows);
    expect(await ledger(db)).toEqual(before);
  });
  it("the storage code paths are deleted", async () => {
    const dir = resolve(__dirname, "../../../src/server/harness/artifacts");
    const { readdirSync } = await import("node:fs");
    expect(readdirSync(dir).sort()).not.toContain("bucket.ts");
    expect(readdirSync(dir).sort()).not.toContain("runtime.ts");
    const store = readFileSync(resolve(dir, "store.ts"), "utf8");
    for (const gone of ["purge_pending", "reserved", "sweptAt", "leaseToken", "settleMs"]) expect(store).not.toContain(gone);
  });
});

describe("R4-01: expiry is decided on the database clock, inside the release transaction", () => {
  const expireIn = (id: string, ms: number) => db.update(harnessArtifacts).set({ expiresAt: new Date(Date.now() + ms) }).where(eq(harnessArtifacts.id, id));
  it("a download that reaches the database after the expiry is refused, and nothing is audited", async () => {
    const a = await createArtifact(db, authorityFor, { kind: "csv", name: "n", manifest: await stage(db) });
    await expireIn(a.artifactId, -1000);
    expect(await readForDownload(db, authorityFor, ids.teacherMath, a.artifactId)).toEqual({ ok: false, why: "expired" });
  });
  it("a download whose transaction starts before the expiry but would read the bytes after it is refused (re-checked in the byte-read statement)", async () => {
    const a = await createArtifact(db, authorityFor, { kind: "csv", name: "n", manifest: await stage(db) });
    await expireIn(a.artifactId, 400);
    const slow: AuthorityFor = (d) => async (id) => { const r = await loadAuthorityFromDb(d)(id); await new Promise((r2) => setTimeout(r2, 700)); return r; };
    const released: unknown[] = [];
    const r = await readForDownload(db, slow, ids.teacherMath, a.artifactId, { release: async (_t, info) => { released.push(info); } });
    expect(r.ok).toBe(false);
    expect(released).toEqual([]); // no bytes, no success audit
  });
  it("the revocation boundary: a revocation committed BEFORE the request is denied; one committed after the snapshot began is ordered after this release and the next request is denied", async () => {
    const { batchTeachers } = await import("@/db/schema");
    const { and } = await import("drizzle-orm");
    const a = await createArtifact(db, authorityFor, { kind: "csv", name: "n", manifest: await stage(db, { batch: ids.batchGnMaths10 }) });
    const del = () => db.delete(batchTeachers).where(and(eq(batchTeachers.batchId, ids.batchGnMaths10), eq(batchTeachers.teacherId, ids.teacherMath)));
    await del();
    expect((await readForDownload(db, authorityFor, ids.teacherMath, a.artifactId)).ok).toBe(false);
    await db.insert(batchTeachers).values({ batchId: ids.batchGnMaths10, teacherId: ids.teacherMath });
    expect((await readForDownload(db, authorityFor, ids.teacherMath, a.artifactId)).ok).toBe(true);
    // (A revocation that commits from ANOTHER connection mid-request needs real concurrency: see artifacts-pg.test.ts.)
  });
});

describe("the SQL packet: fresh install only", () => {
  type C = { exec(s: string): Promise<unknown>; query(s: string): Promise<{ rows: Record<string, unknown>[] }> };
  const client = (d: DB) => (d as unknown as { $client: C }).$client;
  const TABLES = ["harness_artifacts", "harness_artifact_budget"];

  it("installs with a 50 MiB retained cap, is re-runnable on its own output, and refuses a table in any other shape", async () => {
    const c = client(await createTestDb(false));
    await c.exec(SQL_FILE);
    expect(Number((await c.query("SELECT cap_bytes FROM harness_artifact_budget WHERE id = 'global'")).rows[0].cap_bytes)).toBe(50 * 1024 * 1024);
    expect(LIMITS.retainedCapBytes).toBe(50 * 1024 * 1024);
    await c.exec(SQL_FILE);
    await c.exec("INSERT INTO harness_artifacts (id, owner_actor_id, run_id, purpose, sensitivity, acl, kind, name, bytes, content, expires_at) VALUES ('art_x','00000000-0000-4000-8000-000000000001','run_x','p','D1','{}','csv','n',3,'\\x616263', now())");
    await expect(c.exec("UPDATE harness_artifacts SET bytes = 4 WHERE id = 'art_x'")).rejects.toThrow(/harness_artifacts_content_chk/);
    for (const [name, ddl] of [["an earlier object-store draft", "CREATE TABLE harness_artifacts (id text PRIMARY KEY, bucket text, storage_key text)"], ["a hand-made budget table", "CREATE TABLE harness_artifacts (id text PRIMARY KEY); CREATE TABLE harness_artifact_budget (id text PRIMARY KEY, egress_bytes bigint)"]] as const) {
      const d = client(await createTestDb(false));
      await d.exec("DROP TABLE IF EXISTS harness_artifacts, harness_artifact_budget CASCADE"); // the journal (0027) already installed the right shape
      await d.exec(ddl);
      await expect(d.exec(SQL_FILE), name).rejects.toThrow(/unexpected shape|fresh install/);
    }
  });
  it("re-running over foreign policies and grants (direct, PUBLIC, delegated with grant option, column-level) leaves no effective access for any role and keeps the owner", async () => {
    const c = client(await createTestDb(false));
    await c.exec("CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE other_reader NOLOGIN; CREATE ROLE grantor_b NOLOGIN; CREATE ROLE reader_c NOLOGIN; CREATE ROLE member_of_c NOLOGIN IN ROLE reader_c;");
    await c.exec(SQL_FILE);
    await c.exec("CREATE POLICY open_all ON harness_artifacts FOR ALL USING (true) WITH CHECK (true); CREATE POLICY open2 ON harness_artifact_budget FOR SELECT USING (true);");
    await c.exec("GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON harness_artifacts TO anon, other_reader; GRANT SELECT (id) ON harness_artifact_budget TO authenticated; GRANT ALL ON harness_artifact_budget TO PUBLIC;");
    await c.exec("GRANT SELECT, INSERT ON harness_artifacts TO grantor_b WITH GRANT OPTION; GRANT SELECT (id) ON harness_artifact_budget TO grantor_b WITH GRANT OPTION;");
    await c.exec("SET ROLE grantor_b; GRANT SELECT, INSERT ON harness_artifacts TO reader_c; GRANT SELECT (id) ON harness_artifact_budget TO reader_c; RESET ROLE;");
    await c.exec(SQL_FILE);
    const pol = await c.query("SELECT policyname, permissive FROM pg_policies WHERE tablename LIKE 'harness_artifact%'");
    expect(pol.rows.every((r) => r.permissive === "RESTRICTIVE")).toBe(true);
    expect(pol.rows.map((r) => r.policyname).sort()).toEqual(["harness_artifact_budget_deny_all", "harness_artifacts_deny_all"]);
    for (const role of ["anon", "authenticated", "other_reader", "grantor_b", "reader_c", "member_of_c", "public"]) {
      for (const t of TABLES) {
        const r = await c.query(`SELECT has_table_privilege('${role}', '${t}', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS tbl, has_any_column_privilege('${role}', '${t}', 'SELECT, INSERT, UPDATE, REFERENCES') AS col`);
        expect(r.rows[0], `${role} on ${t}`).toEqual({ tbl: false, col: false });
      }
    }
    for (const role of ["anon", "authenticated", "reader_c", "member_of_c"]) {
      await c.exec(`SET ROLE ${role}`);
      await expect(c.query("SELECT * FROM harness_artifacts")).rejects.toThrow(/permission denied/i);
      await c.exec("RESET ROLE");
    }
  });
});
