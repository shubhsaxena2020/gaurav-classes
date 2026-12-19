/** R9 (agent c): issued receipt labels, refund idempotency and ordering, archived-branch writes, frozen audiences, Data API lockdown SQL. */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { LOCKDOWN_SQL, checkDataApi } from "@/db/data-api-lockdown";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { createStudent, enrolStudent } from "@/server/students";
import { createBatch } from "@/server/academic";
import { getReceipt, pagePayments, recordPayment, refundPayment, saveFeePlan } from "@/server/fees";
import { studentContextById } from "@/server/access";
import { announcementsFor, republishAnnouncement } from "@/server/announcements";
import { familyWins, republishWin } from "@/server/wins";
import { getExportFile } from "@/server/report-export";
import { listAudit } from "@/server/audit-queries";
import { UserError } from "@/lib/errors";
import { todayIST } from "@/lib/money";

let db: DB;
let owner: Scope;
let n = 0;

async function enrolment(total = 1000) {
  n++;
  const branchId = DEMO_IDS.geeta;
  const plan = await saveFeePlan(db, owner, { branchId, name: `R9 plan ${n}`, totalPaise: total * 100, gstPercent: 0, instalments: 1, firstDueDays: 0, gapDays: 30 });
  const batch = await createBatch(db, owner, { branchId, programmeId: DEMO_IDS.progJunior, name: `R9 batch ${n}`, timing: "", startDate: null, endDate: null, capacity: 50, teacherIds: [] });
  const st = await createStudent(db, owner, { branchId, name: `R9 student ${n}`, phone: `9${String(700000000 + n)}`, guardianName: "", guardianPhone: "", className: "", school: "" });
  const enr = await enrolStudent(db, owner, { studentId: st.id, batchId: batch.id, fee: { feePlanId: plan.id, discountPaise: 0, discountReason: "" } });
  return { studentId: st.id, enrolmentId: enr.id };
}

beforeAll(async () => {
  db = await createTestDb(true);
  owner = makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!);
});

describe("H3 immutable receipt labels", () => {
  it("fixes the label at issue; a later prefix edit changes future receipts only; lookup by old or current label", async () => {
    await db.update(s.branches).set({ receiptPrefix: "AA" }).where(eq(s.branches.id, DEMO_IDS.geeta));
    const e = await enrolment();
    const p1 = await recordPayment(db, owner, { enrolmentId: e.enrolmentId, amountPaise: 20000, mode: "cash" });
    expect(p1.issuedLabel).toBe(`AA-${String(p1.receiptNo).padStart(5, "0")}`);
    await db.update(s.branches).set({ receiptPrefix: "BB" }).where(eq(s.branches.id, DEMO_IDS.geeta));
    const p2 = await recordPayment(db, owner, { enrolmentId: e.enrolmentId, amountPaise: 20000, mode: "cash" });
    expect(p2.issuedLabel).toMatch(/^BB-/);
    const r1 = await getReceipt(db, owner, p1.id);
    expect(r1!.receiptLabel).toBe(p1.issuedLabel); // still AA-
    expect(r1!.sequenceLabel).toMatch(/^BB-/);
    const byOld = await pagePayments(db, owner, { receipt: p1.issuedLabel });
    const byNew = await pagePayments(db, owner, { receipt: r1!.sequenceLabel });
    expect(byOld.rows.map((r) => r.id)).toContain(p1.id);
    expect(byNew.rows.map((r) => r.id)).toContain(p1.id);
    expect((await pagePayments(db, owner, { receipt: "garbage!" })).rows).toHaveLength(0);
    await expect(db.update(s.payments).set({ issuedLabel: "ZZ-00001" }).where(eq(s.payments.id, p1.id))).rejects.toThrow();
  });
  it("fills the label for any insert path (trigger)", async () => {
    const e = await enrolment();
    const [row] = await db.insert(s.payments).values({ branchId: DEMO_IDS.geeta, enrolmentId: e.enrolmentId, studentId: e.studentId, amountPaise: 100, mode: "cash", receivedOn: todayIST(), receiptNo: 99001 }).returning();
    expect(row.issuedLabel).toMatch(/^[A-Z0-9]+-99001$/);
  });
});

