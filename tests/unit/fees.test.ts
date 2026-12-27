import { describe, it, expect, beforeAll } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { createStudent, enrolStudent, listEnrolments } from "@/server/students";
import { createBatch } from "@/server/academic";
import {
  allocateInstalments,
  closeCashDay,
  computeFee,
  getCashDay,
  getLedger,
  getReceipt,
  listCashCloses,
  listDues,
  listFeePlans,
  listPayments,
  recordPayment,
  refundPayment,
  saveFeePlan,
  searchFeeEnrolments,
  setEnrolmentFee,
  setFeePlanActive,
  totalDues,
} from "@/server/fees";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, formatINR, gstOn, parseRupees, receiptLabel, splitAmount, todayIST, upiLink } from "@/lib/money";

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

/** A fresh Geeta Nagar student enrolled with a Rs 1,000 single-instalment plan. */
let counter = 0;
async function freshEnrolment(scope: Scope, branchId: string, totalRupees = 1000, opts: { gst?: number; instalments?: number } = {}) {
  counter++;
  const plan = await saveFeePlan(db, scope, { branchId, name: `Plan ${counter}-${totalRupees}`, totalPaise: totalRupees * 100, gstPercent: opts.gst ?? 0, instalments: opts.instalments ?? 1, firstDueDays: 0, gapDays: 30 });
  const batch = await createBatch(db, scope, { branchId, programmeId: DEMO_IDS.progJunior, name: `Fee Batch ${counter}`, timing: "", startDate: null, endDate: null, capacity: 50, teacherIds: [] });
  const st = await createStudent(db, scope, { branchId, name: `Fee Student ${counter}`, phone: `9${String(800000000 + counter)}`, guardianName: "", guardianPhone: "", className: "", school: "" });
  const enr = await enrolStudent(db, scope, { studentId: st.id, batchId: batch.id, fee: { feePlanId: plan.id, discountPaise: 0, discountReason: "" } });
  return { plan, batch, student: st, enrolmentId: enr.id };
}

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  adminKalyanpur = await scopeFor(DEMO_IDS.adminKalyanpur);
});

describe("money helpers", () => {
  it("parses and formats rupees", () => {
    expect(parseRupees("1,500")).toBe(150000);
    expect(parseRupees("Rs 99.5")).toBe(9950);
    expect(parseRupees("12.345")).toBeNull();
    expect(parseRupees("-5")).toBeNull();
    expect(parseRupees("abc")).toBeNull();
    expect(formatINR(1234500)).toBe("₹12,345");
    expect(formatINR(150)).toBe("₹1.50");
    expect(formatINR(10000000)).toBe("₹1,00,000");
  });
  it("splits amounts exactly and computes GST", () => {
    expect(splitAmount(10000, 3)).toEqual([3334, 3333, 3333]);
    expect(splitAmount(10000, 3).reduce((a, b) => a + b, 0)).toBe(10000);
    expect(gstOn(100000, 18)).toBe(18000);
    expect(computeFee(100000, 10000, 0)).toEqual({ gstPaise: 0, totalPaise: 90000 });
    expect(computeFee(100000, 10000, 18)).toEqual({ gstPaise: 16200, totalPaise: 106200 });
    expect(addDays("2026-01-31", 30)).toBe("2026-03-02");
  });
  it("builds a UPI deep link with the amount and note", () => {
    const link = upiLink({ vpa: "demo.gn@upi", payeeName: "Gaurav Classes (demo)", amountPaise: 150050, note: "Fee GN-00012" });
    expect(link.startsWith("upi://pay?")).toBe(true);
    const q = new URLSearchParams(link.slice("upi://pay?".length));
    expect(q.get("pa")).toBe("demo.gn@upi");
    expect(q.get("pn")).toBe("Gaurav Classes (demo)");
    expect(q.get("am")).toBe("1500.50");
    expect(q.get("cu")).toBe("INR");
    expect(q.get("tn")).toBe("Fee GN-00012");
    expect(upiLink({ vpa: "a@b", payeeName: "X" })).not.toContain("am=");
  });
  it("labels receipts with the branch prefix", () => {
    expect(receiptLabel("GN", 12)).toBe("GN-00012");
    expect(receiptLabel("", 1)).toBe("RC-00001");
  });
});

