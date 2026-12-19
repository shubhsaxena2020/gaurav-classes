/** R7: the product is one centre. Migration 0021 folds every branch into the oldest one, non-destructively and idempotently. */
import { beforeAll, describe, expect, it } from "vitest";
import { and, count, eq, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS } from "@/db/seed";
import * as s from "@/db/schema";
import { migrations } from "@/db/migrations.generated";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { listBranches } from "@/server/branches";
import { pageStudents } from "@/server/students";
import { listBatches } from "@/server/academic";

const MIG = migrations.find((m) => m.tag.startsWith("0021_"))!;
const run = async (db: DB) => {
  for (const stmt of MIG.statements) await db.execute(sql.raw(stmt));
};
const BRANCH_TABLES = async (db: DB) =>
  (await db.execute(sql`select c.table_name as t from information_schema.columns c join information_schema.tables tb on tb.table_name = c.table_name and tb.table_schema = c.table_schema and tb.table_type = 'BASE TABLE' where c.table_schema = 'public' and c.column_name = 'branch_id' and c.table_name not in ('branches','audit_log','user_branches','branch_counters','ai_switches','branch_contacts') order by 1`)) as unknown as { rows?: { t: string }[] } & { t: string }[];
const names = (r: unknown): string[] => ((r as { rows?: { t: string }[] }).rows ?? (r as { t: string }[])).map((x) => x.t);

describe("the app demo world is one centre", () => {
  it("has exactly one active branch, Namak Factory, holding every student, batch and payment", async () => {
    const db = await createTestDb(true);
    const all = await db.select().from(s.branches);
    expect(all.filter((b) => b.active).map((b) => b.name)).toEqual(["Namak Factory"]);
    expect(all.filter((b) => !b.active)).toHaveLength(2);
    for (const t of ["students", "batches", "payments", "enrolments", "fee_plans"]) {
      const r = await db.execute(sql.raw(`select count(*)::int as n from ${t} where branch_id <> '${DEMO_IDS.geeta}'`));
      expect(((r as unknown as { rows?: { n: number }[] }).rows ?? (r as unknown as { n: number }[]))[0].n).toBe(0);
    }
    const [{ n: pays }] = await db.select({ n: count() }).from(s.payments);
    const [{ n: distinct }] = await db.select({ n: sql<number>`count(distinct receipt_no)::int` }).from(s.payments);
    expect(pays).toBe(14);
    expect(distinct).toBe(14);
  });
  it("lets the former Kalyanpur admin see the whole centre, and nothing else is a branch to pick", async () => {
    const db = await createTestDb(true);
    const sc = makeScope((await loadAuthedUser(db, DEMO_IDS.adminKalyanpur))!);
    expect(sc.branchIds).toEqual([DEMO_IDS.geeta]);
    expect((await listBranches(db, sc)).map((b) => b.name)).toEqual(["Namak Factory"]);
    expect((await pageStudents(db, sc, { includeInactive: true })).rows.length).toBeGreaterThanOrEqual(10);
    expect((await listBatches(db, sc)).length).toBeGreaterThanOrEqual(4);
  });
});

