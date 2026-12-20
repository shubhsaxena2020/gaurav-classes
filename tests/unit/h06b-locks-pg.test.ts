/**
 * WP-06b round 9, blocker 3: the enrolment import and the assistant's fee binding must not deadlock. Needs two real connections, so it runs only with TEST_PG_URL
 * set to a throwaway local Postgres (e.g. postgres://postgres:x@127.0.0.1:55432/postgres); skipped otherwise. PGlite is one connection and cannot show a lock cycle.
 *
 * The import-style transaction is the real `KINDS.enrolments.apply` (it locks every existing enrolment of the students in ascending id, up front) and the assistant-style
 * transaction is the real `bindingFor("record_fee", ..., { lock: true })` (it locks all of the student's enrolments ORDER BY id). Both then hold their locks briefly so the
 * two overlap on the same student, over many rounds, and neither may fail with a deadlock (SQLSTATE 40P01).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as s from "@/db/schema";
import type { DB } from "@/db";
import { migrations } from "@/db/migrations.generated";
import { seed, DEMO_IDS } from "@/db/seed";
import { makeScope, type Scope } from "@/server/scope";
import { loadAuthedUser } from "@/server/auth-core";
import { KINDS } from "@/server/import-kinds";
import { bindingFor } from "@/server/ai/agent/bindings";
import { todayIST } from "@/lib/money";

const url = process.env.TEST_PG_URL;

describe.skipIf(!url)("h06b round 9: import and assistant lock enrolments in one order (real Postgres)", () => {
  let admin: ReturnType<typeof postgres>;
  let client: ReturnType<typeof postgres>;
  let dbName = "";
  let db: DB;
  let gn: Scope;

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} });
    dbName = `gc_h06locks_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    await admin.unsafe(`create database ${dbName}`);
    const u = new URL(url!);
    u.pathname = `/${dbName}`;
    client = postgres(u.toString(), { max: 8, prepare: false, onnotice: () => {} });
    for (const m of migrations) for (const stmt of m.statements) await client.unsafe(stmt);
    db = drizzle(client, { schema: s }) as unknown as DB;
    await seed(db, { multiBranch: true });
    gn = makeScope((await loadAuthedUser(db, DEMO_IDS.adminGeeta))!);
  }, 400_000);

  afterAll(async () => {
    await client?.end({ timeout: 5 });
    if (dbName) await admin.unsafe(`drop database if exists ${dbName} with (force)`);
    await admin?.end({ timeout: 5 });
  });

  it("two overlapping transactions on the same student's enrolments never deadlock", async () => {
    // A student with two enrolments in one branch: take the first active enrolment and add a second one in another batch of the same branch.
    const [first] = await db.select().from(s.enrolments).where(and(eq(s.enrolments.branchId, DEMO_IDS.geeta), eq(s.enrolments.status, "active"))).limit(1);
    expect(first).toBeTruthy();
    const [otherBatch] = await db.select().from(s.batches).where(and(eq(s.batches.branchId, DEMO_IDS.geeta), sql`${s.batches.id} <> ${first.batchId}`)).limit(1);
    expect(otherBatch).toBeTruthy();
    const [second] = await db.insert(s.enrolments).values({ studentId: first.studentId, batchId: otherBatch.id, branchId: DEMO_IDS.geeta, joinedOn: todayIST(), status: "dropped" }).returning();
    const rows = [{ line: 1, data: { studentId: first.studentId, batchId: second.batchId, joinedOn: todayIST(), fee: null } }];
    const hold = (tx: DB) => tx.execute(sql`select pg_sleep(0.05)`);
    const errors: unknown[] = [];
    for (let i = 0; i < 15; i++) {
      await db.update(s.enrolments).set({ status: "dropped" }).where(eq(s.enrolments.id, second.id));
      const importTx = db.transaction(async (raw) => {
        const tx = raw as unknown as DB;
        await KINDS.enrolments.apply(tx, { scope: gn, branchId: DEMO_IDS.geeta }, rows);
        await hold(tx);
      });
      const assistantTx = db.transaction(async (raw) => {
        const tx = raw as unknown as DB;
        await bindingFor(tx, "record_fee", { enrolmentId: second.id, studentName: "x", amountPaise: 100, receivedOn: todayIST() }, { lock: true, scope: gn });
        await hold(tx);
      });
      for (const r of await Promise.allSettled([importTx, assistantTx])) if (r.status === "rejected") errors.push(r.reason);
    }
    expect(errors.map((e) => String((e as { code?: string; message?: string })?.code ?? (e as Error)?.message))).toEqual([]);
  }, 120_000);
});