describe("fee plans and the instalment schedule", () => {
  it("snapshots the fee on the enrolment and splits it into instalments that sum to the total", async () => {
    const { enrolmentId } = await freshEnrolment(adminGeeta, DEMO_IDS.geeta, 10000, { instalments: 3 });
    const l = (await getLedger(db, adminGeeta, enrolmentId))!;
    expect(l.totalFeePaise).toBe(1_000_000);
    expect(l.instalments.map((i) => i.amountPaise)).toEqual([333334, 333333, 333333]);
    expect(l.instalments.reduce((a, i) => a + i.amountPaise, 0)).toBe(l.totalFeePaise);
    expect(l.instalments.map((i) => i.dueOn)).toEqual([expect.any(String), addDays(l.instalments[0].dueOn, 30), addDays(l.instalments[0].dueOn, 60)]);
  });

  it("GST is off by default and adds to the total only when the plan sets it", async () => {
    const off = (await getLedger(db, adminGeeta, (await freshEnrolment(adminGeeta, DEMO_IDS.geeta, 1000)).enrolmentId))!;
    expect(off.gstPercent).toBe(0);
    expect(off.gstPaise).toBe(0);
    expect(off.totalFeePaise).toBe(100000);
    await expect(freshEnrolment(adminGeeta, DEMO_IDS.geeta, 1000, { gst: 18 })).rejects.toThrow(/GSTIN/);
    await db.update(s.branches).set({ gstin: "09DEMPC1234A1Z2" }).where(eq(s.branches.id, DEMO_IDS.geeta));
    try {
      const on = (await getLedger(db, adminGeeta, (await freshEnrolment(adminGeeta, DEMO_IDS.geeta, 1000, { gst: 18 })).enrolmentId))!;
      expect(on.gstPaise).toBe(18000);
      expect(on.totalFeePaise).toBe(118000);
    } finally {
      await db.update(s.branches).set({ gstin: "" }).where(eq(s.branches.id, DEMO_IDS.geeta));
    }
  });

  it("discount needs a reason and cannot exceed the fee; the fee is frozen after the first payment", async () => {
    const { plan, enrolmentId } = await freshEnrolment(adminGeeta, DEMO_IDS.geeta, 1000);
    await expect(setEnrolmentFee(db, adminGeeta, enrolmentId, { feePlanId: plan.id, discountPaise: 10000, discountReason: "" })).rejects.toThrow(/reason/);
    await expect(setEnrolmentFee(db, adminGeeta, enrolmentId, { feePlanId: plan.id, discountPaise: 200000, discountReason: "too much" })).rejects.toThrow(/more than the fee/);
    await setEnrolmentFee(db, adminGeeta, enrolmentId, { feePlanId: plan.id, discountPaise: 20000, discountReason: "Scholarship" });
    expect((await getLedger(db, adminGeeta, enrolmentId))!.totalFeePaise).toBe(80000);
    await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 10000, mode: "cash" });
    await expect(setEnrolmentFee(db, adminGeeta, enrolmentId, { feePlanId: plan.id, discountPaise: 0, discountReason: "" })).rejects.toThrow(/Payments were already recorded/);
  });

  it("payments are refused while no fee is assigned, and for switched-off plans", async () => {
    const st = await createStudent(db, adminGeeta, { branchId: DEMO_IDS.geeta, name: "No Fee Yet", phone: "9811100001", guardianName: "", guardianPhone: "", className: "", school: "" });
    const enr = await enrolStudent(db, adminGeeta, { studentId: st.id, batchId: DEMO_IDS.batchGnMaths10 });
    await expect(recordPayment(db, adminGeeta, { enrolmentId: enr.id, amountPaise: 100, mode: "cash" })).rejects.toThrow(/No fee is set/);
    const { plan } = await freshEnrolment(adminGeeta, DEMO_IDS.geeta, 500);
    await setFeePlanActive(db, adminGeeta, plan.id, false);
    await expect(setEnrolmentFee(db, adminGeeta, enr.id, { feePlanId: plan.id, discountPaise: 0, discountReason: "" })).rejects.toThrow(/switched off/);
  });

  it("allocates money to instalments oldest-first", () => {
    const list = [
      { id: "a", seq: 1, dueOn: "2026-01-01", amountPaise: 1000 },
      { id: "b", seq: 2, dueOn: "2026-02-01", amountPaise: 1000 },
      { id: "c", seq: 3, dueOn: "2099-01-01", amountPaise: 1000 },
    ];
    expect(allocateInstalments(list, 1500, "2026-03-01").map((i) => [i.paidPaise, i.status])).toEqual([[1000, "paid"], [500, "overdue"], [0, "due"]]);
    expect(allocateInstalments(list, 0, "2026-01-15").map((i) => i.status)).toEqual(["overdue", "due", "due"]);
  });
});

