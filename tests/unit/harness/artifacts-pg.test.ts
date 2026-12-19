/**
 * Real-Postgres checks (bytea through postgres.js, snapshot isolation, lock contention, delegated grants with real roles).
 * Skipped unless H03_PG_URL points at a THROWAWAY database, e.g. a loopback `docker run postgres:17-alpine --cpus=2`. Never point it at a real database:
 * it creates and drops a schema and a few roles.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "@/db/schema";
import type { DB } from "@/db";
import { harnessArtifactBudget, harnessArtifacts } from "@/db/harness/artifacts";
import { auditLog, batchTeachers } from "@/db/schema";
import { loadAuthorityFromDb, type HarnessEnabled } from "@/server/harness/artifacts/acl";
import { deliverArtifact } from "@/server/harness/artifacts/delivery";
import { ArtifactCancelled, createArtifact } from "@/server/harness/artifacts/store";
import { ids, pdfText, REVOKE_BATCH, SQL_FILE, stage } from "./artifacts-helpers";

const URL = process.env.H03_PG_URL;
const S = "public"; // the migrations qualify "public." explicitly, so the throwaway database's public schema is recreated
const sfx = Math.random().toString(36).slice(2, 8);
const roles = { anon: `h03_anon_${sfx}`, b: `h03_b_${sfx}`, c: `h03_c_${sfx}` };

describe.skipIf(!URL)("WP-03 on real Postgres", () => {
  let admin: ReturnType<typeof postgres>;
  let pg: ReturnType<typeof postgres>;
  let db: DB;
  let ownerDb: DB; // a second pool: a different connection, to act as "another request"
  let other: ReturnType<typeof postgres>;

  beforeAll(async () => {
    admin = postgres(URL!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; GRANT USAGE ON SCHEMA public TO PUBLIC`);
    const opts = { max: 4, onnotice: () => {}, connection: { search_path: "public" } };
    pg = postgres(URL!, opts);
    other = postgres(URL!, { ...opts, max: 2 });
    await pg.unsafe("CREATE EXTENSION IF NOT EXISTS pg_trgm");
    const { migrations } = await import("@/db/migrations.generated");
    for (const m of migrations) for (const stmt of m.statements) await pg.unsafe(stmt);
    db = drizzle(pg, { schema }) as unknown as DB;
    ownerDb = drizzle(other, { schema }) as unknown as DB;
    const { seed } = await import("@/db/seed");
    await seed(db, { multiBranch: true });
    await pg.unsafe(SQL_FILE);
  }, 120_000);
  afterAll(async () => {
    await admin.unsafe(`DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; ${Object.values(roles).map((r) => `DROP ROLE IF EXISTS ${r};`).join(" ")}`).catch(() => {});
    await Promise.all([admin?.end(), pg?.end(), other?.end()]);
  });

  it("bytea round-trips a PDF byte for byte through postgres.js, and the row-level CHECK holds", async () => {
    const a = await createArtifact(db, loadAuthorityFromDb, { kind: "pdf", name: "n", manifest: await stage(db, { contentKind: "key" }) });
    const [row] = await ownerDb.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, a.artifactId));
    expect(Buffer.isBuffer(row.content)).toBe(true);
    expect(row.content.length).toBe(a.bytes);
    expect(row.content.subarray(0, 5).toString()).toBe("%PDF-");
    expect((await pdfText(row.content)).pages.join("\n")).toContain("Answer: B");
    await expect(ownerDb.update(harnessArtifacts).set({ bytes: a.bytes + 1 }).where(eq(harnessArtifacts.id, a.artifactId))).rejects.toThrow();
  });

  it("the release transaction is ONE snapshot: a revocation committed from another connection mid-request does not tear the decision, and the next request is denied", async () => {
    const a = await createArtifact(db, loadAuthorityFromDb, { kind: "csv", name: "n", manifest: await stage(db, { batch: REVOKE_BATCH }) });
    let fired = false;
    // Runs inside the release transaction AFTER the authority was loaded and BEFORE the batch right is checked.
    const revokeMidRequest: HarnessEnabled = async () => {
      if (!fired) { fired = true; await ownerDb.delete(batchTeachers).where(and(eq(batchTeachers.batchId, REVOKE_BATCH), eq(batchTeachers.teacherId, ids.teacherMath))); }
      return true;
    };
    const first = await deliverArtifact({ db, authorityFor: loadAuthorityFromDb, enabled: revokeMidRequest, user: { id: ids.teacherMath, name: "T" }, ip: "x" }, a.artifactId);
    expect(fired).toBe(true);
    expect(first.status).toBe(200); // the whole decision saw the pre-revocation snapshot, and its audit row committed with it
    const second = await deliverArtifact({ db, authorityFor: loadAuthorityFromDb, user: { id: ids.teacherMath, name: "T" }, ip: "x" }, a.artifactId);
    expect(second.status).toBe(404);
    const audits = (await db.select().from(auditLog).where(eq(auditLog.action, "harness.artifact.download"))).filter((x) => x.entityId === a.artifactId);
    expect(audits).toHaveLength(1);
    await db.insert(batchTeachers).values({ batchId: REVOKE_BATCH, teacherId: ids.teacherMath });
  });

  it("a deadline that passes while the save waits on the budget lock creates nothing", async () => {
    const m = await stage(db);
    const before = (await db.select().from(harnessArtifacts)).length;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const holder = ownerDb.transaction(async (tx) => {
      await tx.select().from(harnessArtifactBudget).where(eq(harnessArtifactBudget.id, "global")).for("update");
      await held;
    });
    await new Promise((r) => setTimeout(r, 100));
    const save = createArtifact(db, loadAuthorityFromDb, { kind: "csv", name: "n", manifest: m, deadlineAt: Date.now() + 150 }).then(() => null, (e: unknown) => e);
    await new Promise((r) => setTimeout(r, 400)); // the deadline passes while the save is blocked
    release();
    await holder;
    expect(await save).toBeInstanceOf(ArtifactCancelled);
    expect((await db.select().from(harnessArtifacts)).length).toBe(before);
  });

  it("delegated grants: after the packet no role (direct, delegated, column-level, inherited) can read, and the owner still can", async () => {
    await admin.unsafe(`CREATE ROLE ${roles.anon} NOLOGIN; CREATE ROLE ${roles.b} NOLOGIN; CREATE ROLE ${roles.c} NOLOGIN;`);
    await admin.unsafe(`GRANT USAGE ON SCHEMA ${S} TO ${roles.anon}, ${roles.b}, ${roles.c}`);
    await pg.unsafe(`GRANT ALL ON harness_artifacts TO ${roles.anon}; GRANT SELECT, INSERT ON harness_artifacts TO ${roles.b} WITH GRANT OPTION; GRANT SELECT (id) ON harness_artifact_budget TO ${roles.b} WITH GRANT OPTION;`);
    await admin.unsafe(`SET ROLE ${roles.b}; GRANT SELECT, INSERT ON ${S}.harness_artifacts TO ${roles.c}; GRANT SELECT (id) ON ${S}.harness_artifact_budget TO ${roles.c}; RESET ROLE;`);
    const before = await admin.unsafe(`SELECT has_table_privilege('${roles.c}', '${S}.harness_artifacts', 'SELECT') AS c`);
    expect(before[0].c).toBe(true); // the chain really exists
    await pg.unsafe(SQL_FILE);
    for (const r of Object.values(roles)) {
      const x = await admin.unsafe(`SELECT has_table_privilege('${r}', '${S}.harness_artifacts', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS t, has_any_column_privilege('${r}', '${S}.harness_artifact_budget', 'SELECT, INSERT, UPDATE, REFERENCES') AS col`);
      expect(x[0], r).toEqual({ t: false, col: false });
    }
    await admin.unsafe(`SET ROLE ${roles.c}`);
    await expect(admin.unsafe(`SELECT * FROM ${S}.harness_artifacts`)).rejects.toThrow(/permission denied/i);
    await admin.unsafe("RESET ROLE");
    expect((await db.select().from(harnessArtifacts)).length).toBeGreaterThan(0); // the server's own role is unaffected
  });

  it("effective access for the intended roles: the app runtime role (table owner) reads and writes; anon, authenticated and PUBLIC cannot, even with Supabase-style default privileges", async () => {
    const owner = `h03_owner_${sfx}`, nobody = `h03_nobody_${sfx}`, sch = `h03_roles_${sfx}`;
    // anon / authenticated are created only if missing (idempotent; they may already exist on a Supabase-like cluster).
    await admin.unsafe(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    END $$`);
    await admin.unsafe(`CREATE ROLE ${owner} NOLOGIN; CREATE ROLE ${nobody} NOLOGIN; CREATE SCHEMA ${sch} AUTHORIZATION ${owner}; GRANT USAGE ON SCHEMA ${sch} TO anon, authenticated, ${nobody}`);
    const one = postgres(URL!, { max: 1, onnotice: () => {}, connection: { search_path: sch } });
    try {
      await one.unsafe(`ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA ${sch} GRANT ALL ON TABLES TO anon, authenticated, PUBLIC`);
      await one.unsafe(`SET ROLE ${owner}`);
      await one.unsafe(SQL_FILE); // the migration runs as the app's own (owner) role
      await one.unsafe("INSERT INTO harness_artifacts (id, owner_actor_id, run_id, purpose, sensitivity, acl, kind, name, bytes, content, expires_at) VALUES ('art_x','00000000-0000-4000-8000-000000000001','r','p','D1','{}','csv','n',3,'\\x616263', now())");
      expect(Number((await one.unsafe("SELECT count(*) AS n FROM harness_artifacts"))[0].n)).toBe(1);
      await one.unsafe("UPDATE harness_artifact_budget SET retained_bytes = retained_bytes + 3 WHERE id = 'global'");
      for (const role of ["anon", "authenticated", nobody]) {
        await one.unsafe(`SET ROLE ${role}`);
        await expect(one.unsafe("SELECT * FROM harness_artifacts")).rejects.toThrow(/permission denied/i);
        await expect(one.unsafe("INSERT INTO harness_artifact_budget (id, cap_bytes, month_cap_bytes) VALUES ('x', 1, 1)")).rejects.toThrow(/permission denied/i);
        await one.unsafe("RESET ROLE");
        await one.unsafe(`SET ROLE ${owner}`);
      }
    } finally {
      await one.end();
      await admin.unsafe(`DROP SCHEMA IF EXISTS ${sch} CASCADE; DROP ROLE IF EXISTS ${owner}; DROP ROLE IF EXISTS ${nobody}`).catch(() => {});
    }
  });
});