describe("migration 0021 on the three-branch fixture", () => {
  let db: DB;
  let before: Record<string, number>;
  beforeAll(async () => {
    db = await createTestDb("multi");
    // a batch name that will clash with the kept branch's, and one more same-day cash close in two branches
    await db.insert(s.batches).values({ branchId: DEMO_IDS.kalyanpur, programmeId: DEMO_IDS.progJunior, name: "Class 10 Morning", timing: "x", capacity: 5 });
    await db.insert(s.cashCloses).values([
      { branchId: DEMO_IDS.geeta, closeDate: "2026-06-01", expectedPaise: 1000, countedPaise: 1000 },
      { branchId: DEMO_IDS.kalyanpur, closeDate: "2026-06-01", expectedPaise: 500, countedPaise: 450 },
    ]);
    before = {};
    for (const t of ["students", "batches", "enrolments", "payments", "refunds", "fee_instalments", "attendance_sessions", "announcements"]) {
      const r = await db.execute(sql.raw(`select count(*)::int as n from ${t}`));
      before[t] = ((r as unknown as { rows?: { n: number }[] }).rows ?? (r as unknown as { n: number }[]))[0].n;
    }
    await run(db);
  });

  it("keeps the oldest branch as Namak Factory and archives the others without deleting them", async () => {
    const rows = await db.select().from(s.branches);
    expect(rows).toHaveLength(3);
    expect(rows.find((b) => b.id === DEMO_IDS.geeta)).toMatchObject({ name: "Namak Factory", active: true });
    for (const id of [DEMO_IDS.kalyanpur, DEMO_IDS.kakadeo]) expect(rows.find((b) => b.id === id)).toMatchObject({ active: false });
  });
  it("leaves no row in any branch-scoped table pointing at an archived branch, and loses no rows", async () => {
    for (const t of names(await BRANCH_TABLES(db))) {
      const r = await db.execute(sql.raw(`select count(*)::int as n from ${t} where branch_id <> '${DEMO_IDS.geeta}'`));
      expect(((r as unknown as { rows?: { n: number }[] }).rows ?? (r as unknown as { n: number }[]))[0].n, t).toBe(0);
    }
    for (const [t, n] of Object.entries(before)) {
      const r = await db.execute(sql.raw(`select count(*)::int as n from ${t}`));
      expect(((r as unknown as { rows?: { n: number }[] }).rows ?? (r as unknown as { n: number }[]))[0].n, t).toBe(n);
    }
  });
  it("renames the clashing batch deterministically and offsets clashing receipt numbers, keeping the old label in the note", async () => {
    const dup = await db.select({ name: s.batches.name }).from(s.batches).where(eq(s.batches.id, (await db.select({ id: s.batches.id }).from(s.batches).where(eq(s.batches.name, "Class 10 Morning (KP)")))[0].id));
    expect(dup[0].name).toBe("Class 10 Morning (KP)");
    const pays = await db.select({ no: s.payments.receiptNo, note: s.payments.note, branch: s.payments.branchId }).from(s.payments);
    expect(new Set(pays.map((p) => p.no)).size).toBe(pays.length);
    expect(pays.filter((p) => /\[was KP-\d{5} at Kalyanpur\]/.test(p.note)).length).toBeGreaterThan(0);
    const [ctr] = await db.select().from(s.branchCounters).where(and(eq(s.branchCounters.branchId, DEMO_IDS.geeta), eq(s.branchCounters.kind, "receipt")));
    expect(ctr.value).toBe(Math.max(...pays.map((p) => p.no)));
  });
  it("sums same-day cash closes into the kept row and records every merge in the audit log", async () => {
    const [c] = await db.select().from(s.cashCloses).where(and(eq(s.cashCloses.branchId, DEMO_IDS.geeta), eq(s.cashCloses.closeDate, "2026-06-01")));
    expect(c).toMatchObject({ expectedPaise: 1500, countedPaise: 1450 });
    const log = await db.select().from(s.auditLog).where(eq(s.auditLog.action, "centre.merge"));
    expect(log.map((l) => (l.details as { fromCode: string }).fromCode).sort()).toEqual(["KD", "KP"]);
    expect(JSON.stringify(log.find((l) => (l.details as { fromCode: string }).fromCode === "KP")!.details)).toContain("cash_closes");
  });
  it("makes every user belong to the one centre", async () => {
    const ub = await db.select().from(s.userBranches);
    expect(ub.every((r) => r.branchId === DEMO_IDS.geeta)).toBe(true);
    expect(ub.some((r) => r.userId === DEMO_IDS.adminKalyanpur)).toBe(true);
  });
  it("is idempotent: a second run changes nothing and adds no audit rows", async () => {
    const [{ n: a1 }] = await db.select({ n: count() }).from(s.auditLog);
    const snap = JSON.stringify(await db.select({ id: s.payments.id, no: s.payments.receiptNo }).from(s.payments).orderBy(s.payments.id));
    await run(db);
    const [{ n: a2 }] = await db.select({ n: count() }).from(s.auditLog);
    expect(a2).toBe(a1);
    expect(JSON.stringify(await db.select({ id: s.payments.id, no: s.payments.receiptNo }).from(s.payments).orderBy(s.payments.id))).toBe(snap);
  });
  it("is a no-op on a database with a single branch (only the name is set) and on an empty one", async () => {
    const one = await createTestDb(true);
    const [{ n: a1 }] = await one.select({ n: count() }).from(s.auditLog);
    await run(one);
    expect((await one.select({ n: count() }).from(s.auditLog))[0].n).toBe(a1);
    await run(await createTestDb(false));
  });
});