describe("phase 3 acceptance: over-payment is blocked atomically", () => {
  it("rejects a single payment above the balance and an already-paid enrolment", async () => {
    const { enrolmentId } = await freshEnrolment(adminGeeta, DEMO_IDS.geeta, 1000);
    await expect(recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 100001, mode: "cash" })).rejects.toThrow(/more than the balance due/);
    await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 100000, mode: "upi", reference: "UTR1" });
    await expect(recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 100, mode: "cash" })).rejects.toThrow(/fully paid/);
    expect((await getLedger(db, adminGeeta, enrolmentId))!.balancePaise).toBe(0);
  });

  it("rejects zero, negative, fractional and future-dated payments", async () => {
    const { enrolmentId } = await freshEnrolment(adminGeeta, DEMO_IDS.geeta, 1000);
    for (const amountPaise of [0, -5, 10.5]) await expect(recordPayment(db, adminGeeta, { enrolmentId, amountPaise, mode: "cash" })).rejects.toThrow(UserError);
    await expect(recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 100, mode: "cash", receivedOn: addDays(today, 1) })).rejects.toThrow(/future/);
    expect((await listPayments(db, adminGeeta, { enrolmentId })).length).toBe(0);
  });

  it("simultaneous payments can never exceed the fee: 10 x Rs 300 against Rs 1,000 lets exactly 3 through", async () => {
    const { enrolmentId } = await freshEnrolment(adminGeeta, DEMO_IDS.geeta, 1000);
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 30000, mode: "cash" })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(7);
    const l = (await getLedger(db, adminGeeta, enrolmentId))!;
    expect(l.paidPaise).toBe(90000);
    expect(l.balancePaise).toBe(10000);
  });
});

describe("phase 3 acceptance: receipt numbers are unique per branch under concurrent requests", () => {
  it("40 concurrent payments across two branches get distinct, gap-free numbers per branch", async () => {
    const geeta: string[] = [];
    const kal: string[] = [];
    for (let i = 0; i < 4; i++) geeta.push((await freshEnrolment(adminGeeta, DEMO_IDS.geeta, 10000)).enrolmentId);
    for (let i = 0; i < 4; i++) kal.push((await freshEnrolment(adminKalyanpur, DEMO_IDS.kalyanpur, 10000)).enrolmentId);
    const maxBefore = async (branchId: string) => {
      const [r] = await db.select({ m: sql<number>`coalesce(max(${s.payments.receiptNo}), 0)::int` }).from(s.payments).where(eq(s.payments.branchId, branchId));
      return r.m;
    };
    const g0 = await maxBefore(DEMO_IDS.geeta);
    const k0 = await maxBefore(DEMO_IDS.kalyanpur);
    const jobs: Promise<{ branchId: string; receiptNo: number }>[] = [];
    for (let i = 0; i < 20; i++) {
      jobs.push(recordPayment(db, adminGeeta, { enrolmentId: geeta[i % 4], amountPaise: 10000, mode: "cash" }));
      jobs.push(recordPayment(db, adminKalyanpur, { enrolmentId: kal[i % 4], amountPaise: 10000, mode: "upi", reference: `UTR${i}` }));
    }
    const rows = await Promise.all(jobs);
    for (const [branchId, before] of [[DEMO_IDS.geeta, g0], [DEMO_IDS.kalyanpur, k0]] as const) {
      const nums = rows.filter((r) => r.branchId === branchId).map((r) => r.receiptNo).sort((a, b) => a - b);
      expect(nums).toHaveLength(20);
      expect(new Set(nums).size).toBe(20);
      expect(nums).toEqual(Array.from({ length: 20 }, (_, i) => before + 1 + i));
    }
    // The same number may exist in two branches (counters are per branch), but never twice in one.
    const dup = await db.execute(sql`select branch_id, receipt_no, count(*) from payments group by 1, 2 having count(*) > 1`);
    expect((dup as unknown as { rows?: unknown[] }).rows ?? (dup as unknown as unknown[])).toHaveLength(0);
  });

  it("a failed payment does not burn a receipt number", async () => {
    const { enrolmentId } = await freshEnrolment(adminGeeta, DEMO_IDS.geeta, 1000);
    const [{ m }] = await db.select({ m: sql<number>`max(${s.payments.receiptNo})::int` }).from(s.payments).where(eq(s.payments.branchId, DEMO_IDS.geeta));
    await expect(recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 999999, mode: "cash" })).rejects.toThrow(UserError);
    const p = await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 1000, mode: "cash" });
    expect(p.receiptNo).toBe(m + 1);
  });
});