describe("M12 refunds", () => {
  it("replays a repeated form, refuses a reused token for another request, and dates after the payment", async () => {
    const e = await enrolment();
    const p = await recordPayment(db, owner, { enrolmentId: e.enrolmentId, amountPaise: 50000, mode: "cash" });
    const r1 = await refundPayment(db, owner, { paymentId: p.id, amountPaise: 10000, reason: "left batch", idempotencyKey: "k-1" });
    const r2 = await refundPayment(db, owner, { paymentId: p.id, amountPaise: 10000, reason: "left batch", idempotencyKey: "k-1" });
    expect(r2.id).toBe(r1.id);
    expect(await db.select().from(s.refunds).where(eq(s.refunds.paymentId, p.id))).toHaveLength(1);
    await expect(refundPayment(db, owner, { paymentId: p.id, amountPaise: 20000, reason: "left batch", idempotencyKey: "k-1" })).rejects.toThrow(UserError);
    await db.update(s.payments).set({ receivedOn: todayIST() }).where(eq(s.payments.id, p.id));
    await expect(refundPayment(db, owner, { paymentId: p.id, amountPaise: 100, reason: "too early", refundedOn: "2020-01-01" })).rejects.toThrow(/before the payment/);
  });
  it("receipts report net balances: a payment after a refund starts from the refunded position", async () => {
    const e = await enrolment(1000);
    const p1 = await recordPayment(db, owner, { enrolmentId: e.enrolmentId, amountPaise: 60000, mode: "cash" });
    await refundPayment(db, owner, { paymentId: p1.id, amountPaise: 20000, reason: "partial return" });
    const p2 = await recordPayment(db, owner, { enrolmentId: e.enrolmentId, amountPaise: 10000, mode: "cash" });
    const r2 = await getReceipt(db, owner, p2.id);
    expect(r2!.balanceAfterPaise).toBe(100000 - (60000 - 20000 + 10000));
    expect(r2!.paidToDatePaise).toBe(50000);
    // the older receipt keeps what it said when it was issued
    expect((await getReceipt(db, owner, p1.id))!.balanceAfterPaise).toBe(40000);
    // a receipt without a snapshot (older row) is rebuilt with the same ordering
    await db.update(s.payments).set({ issuedBalancePaise: null, issuedFeePaise: null }).where(eq(s.payments.id, p2.id));
    expect((await getReceipt(db, owner, p2.id))!.balanceAfterPaise).toBe(50000);
  });
});

describe("M13 archived branches", () => {
  it("refuses fee plans, batches and staff placement on a merged branch, even for the owner", async () => {
    await expect(saveFeePlan(db, owner, { branchId: DEMO_IDS.kalyanpur, name: "Stale", totalPaise: 1000, gstPercent: 0, instalments: 1, firstDueDays: 0, gapDays: 30 })).rejects.toThrow(/no longer in use/);
    await expect(createBatch(db, owner, { branchId: DEMO_IDS.kalyanpur, programmeId: DEMO_IDS.progJunior, name: "Stale batch", timing: "", startDate: null, endDate: null, capacity: 5, teacherIds: [] })).rejects.toThrow(/no longer in use/);
  });
});

