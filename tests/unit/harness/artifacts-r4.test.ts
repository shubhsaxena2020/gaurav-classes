/**
 * Round 4 (Codex r16): the capabilities that caused the round-3 blockers are removed, and what is left is tested against PRODUCTION-SHAPED data.
 * Every test here was run against 021d775 (or is a structural check of a removed path) before the fix: see docs/harness/WP-03-ARTIFACTS.md.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { auditLog, batches, testQuestions, tests } from "@/db/schema";
import { harnessArtifacts } from "@/db/harness/artifacts";
import { loadAuthorityFromDb, type AuthorityFor, type HarnessEnabled } from "@/server/harness/artifacts/acl";
import { deliverArtifact } from "@/server/harness/artifacts/delivery";
import { createArtifact } from "@/server/harness/artifacts/service";
import { answerText, loadTestProjection } from "@/server/harness/artifacts/source";
import { stageTestDocument } from "@/server/harness/artifacts/stage";
import { ArtifactCancelled, saveArtifact, SourceChanged } from "@/server/harness/artifacts/store";
import { ARTIFACT_KINDS } from "@/server/harness/artifacts/limits";
import tool from "@/server/harness/tools/artifact-create.tool";
import { newRunId } from "@/server/harness/core/ids";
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
    const bytes = Buffer.from("a\r\n");
    const attempt = async (mutate: (tid: string) => Promise<void>, undo: (tid: string) => Promise<void>, enabled?: HarnessEnabled) => {
      const tid = await seedTest(db);
      const m = await stage(db, { testId: tid });
      await mutate(tid);
      const r = await saveArtifact(db, authorityFor, { kind: "csv", bytes, name: "n", manifest: m, enabled }).then(() => null, (e) => e);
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
  it("a run cancelled or past its deadline during the save transaction rolls back the row and the charge", async () => {
    const before = await ledger(db);
    const rows = (await db.select().from(harnessArtifacts)).length;
    const ac = new AbortController();
    const abortingAuthority: AuthorityFor = (d) => async (id) => { const a = await loadAuthorityFromDb(d)(id); ac.abort(); return a; }; // cancelled while the save transaction is open
    await expect(saveArtifact(db, abortingAuthority, { kind: "csv", bytes: Buffer.from("a\r\n"), name: "n", manifest: await stage(db), signal: ac.signal })).rejects.toBeInstanceOf(ArtifactCancelled);
    expect((await db.select().from(harnessArtifacts)).length).toBe(rows);
    expect(await ledger(db)).toEqual(before);
    let late = false;
    const slowAuthority: AuthorityFor = (d) => async (id) => { const a = await loadAuthorityFromDb(d)(id); await new Promise((r) => setTimeout(r, 40)); late = true; return a; };
    await expect(saveArtifact(db, slowAuthority, { kind: "csv", bytes: Buffer.from("a\r\n"), name: "n", manifest: await stage(db), deadlineAt: Date.now() + 15 })).rejects.toBeInstanceOf(ArtifactCancelled);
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

describe("H3N-12: the SQL packet revokes direct AND delegated privileges and verifies the effective result", () => {
  type C = { exec(s: string): Promise<unknown>; query(s: string): Promise<{ rows: Record<string, unknown>[] }> };
  const client = (d: DB) => (d as unknown as { $client: C }).$client;
  const LEGACY = readFileSync(resolve(__dirname, "h03_legacy_1c658ae.sql.txt"), "utf8");
  const TABLES = ["harness_artifacts", "harness_artifact_budget"];

  it("from the legacy packet: drops permissive policies, revokes table, column, PUBLIC and delegated (grant option) privileges, keeps the owner, seeds the month, is idempotent", async () => {
    const c = client(await createTestDb(false));
    await c.exec("CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE other_reader NOLOGIN; CREATE ROLE grantor_b NOLOGIN; CREATE ROLE reader_c NOLOGIN; CREATE ROLE member_of_c NOLOGIN IN ROLE reader_c;");
    await c.exec(LEGACY);
    const month = new Date().toISOString().slice(0, 7);
    await c.exec(`UPDATE harness_artifact_budget SET month_key = '${month}', month_bytes = 1234 WHERE id = 'global'`);
    await c.exec("CREATE POLICY legacy_open ON harness_artifacts FOR ALL USING (true) WITH CHECK (true); CREATE POLICY legacy_open2 ON harness_artifact_budget FOR SELECT USING (true);");
    await c.exec("GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON harness_artifacts TO anon, other_reader; GRANT SELECT (id) ON harness_artifact_budget TO authenticated; GRANT ALL ON harness_artifact_budget TO PUBLIC;");
    // Delegated chain: the owner grants to grantor_b WITH GRANT OPTION, grantor_b grants on to reader_c (a grant the owner did not make).
    await c.exec("GRANT SELECT, INSERT ON harness_artifacts TO grantor_b WITH GRANT OPTION; GRANT SELECT (id) ON harness_artifact_budget TO grantor_b WITH GRANT OPTION;");
    await c.exec("SET ROLE grantor_b; GRANT SELECT, INSERT ON harness_artifacts TO reader_c; GRANT SELECT (id) ON harness_artifact_budget TO reader_c; RESET ROLE;");
    await c.exec(SQL_FILE);
    const pol = await c.query("SELECT tablename, policyname, permissive FROM pg_policies WHERE tablename LIKE 'harness_artifact%'");
    expect(pol.rows.every((r) => r.permissive === "RESTRICTIVE")).toBe(true);
    expect(pol.rows.map((r) => r.policyname).sort()).toEqual(["harness_artifact_budget_deny_all", "harness_artifacts_deny_all"]);
    for (const role of ["anon", "authenticated", "other_reader", "grantor_b", "reader_c", "member_of_c", "public"]) {
      for (const t of TABLES) {
        const r = await c.query(`SELECT has_table_privilege('${role}', '${t}', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS tbl, has_any_column_privilege('${role}', '${t}', 'SELECT, INSERT, UPDATE, REFERENCES') AS col`);
        expect(r.rows[0], `${role} on ${t}`).toEqual({ tbl: false, col: false });
      }
    }
    // Effective denial through the roles an API would use, and unchanged access for the server's own (owner) role.
    for (const role of ["anon", "authenticated", "reader_c", "member_of_c"]) {
      await c.exec(`SET ROLE ${role}`);
      await expect(c.query("SELECT * FROM harness_artifacts")).rejects.toThrow(/permission denied/i);
      await expect(c.query("SELECT id FROM harness_artifact_budget")).rejects.toThrow(/permission denied/i);
      await c.exec("RESET ROLE");
    }
    await c.exec("INSERT INTO harness_artifacts (id, owner_actor_id, run_id, purpose, sensitivity, acl, kind, name, bytes, content, expires_at) VALUES ('art_x','00000000-0000-4000-8000-000000000001','run_x','p','D1','{}','csv','n',3,'\\x616263', now())");
    expect(Number((await c.query("SELECT count(*) AS n FROM harness_artifacts")).rows[0].n)).toBe(1);
    expect(Number((await c.query(`SELECT month_bytes FROM harness_artifact_budget WHERE id = 'm:${month}'`)).rows[0]?.month_bytes)).toBe(1234);
    await c.exec(SQL_FILE); // idempotent
    expect(Number((await c.query("SELECT count(*) AS n FROM harness_artifacts")).rows[0].n)).toBe(1);
    // The row-level rules: a ready file must hold exactly `bytes` bytes.
    await expect(c.exec("UPDATE harness_artifacts SET bytes = 4 WHERE id = 'art_x'")).rejects.toThrow(/harness_artifacts_content_chk/);
  });
  it("a legacy object-store file blocks the upgrade (it cannot be carried over); a legacy tombstone does not", async () => {
    const live = client(await createTestDb(false));
    await live.exec(LEGACY);
    await live.exec("INSERT INTO harness_artifacts (id, owner_actor_id, run_id, purpose, sensitivity, acl, kind, name, bytes, bucket, storage_key, status, expires_at) VALUES ('art_l','00000000-0000-4000-8000-000000000001','run_x','p','D1','{}','csv','n',1,'b','k','ready', now())");
    await expect(live.exec(SQL_FILE)).rejects.toThrow(/object-store files/);
    const dead = client(await createTestDb(false));
    await dead.exec(LEGACY);
    await dead.exec("INSERT INTO harness_artifacts (id, owner_actor_id, run_id, purpose, sensitivity, acl, kind, name, bytes, bucket, storage_key, status, expires_at) VALUES ('art_d','00000000-0000-4000-8000-000000000001','','','D1','{}','csv','',1,'b','k','deleted', now())");
    await dead.exec(SQL_FILE);
    expect((await dead.query("SELECT status, octet_length(content) AS n FROM harness_artifacts")).rows[0]).toEqual({ status: "deleted", n: 0 });
    expect((await dead.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'harness_artifacts' AND column_name IN ('bucket','storage_key')")).rows).toHaveLength(0);
  });
});