describe("phase 3 acceptance: dues total matches payments", () => {
  it("sum of dues equals total fees minus net payments, for every branch and per row", async () => {
    for (const [scope, branchId] of [[owner, undefined], [adminGeeta, DEMO_IDS.geeta], [adminKalyanpur, DEMO_IDS.kalyanpur]] as const) {
      const dues = await listDues(db, scope, { branchId });
      const [fees] = await db
        .select({ t: sql<number>`coalesce(sum(${s.enrolments.totalFeePaise}), 0)::int` })
        .from(s.enrolments)
        .where(and(eq(s.enrolments.status, "active"), sql`${s.enrolments.totalFeePaise} > 0`, branchId ? eq(s.enrolments.branchId, branchId) : undefined));
      const [paid] = await db
        .select({ t: sql<number>`coalesce(sum(${s.payments.amountPaise}), 0)::int` })
        .from(s.payments)
        .innerJoin(s.enrolments, eq(s.enrolments.id, s.payments.enrolmentId))
        .where(and(eq(s.enrolments.status, "active"), sql`${s.enrolments.totalFeePaise} > 0`, branchId ? eq(s.payments.branchId, branchId) : undefined));
      const [refunded] = await db
        .select({ t: sql<number>`coalesce(sum(${s.refunds.amountPaise}), 0)::int` })
        .from(s.refunds)
        .innerJoin(s.enrolments, eq(s.enrolments.id, s.refunds.enrolmentId))
        .where(and(eq(s.enrolments.status, "active"), sql`${s.enrolments.totalFeePaise} > 0`, branchId ? eq(s.refunds.branchId, branchId) : undefined));
      const expected = fees.t - (paid.t - refunded.t);
      expect(dues.reduce((a, r) => a + r.balancePaise, 0)).toBe(expected);
      expect((await totalDues(db, scope, { branchId })).balancePaise).toBe(expected);
      for (const r of dues) {
        expect(r.balancePaise).toBe(r.totalFeePaise - r.netPaidPaise);
        expect(r.balancePaise).toBeGreaterThan(0);
        expect(r.overduePaise).toBeLessThanOrEqual(r.balancePaise);
      }
    }
  });

  it("a payment lowers that student's dues by exactly the amount, and fully paid students leave the list", async () => {
    const { enrolmentId, student } = await freshEnrolment(adminGeeta, DEMO_IDS.geeta, 2000);
    const before = (await totalDues(db, adminGeeta)).balancePaise;
    await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 50000, mode: "cash" });
    expect((await totalDues(db, adminGeeta)).balancePaise).toBe(before - 50000);
    await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 150000, mode: "cash" });
    expect((await totalDues(db, adminGeeta)).balancePaise).toBe(before - 200000);
    expect((await listDues(db, adminGeeta)).some((d) => d.studentId === student.id)).toBe(false);
  });

  it("the seeded demo has overdue and upcoming dues, sorted by amount overdue", async () => {
    const dues = await listDues(db, owner);
    expect(dues.length).toBeGreaterThan(3);
    expect(dues.some((d) => d.overduePaise > 0)).toBe(true);
    const overs = dues.map((d) => d.overduePaise);
    expect(overs).toEqual([...overs].sort((a, b) => b - a));
    expect((await listDues(db, owner, { onlyOverdue: true })).every((d) => d.overduePaise > 0)).toBe(true);
  });

  it("search finds a student's enrolment by name or phone", async () => {
    expect((await searchFeeEnrolments(db, adminGeeta, "Aarav")).map((r) => r.studentName)).toEqual(["Aarav Demo Sharma"]);
    expect((await searchFeeEnrolments(db, adminGeeta, "9000001001")).length).toBe(1);
    expect(await searchFeeEnrolments(db, adminGeeta, "Rohan")).toEqual([]);
  });
});