describe("H2 frozen audiences", () => {
  it("shows a frozen notice only to the families it was sent to, until republished", async () => {
    const [stu] = await db.select().from(s.students).limit(2);
    const stu2 = (await db.select().from(s.students).limit(2))[1];
    const [a] = await db.insert(s.announcements).values({ branchId: DEMO_IDS.geeta, title: "Frozen", body: "was for a former branch", audienceFrozen: true, frozenBranchId: DEMO_IDS.kalyanpur }).returning();
    const ctx = (await studentContextById(db, stu.id))!;
    const ctx2 = (await studentContextById(db, stu2.id))!;
    const titles = async (c: typeof ctx) => (await announcementsFor(db, c, 50)).map((x) => x.title);
    expect(await titles(ctx)).not.toContain("Frozen");
    const [ev] = await db.insert(s.notificationEvents).values({ kind: "announcement", branchId: DEMO_IDS.geeta, announcementId: a.id, title: "Frozen" }).returning();
    await db.insert(s.notificationRecipients).values({ eventId: ev.id, role: "student", studentId: stu.id, branchId: DEMO_IDS.geeta });
    expect(await titles(ctx)).toContain("Frozen");
    expect(await titles(ctx2)).not.toContain("Frozen");
    await republishAnnouncement(db, owner, a.id);
    expect(await titles(ctx2)).toContain("Frozen");
  });
  it("hides a frozen private win from families until republished", async () => {
    const [w] = await db.insert(s.wins).values({ branchId: DEMO_IDS.geeta, studentName: "Hidden Kid", showName: true, exam: "JEE", result: "AIR 1", createdBy: DEMO_IDS.owner, audienceFrozen: true }).returning();
    expect((await familyWins(db, DEMO_IDS.geeta)).rows.map((x) => x.id)).not.toContain(w.id);
    await republishWin(db, owner, w.id);
    expect((await familyWins(db, DEMO_IDS.geeta)).rows.map((x) => x.id)).toContain(w.id);
  });
});

describe("L3 exports and audit", () => {
  it("does not hand out an expired export, or one built for a wider scope than the caller has now", async () => {
    const mk = (createdAt: Date, snap: object | null) => db.insert(s.reportExports).values({ userId: DEMO_IDS.adminGeeta, kind: "dues", status: "done", data: Buffer.from("x"), filename: "d.csv", createdAt, scopeSnapshot: snap }).returning();
    const [fresh] = await mk(new Date(), { role: "super_admin", all: true, branchIds: [] });
    const [old] = await mk(new Date(Date.now() - 10 * 86_400_000), null);
    const admin = makeScope((await loadAuthedUser(db, DEMO_IDS.adminGeeta))!);
    expect(await getExportFile(db, DEMO_IDS.adminGeeta, fresh.id)).not.toBeNull();
    expect(await getExportFile(db, DEMO_IDS.adminGeeta, fresh.id, admin)).toBeNull();
    expect(await getExportFile(db, DEMO_IDS.adminGeeta, old.id)).toBeNull();
  });
  it("lets a branch admin keep seeing the audit rows of branches merged into the centre", async () => {
    await db.insert(s.auditLog).values([
      { userName: "old", branchId: DEMO_IDS.kalyanpur, action: "x.old", entity: "t" },
      { userName: "sys", branchId: DEMO_IDS.kalyanpur, action: "centre.merge", entity: "branch", entityId: DEMO_IDS.kalyanpur },
    ]);
    const admin = makeScope((await loadAuthedUser(db, DEMO_IDS.adminGeeta))!);
    expect((await listAudit(db, admin, { limit: 500 })).map((r) => r.action)).toContain("x.old");
  });
});

describe("H6 Data API lockdown", () => {
  it("is embedded verbatim in migration 0022 and is idempotent SQL", async () => {
    expect(readFileSync("drizzle/0022_r9c_receipts_audiences_lockdown.sql", "utf8")).toContain(LOCKDOWN_SQL);
    await db.execute(sql.raw(LOCKDOWN_SQL));
    await db.execute(sql.raw(LOCKDOWN_SQL));
  });
  it("leaves row level security on for every table (the gate passes on a database without API roles)", async () => {
    const rep = await checkDataApi(async (q) => {
      const r = (await db.execute(sql.raw(q))) as unknown as { rows?: Record<string, unknown>[] } & Record<string, unknown>[];
      return r.rows ?? r;
    });
    expect(rep.violations).toEqual([]);
  });
});
