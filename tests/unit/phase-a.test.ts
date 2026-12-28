/**
 * Phase A (scale): keyset pagination, search, trigram indexes, the two money fixes from BUGHUNT-1
 * (feeSummary int overflow, payment idempotency key).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { createStudent, enrolStudent, pageEnrolments, pageStudents } from "@/server/students";
import { createBatch, pageBatches } from "@/server/academic";
import { rebuildCollectionsDaily } from "@/server/summaries";
import { duesSummary, feeSummary, listDues, pageDues, pagePayments, paymentsSummary, recordPayment, saveFeePlan, totalDues } from "@/server/fees";
import { duesByBranchOnce, duesTotalOnce } from "@/server/dashboards";
import { decodeCursor, encodeCursor, finishPage, pageSize } from "@/server/paging";
import { todayIST } from "@/lib/money";

let db: DB;
let owner: Scope;
let adminGeeta: Scope;
let adminKalyanpur: Scope;
const today = todayIST();

async function scopeFor(id: string) {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("seed user missing");
  return makeScope(u);
}

let n = 0;
async function enrolment(scope: Scope, branchId: string, totalRupees = 1000) {
  n++;
  const plan = await saveFeePlan(db, scope, { branchId, name: `PA plan ${n}`, totalPaise: totalRupees * 100, gstPercent: 0, instalments: 1, firstDueDays: 0, gapDays: 30 });
  const batch = await createBatch(db, scope, { branchId, programmeId: DEMO_IDS.progJunior, name: `PA batch ${n}`, timing: "", startDate: null, endDate: null, capacity: 500, teacherIds: [] });
  const st = await createStudent(db, scope, { branchId, name: `PA Student ${n}`, phone: `9${String(600000000 + n)}`, guardianName: "", guardianPhone: "", className: "", school: "" });
  const e = await enrolStudent(db, scope, { studentId: st.id, batchId: batch.id, fee: { feePlanId: plan.id, discountPaise: 0, discountReason: "" } });
  return { enrolmentId: e.id, batchId: batch.id, studentId: st.id, plan };
}

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  adminKalyanpur = await scopeFor(DEMO_IDS.adminKalyanpur);
}, 120_000);

describe("paging helpers", () => {
  it("round-trips a cursor and rejects anything else", () => {
    const c = encodeCursor(["Asha", "0b7e"]);
    expect(decodeCursor(c, 2)).toEqual(["Asha", "0b7e"]);
    expect(decodeCursor(c, 3)).toBeNull();
    expect(decodeCursor("not-a-cursor", 2)).toBeNull();
    expect(decodeCursor(Buffer.from('{"a":1}').toString("base64url"), 1)).toBeNull();
    expect(decodeCursor(Buffer.from('[{"x":1},"a"]').toString("base64url"), 2)).toBeNull();
    expect(decodeCursor("x".repeat(500), 2)).toBeNull();
    expect(decodeCursor(undefined, 2)).toBeNull();
  });
  it("clamps the page size and finishes a page without showing the probe row", () => {
    expect(pageSize()).toBe(30);
    expect(pageSize(0)).toBe(30);
    expect(pageSize(5000)).toBe(50);
    expect(pageSize(7)).toBe(7);
    const p = finishPage([1, 2, 3], 2, (r) => [r]);
    expect(p.rows).toEqual([1, 2]);
    expect(decodeCursor(p.next, 1)).toEqual([2]);
    expect(finishPage([1, 2], 2, (r) => [r]).next).toBeNull();
    expect(finishPage([], 2, (r) => [r]).next).toBeNull();
  });
});

describe("students list: keyset pages and search", () => {
  const TOTAL = 55;
  const names: string[] = [];
  beforeAll(async () => {
    // 55 students in Geeta Nagar, with deliberate duplicate names so the id tie-breaker matters.
    for (let i = 0; i < TOTAL; i++) {
      const name = `Zed Pager ${String(Math.floor(i / 2)).padStart(2, "0")}`;
      names.push(name);
      await createStudent(db, adminGeeta, { branchId: DEMO_IDS.geeta, name, phone: `9${String(500000000 + i)}`, guardianName: "", guardianPhone: "", className: "", school: "" }, { confirmDuplicate: true });
    }
  }, 120_000);

  it("walks every row exactly once in a stable order, across page boundaries", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Awaited<ReturnType<typeof pageStudents>> = await pageStudents(db, adminGeeta, { q: "Zed Pager", size: 10, cursor: cursor ?? undefined });
      expect(page.rows.length).toBeLessThanOrEqual(10);
      seen.push(...page.rows.map((r) => r.id));
      cursor = page.next;
      pages++;
    } while (cursor && pages < 20);
    expect(pages).toBe(6);
    expect(seen.length).toBe(TOTAL);
    expect(new Set(seen).size).toBe(TOTAL);
  });

  it("an exact multiple of the page size ends without an empty extra page", async () => {
    const p1 = await pageStudents(db, adminGeeta, { q: "Zed Pager 00", size: 2 });
    expect(p1.rows.length).toBe(2);
    expect(p1.next).toBeNull();
  });

  it("is stable when a row is added between pages (nothing repeated or skipped before the cursor)", async () => {
    const first = await pageStudents(db, adminGeeta, { q: "Zed Pager", size: 10 });
    await createStudent(db, adminGeeta, { branchId: DEMO_IDS.geeta, name: "Aaa Inserted Zed Pager", phone: "9511111111", guardianName: "", guardianPhone: "", className: "", school: "" });
    const second = await pageStudents(db, adminGeeta, { q: "Zed Pager", size: 10, cursor: first.next ?? undefined });
    const firstIds = new Set(first.rows.map((r) => r.id));
    expect(second.rows.every((r) => !firstIds.has(r.id))).toBe(true);
  });

  it("a garbled cursor shows page 1 instead of failing", async () => {
    const a = await pageStudents(db, adminGeeta, { q: "Zed Pager", size: 5 });
    const b = await pageStudents(db, adminGeeta, { q: "Zed Pager", size: 5, cursor: "%%%garbage" });
    expect(b.rows.map((r) => r.id)).toEqual(a.rows.map((r) => r.id));
  });

  it("never returns more than one page, whatever size is asked", async () => {
    const p = await pageStudents(db, adminGeeta, { q: "Zed Pager", size: 100000 });
    expect(p.rows.length).toBe(50);
    expect(p.next).not.toBeNull();
  });

  it("searches by name and by phone digits, treats % and _ as plain text, drops NUL", async () => {
    expect((await pageStudents(db, adminGeeta, { q: "zed pager 03" })).rows.length).toBe(2);
    expect((await pageStudents(db, adminGeeta, { q: "9500000012" })).rows.map((r) => r.phone)).toEqual(["9500000012"]);
    expect((await pageStudents(db, adminGeeta, { q: "%" })).rows).toEqual([]);
    expect((await pageStudents(db, adminGeeta, { q: "Zed\u0000 Pager 03" })).rows.length).toBe(2);
  });

  it("keeps branch scoping on every page", async () => {
    const all = await pageStudents(db, adminKalyanpur, { q: "Zed Pager", size: 50 });
    expect(all.rows).toEqual([]);
    const ownerPage = await pageStudents(db, owner, { q: "Zed Pager", size: 50 });
    expect(ownerPage.rows.length).toBe(50);
    expect(ownerPage.rows.every((r) => r.branchId === DEMO_IDS.geeta)).toBe(true);
  });

  it("inactive students only appear on request", async () => {
    const [one] = (await pageStudents(db, adminGeeta, { q: "Zed Pager 00", size: 1 })).rows;
    await db.update(s.students).set({ active: false }).where(eq(s.students.id, one.id));
    expect((await pageStudents(db, adminGeeta, { q: "Zed Pager 00" })).rows.some((r) => r.id === one.id)).toBe(false);
    expect((await pageStudents(db, adminGeeta, { q: "Zed Pager 00", includeInactive: true })).rows.some((r) => r.id === one.id)).toBe(true);
  });
});

describe("batches and enrolments lists", () => {
  it("pages batches in a stable order and searches by name", async () => {
    for (let i = 0; i < 7; i++) await createBatch(db, adminGeeta, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: `Pager Batch ${i}`, timing: "", startDate: null, endDate: null, capacity: 20, teacherIds: [] });
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const p = await pageBatches(db, adminGeeta, { q: "Pager Batch", size: 3, cursor });
      seen.push(...p.rows.map((b) => b.name));
      cursor = p.next ?? undefined;
    } while (cursor);
    expect(seen).toEqual(Array.from({ length: 7 }, (_, i) => `Pager Batch ${i}`));
    expect((await pageBatches(db, adminKalyanpur, { q: "Pager Batch" })).rows).toEqual([]);
  });

  it("pages a batch roster with search and keeps branch scoping", async () => {
    const batch = await createBatch(db, adminGeeta, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: "Roster Batch", timing: "", startDate: null, endDate: null, capacity: 100, teacherIds: [] });
    for (let i = 0; i < 12; i++) {
      const st = await createStudent(db, adminGeeta, { branchId: DEMO_IDS.geeta, name: `Roster Kid ${String(i).padStart(2, "0")}`, phone: `9${String(400000000 + i)}`, guardianName: "", guardianPhone: "", className: "", school: "" });
      await enrolStudent(db, adminGeeta, { studentId: st.id, batchId: batch.id });
    }
    const p1 = await pageEnrolments(db, adminGeeta, { batchId: batch.id, size: 5 });
    expect(p1.rows.map((r) => r.studentName)).toEqual(["Roster Kid 00", "Roster Kid 01", "Roster Kid 02", "Roster Kid 03", "Roster Kid 04"]);
    const p3 = await pageEnrolments(db, adminGeeta, { batchId: batch.id, size: 5, cursor: (await pageEnrolments(db, adminGeeta, { batchId: batch.id, size: 5, cursor: p1.next ?? undefined })).next ?? undefined });
    expect(p3.rows.map((r) => r.studentName)).toEqual(["Roster Kid 10", "Roster Kid 11"]);
    expect(p3.next).toBeNull();
    expect((await pageEnrolments(db, adminGeeta, { batchId: batch.id, q: "kid 07" })).rows.length).toBe(1);
    expect((await pageEnrolments(db, adminKalyanpur, { batchId: batch.id })).rows).toEqual([]);
  });
});

describe("payments list and dues list", () => {
  it("pages payments newest first with a stable order and a summary that covers the whole filter", async () => {
    const { enrolmentId } = await enrolment(adminGeeta, DEMO_IDS.geeta, 1000);
    const marker = `PAY${Date.now() % 100000}`;
    for (let i = 0; i < 7; i++) await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 10000, mode: "cash", note: marker, idempotencyKey: `k-${marker}-${i}` });
    const before = await paymentsSummary(db, adminGeeta, { from: today, to: today });
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const p = await pagePayments(db, adminGeeta, { from: today, to: today, size: 3, cursor });
      expect(p.rows.length).toBeLessThanOrEqual(3);
      seen.push(...p.rows.map((r) => r.id));
      cursor = p.next ?? undefined;
      pages++;
    } while (cursor && pages < 100);
    expect(seen.length).toBe(before.count);
    expect(new Set(seen).size).toBe(seen.length);
    const first = await pagePayments(db, adminGeeta, { from: today, to: today, size: 3 });
    const nos = first.rows.map((r) => r.receiptNo);
    expect(nos).toEqual([...nos].sort((a, b) => b - a));
    expect(before.netPaise).toBeGreaterThanOrEqual(70000);
    expect((await pagePayments(db, adminKalyanpur, { from: today, to: today })).rows.some((r) => seen.includes(r.id))).toBe(false);
  });

  it("pages dues in name order, searches, and the summary matches the full set", async () => {
    for (let i = 0; i < 6; i++) await enrolment(adminGeeta, DEMO_IDS.geeta, 500 + i);
    // The SQL totals must equal the JS allocation over the full list (listDues is the reference implementation).
    const everything = await listDues(db, adminGeeta, { today });
    const full = { count: everything.length };
    const sum = await duesSummary(db, adminGeeta, { today });
    expect(sum.balancePaise).toBe(everything.reduce((a, r) => a + r.balancePaise, 0));
    expect(sum.overduePaise).toBe(everything.reduce((a, r) => a + r.overduePaise, 0));
    expect(sum.count).toBe(full.count);
    expect(sum.overdueCount).toBe(everything.filter((r) => r.overduePaise > 0).length);
    expect(await totalDues(db, adminGeeta)).toEqual({ balancePaise: sum.balancePaise, overduePaise: sum.overduePaise, count: sum.count, studentCount: sum.studentCount });
    // phase K: the dashboard reads the per-branch statement once and sums it; that sum is the same number as the separate total, for the owner and for a branch admin
    for (const sc of [owner, adminGeeta]) {
      const t = await totalDues(db, sc, {});
      const shared = await duesTotalOnce(db, sc, todayIST());
      expect(shared).toEqual({ balancePaise: t.balancePaise, overduePaise: t.overduePaise });
      expect([...(await duesByBranchOnce(db, sc, todayIST())).keys()].length).toBeGreaterThan(0);
    }
    const future = "2999-01-01";
    const evFuture = await listDues(db, adminGeeta, { today: future });
    expect((await duesSummary(db, adminGeeta, { today: future })).overduePaise).toBe(evFuture.reduce((a, r) => a + r.overduePaise, 0));
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const p = await pageDues(db, adminGeeta, { today, size: 4, cursor });
      seen.push(...p.rows.map((r) => r.enrolmentId));
      cursor = p.next ?? undefined;
    } while (cursor);
    expect(seen.length).toBe(full.count);
    expect(new Set(seen).size).toBe(full.count);
    expect((await pageDues(db, adminGeeta, { today, q: "PA Student" })).rows.every((r) => r.studentName.includes("PA Student"))).toBe(true);
    expect((await pageDues(db, adminKalyanpur, { today, q: "PA Student" })).rows).toEqual([]);
    const overdue = await pageDues(db, adminGeeta, { today: "2999-01-01", onlyOverdue: true, size: 50 });
    expect(overdue.rows.length).toBeGreaterThan(0);
    expect(overdue.rows.every((r) => r.overduePaise > 0)).toBe(true);
  });
});

describe("money: feeSummary no longer overflows 32 bits", () => {
  it("sums collections above Rs 2.1 crore", async () => {
    const { enrolmentId, studentId } = await enrolment(owner, DEMO_IDS.geeta, 1000);
    const day = "2026-03-15";
    const base = (await feeSummary(db, owner, { from: day, to: day })).receivedPaise;
    // Two payments just under the single-payment ceiling. Inserted directly: recordPayment rightly refuses them against a Rs 1,000 fee.
    for (const [i, no] of [900001, 900002].entries()) {
      await db.insert(s.payments).values({ branchId: DEMO_IDS.geeta, enrolmentId, studentId, amountPaise: 1_500_000_000 + i, mode: "bank", receivedOn: day, receiptNo: no });
    }
    // Rows inserted behind the app's back are not in the daily summary until it is rebuilt (the backfill script does exactly this).
    await rebuildCollectionsDaily(db);
    const r = await feeSummary(db, owner, { from: day, to: day });
    expect(r.receivedPaise - base).toBe(3_000_000_001);
    expect(typeof r.receivedPaise).toBe("number");
    expect(r.collectedPaise).toBe(r.receivedPaise - r.refundedPaise);
    expect((await paymentsSummary(db, owner, { from: day, to: day })).netPaise).toBeGreaterThanOrEqual(3_000_000_001);
  });
});

describe("money: payment idempotency key", () => {
  it("the same form token records one payment and returns the original receipt", async () => {
    const { enrolmentId } = await enrolment(adminGeeta, DEMO_IDS.geeta, 1000);
    const a = await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 20000, mode: "cash", idempotencyKey: "form-token-1" });
    const b = await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 20000, mode: "cash", idempotencyKey: "form-token-1" });
    expect(a.replayed).toBe(false);
    expect(b.replayed).toBe(true);
    expect(b.id).toBe(a.id);
    expect(b.receiptNo).toBe(a.receiptNo);
    const rows = await db.select().from(s.payments).where(eq(s.payments.enrolmentId, enrolmentId));
    expect(rows.length).toBe(1);
  });

  it("different tokens (or none) are different payments", async () => {
    const { enrolmentId } = await enrolment(adminGeeta, DEMO_IDS.geeta, 1000);
    await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 10000, mode: "cash", idempotencyKey: "tok-a" });
    await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 10000, mode: "cash", idempotencyKey: "tok-b" });
    await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 10000, mode: "cash" });
    await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 10000, mode: "cash" });
    expect((await db.select().from(s.payments).where(eq(s.payments.enrolmentId, enrolmentId))).length).toBe(4);
  });

  it("a replay is not an over-payment and does not move the receipt counter", async () => {
    const { enrolmentId } = await enrolment(adminGeeta, DEMO_IDS.geeta, 100);
    const a = await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 10000, mode: "cash", idempotencyKey: "tok-full" });
    // The balance is now zero: without the token the second submit would say "already fully paid".
    const b = await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 10000, mode: "cash", idempotencyKey: "tok-full" });
    expect(b.replayed).toBe(true);
    expect(b.id).toBe(a.id);
    const [{ v }] = await db.select({ v: s.branchCounters.value }).from(s.branchCounters).where(and(eq(s.branchCounters.branchId, DEMO_IDS.geeta), eq(s.branchCounters.kind, "receipt")));
    expect(v).toBe(a.receiptNo);
  });

  it("a token cannot be used to replay another enrolment's payment", async () => {
    const x = await enrolment(adminGeeta, DEMO_IDS.geeta, 1000);
    const y = await enrolment(adminGeeta, DEMO_IDS.geeta, 1000);
    await recordPayment(db, adminGeeta, { enrolmentId: x.enrolmentId, amountPaise: 10000, mode: "cash", idempotencyKey: "tok-shared" });
    await expect(recordPayment(db, adminGeeta, { enrolmentId: y.enrolmentId, amountPaise: 10000, mode: "cash", idempotencyKey: "tok-shared" })).rejects.toThrow(/already used/i);
    expect((await db.select().from(s.payments).where(eq(s.payments.enrolmentId, y.enrolmentId))).length).toBe(0);
  });

  it("the database refuses two rows with one token", async () => {
    const { enrolmentId, studentId } = await enrolment(adminGeeta, DEMO_IDS.geeta, 1000);
    const row = { branchId: DEMO_IDS.geeta, enrolmentId, studentId, amountPaise: 100, mode: "cash" as const, receivedOn: today, idempotencyKey: "tok-db" };
    await db.insert(s.payments).values({ ...row, receiptNo: 800001 });
    await expect(db.insert(s.payments).values({ ...row, receiptNo: 800002 })).rejects.toThrow();
  });
});

describe("indexes exist", () => {
  it("has the trigram and keyset indexes", async () => {
    const res = await db.execute(sql`select indexname from pg_indexes where schemaname = 'public' and indexname in ('students_name_trgm_idx','students_phone_trgm_idx','students_guardian_phone_trgm_idx','batches_name_trgm_idx','students_branch_name_idx','payments_branch_date_receipt_idx','payments_idempotency_uq','refunds_enrolment_idx')`);
    const rows = (Array.isArray(res) ? res : (res as unknown as { rows: unknown[] }).rows) as { indexname: string }[];
    expect(rows.length).toBe(8);
  });
});