describe("refunds", () => {
  it("refunds part of a payment, blocks refunding more than was paid, and reopens the balance", async () => {
    const { enrolmentId } = await freshEnrolment(adminGeeta, DEMO_IDS.geeta, 1000);
    const p = await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 60000, mode: "upi", reference: "UTR9" });
    await expect(refundPayment(db, adminGeeta, { paymentId: p.id, amountPaise: 60001, reason: "Too much" })).rejects.toThrow(/At most/);
    await expect(refundPayment(db, adminGeeta, { paymentId: p.id, amountPaise: 1000, reason: "" })).rejects.toThrow(/reason/);
    await refundPayment(db, adminGeeta, { paymentId: p.id, amountPaise: 20000, reason: "Left the batch early" });
    const l = (await getLedger(db, adminGeeta, enrolmentId))!;
    expect(l.paidPaise).toBe(60000);
    expect(l.refundedPaise).toBe(20000);
    expect(l.netPaidPaise).toBe(40000);
    expect(l.balancePaise).toBe(60000);
    await expect(refundPayment(db, adminGeeta, { paymentId: p.id, amountPaise: 40001, reason: "again" })).rejects.toThrow(/At most/);
    await refundPayment(db, adminGeeta, { paymentId: p.id, amountPaise: 40000, reason: "Full refund", dropEnrolment: true });
    const after = (await getLedger(db, adminGeeta, enrolmentId))!;
    expect(after.status).toBe("dropped");
    // A dropped enrolment no longer counts as dues.
    expect((await listDues(db, adminGeeta)).some((d) => d.enrolmentId === enrolmentId)).toBe(false);
    await expect(refundPayment(db, adminGeeta, { paymentId: p.id, amountPaise: 1, reason: "nothing left" })).rejects.toThrow(/already refunded/);
  });

  it("concurrent refunds cannot exceed the payment", async () => {
    const { enrolmentId } = await freshEnrolment(adminGeeta, DEMO_IDS.geeta, 1000);
    const p = await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 50000, mode: "cash" });
    const res = await Promise.allSettled(Array.from({ length: 6 }, () => refundPayment(db, adminGeeta, { paymentId: p.id, amountPaise: 20000, reason: "race" })));
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect((await getLedger(db, adminGeeta, enrolmentId))!.refundedPaise).toBe(40000);
  });
});

describe("receipts", () => {
  it("shows branch, student, running totals and the receipt label", async () => {
    const { enrolmentId } = await freshEnrolment(adminKalyanpur, DEMO_IDS.kalyanpur, 3000);
    const a = await recordPayment(db, adminKalyanpur, { enrolmentId, amountPaise: 100000, mode: "cash" });
    const b = await recordPayment(db, adminKalyanpur, { enrolmentId, amountPaise: 50000, mode: "upi", reference: "UTR55" });
    const r1 = (await getReceipt(db, adminKalyanpur, a.id))!;
    const r2 = (await getReceipt(db, adminKalyanpur, b.id))!;
    expect(r1.receiptLabel).toBe(`KP-${String(a.receiptNo).padStart(5, "0")}`);
    expect(r1.paidToDatePaise).toBe(100000);
    expect(r1.balanceAfterPaise).toBe(200000);
    expect(r2.paidToDatePaise).toBe(150000);
    expect(r2.balanceAfterPaise).toBe(150000);
    expect(r2.branch.upiVpa).toBe("demo.kalyanpur@upi");
    expect(r2.reference).toBe("UTR55");
  });
});

describe("daily cash close", () => {
  it("expected cash = cash payments minus cash refunds for the day; UPI is reported but not counted as cash", async () => {
    const day = addDays(today, -400);
    const { enrolmentId } = await freshEnrolment(adminGeeta, DEMO_IDS.geeta, 5000);
    await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 100000, mode: "cash", receivedOn: day });
    const p = await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 50000, mode: "cash", receivedOn: day });
    await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 70000, mode: "upi", reference: "U", receivedOn: day });
    await refundPayment(db, adminGeeta, { paymentId: p.id, amountPaise: 10000, reason: "Overcharged", refundedOn: day });
    const d = await getCashDay(db, adminGeeta, DEMO_IDS.geeta, day);
    expect(d.byMode).toEqual({ cash: 150000, upi: 70000, bank: 0, cheque: 0 });
    expect(d.expectedCashPaise).toBe(140000);
    expect(d.totalCollectedPaise).toBe(220000 - 10000);
    const close = await closeCashDay(db, adminGeeta, { branchId: DEMO_IDS.geeta, date: day, countedPaise: 139000, note: "Rs 10 short" });
    expect(close.expectedPaise).toBe(140000);
    expect(close.countedPaise - close.expectedPaise).toBe(-1000);
    await expect(closeCashDay(db, adminGeeta, { branchId: DEMO_IDS.geeta, date: day, countedPaise: 140000 })).rejects.toThrow(/already closed/);
    // Once closed, nothing can be recorded on that date for that branch...
    await expect(recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 100, mode: "cash", receivedOn: day })).rejects.toThrow(/already closed/);
    await expect(refundPayment(db, adminGeeta, { paymentId: p.id, amountPaise: 100, reason: "late", refundedOn: day })).rejects.toThrow(/already closed/);
    // ...but today is still open.
    await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 100, mode: "cash" });
    expect((await listCashCloses(db, adminGeeta)).some((c) => c.id === close.id)).toBe(true);
  });

  it("cannot close a future day or count a negative amount", async () => {
    await expect(closeCashDay(db, adminGeeta, { branchId: DEMO_IDS.geeta, date: addDays(today, 1), countedPaise: 0 })).rejects.toThrow(/not happened/);
    await expect(closeCashDay(db, adminGeeta, { branchId: DEMO_IDS.geeta, date: addDays(today, -500), countedPaise: -1 })).rejects.toThrow(UserError);
  });
});

describe("branch isolation for fees", () => {
  it("a branch admin cannot read another branch's plans, payments, ledger, receipts, dues or cash closes", async () => {
    const kal = await freshEnrolment(adminKalyanpur, DEMO_IDS.kalyanpur, 1000);
    const pay = await recordPayment(db, adminKalyanpur, { enrolmentId: kal.enrolmentId, amountPaise: 10000, mode: "cash" });
    expect((await listFeePlans(db, adminGeeta)).every((p) => p.branchId === DEMO_IDS.geeta)).toBe(true);
    expect(await getLedger(db, adminGeeta, kal.enrolmentId)).toBeNull();
    expect(await getReceipt(db, adminGeeta, pay.id)).toBeNull();
    expect((await listPayments(db, adminGeeta, { limit: 1000 })).every((p) => p.branchId === DEMO_IDS.geeta)).toBe(true);
    expect(await listPayments(db, adminGeeta, { branchId: DEMO_IDS.kalyanpur })).toEqual([]);
    expect(await listPayments(db, adminGeeta, { enrolmentId: kal.enrolmentId })).toEqual([]);
    expect((await listDues(db, adminGeeta)).every((d) => d.branchId === DEMO_IDS.geeta)).toBe(true);
    expect(await listDues(db, adminGeeta, { branchId: DEMO_IDS.kalyanpur })).toEqual([]);
    expect(await searchFeeEnrolments(db, adminGeeta, kal.student.name)).toEqual([]);
    expect((await listCashCloses(db, adminGeeta)).every((c) => c.branchId === DEMO_IDS.geeta)).toBe(true);
    expect((await listEnrolments(db, adminGeeta, { studentId: kal.student.id })).length).toBe(0);
    // The super admin sees both.
    expect(await getReceipt(db, owner, pay.id)).not.toBeNull();
  });

  it("a branch admin cannot write money rows in another branch", async () => {
    const kal = await freshEnrolment(adminKalyanpur, DEMO_IDS.kalyanpur, 1000);
    const pay = await recordPayment(db, adminKalyanpur, { enrolmentId: kal.enrolmentId, amountPaise: 10000, mode: "cash" });
    await expect(recordPayment(db, adminGeeta, { enrolmentId: kal.enrolmentId, amountPaise: 100, mode: "cash" })).rejects.toThrow(UserError);
    await expect(refundPayment(db, adminGeeta, { paymentId: pay.id, amountPaise: 100, reason: "attempt" })).rejects.toThrow(UserError);
    await expect(setEnrolmentFee(db, adminGeeta, kal.enrolmentId, { feePlanId: kal.plan.id, discountPaise: 0, discountReason: "" })).rejects.toThrow(UserError);
    await expect(saveFeePlan(db, adminGeeta, { branchId: DEMO_IDS.kalyanpur, name: "Rogue plan", totalPaise: 100, gstPercent: 0, instalments: 1, firstDueDays: 0, gapDays: 30 })).rejects.toThrow(AuthzError);
    await expect(saveFeePlan(db, adminGeeta, { id: kal.plan.id, branchId: DEMO_IDS.geeta, name: "Hijack", totalPaise: 100, gstPercent: 0, instalments: 1, firstDueDays: 0, gapDays: 30 })).rejects.toThrow(UserError);
    await expect(setFeePlanActive(db, adminGeeta, kal.plan.id, false)).rejects.toThrow(UserError);
    await expect(closeCashDay(db, adminGeeta, { branchId: DEMO_IDS.kalyanpur, date: today, countedPaise: 0 })).rejects.toThrow(AuthzError);
    await expect(getCashDay(db, adminGeeta, DEMO_IDS.kalyanpur, today)).rejects.toThrow(AuthzError);
    // A plan from another branch cannot be applied either, even by the super admin.
    const gnPlan = (await listFeePlans(db, owner, { branchId: DEMO_IDS.geeta }))[0];
    const fresh = await freshEnrolment(adminKalyanpur, DEMO_IDS.kalyanpur, 500);
    await expect(setEnrolmentFee(db, owner, fresh.enrolmentId, { feePlanId: gnPlan.id, discountPaise: 0, discountReason: "" })).rejects.toThrow(/fee plan of this branch/);
    const ledger = (await getLedger(db, owner, kal.enrolmentId))!;
    expect(ledger.paidPaise).toBe(10000);
    expect(ledger.refundedPaise).toBe(0);
  });

  it("money audit entries carry ids and amounts only, never names or phone numbers", async () => {
    const { enrolmentId, student } = await freshEnrolment(adminGeeta, DEMO_IDS.geeta, 1000);
    const p = await recordPayment(db, adminGeeta, { enrolmentId, amountPaise: 1000, mode: "upi", reference: "SECRETREF" });
    const rows = await db.select().from(s.auditLog).where(and(eq(s.auditLog.entityId, p.id)));
    expect(rows.map((r) => r.action)).toEqual(["payment.record"]);
    const text = JSON.stringify(rows);
    expect(text).not.toContain(student.name);
    expect(text).not.toContain(student.phone);
    expect(text).not.toContain("SECRETREF");
    expect(rows[0].branchId).toBe(DEMO_IDS.geeta);
  });
});
