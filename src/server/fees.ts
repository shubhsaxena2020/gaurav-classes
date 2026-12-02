import { and, asc, desc, eq, gte, ilike, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, branchCounters, branches, cashCloses, enrolments, feeInstalments, feePlans, payments, programmes, refunds, students } from "@/db/schema";
import { noNul } from "@/lib/utils";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { REOPEN_REASONS, type ReopenReason } from "@/lib/cash-reasons";
import { addDays, formatINR, gstOn, receiptLabel, splitAmount, todayIST, isRealDate } from "@/lib/money";
import { assertBranch, branchCond, type Scope } from "./scope";

type Tx = DB;
export type PaymentMode = "cash" | "upi" | "bank" | "cheque";
export const PAYMENT_MODES: PaymentMode[] = ["cash", "upi", "bank", "cheque"];
/** Money columns are 32-bit integers (paise); anything typed above this would be a database error, not an amount. */
export const MAX_CASH_PAISE = 2_000_000_000;

// ---------------------------------------------------------------------------------------------
// Fee plans
// ---------------------------------------------------------------------------------------------
export type FeePlanInput = { branchId: string; name: string; totalPaise: number; gstPercent: number; instalments: number; firstDueDays: number; gapDays: number };
export type FeePlanRow = typeof feePlans.$inferSelect & { branchName: string };

export async function listFeePlans(db: DB, scope: Scope, opts: { branchId?: string } = {}): Promise<FeePlanRow[]> {
  const rows = await db
    .select({ p: feePlans, branchName: branches.name })
    .from(feePlans)
    .innerJoin(branches, eq(branches.id, feePlans.branchId))
    .where(and(isNull(feePlans.deletedAt), branchCond(scope, feePlans.branchId), opts.branchId ? eq(feePlans.branchId, opts.branchId) : undefined))
    .orderBy(asc(branches.name), asc(feePlans.name));
  return rows.map((r) => ({ ...r.p, branchName: r.branchName }));
}

export async function getFeePlan(db: DB, scope: Scope, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return (await listFeePlans(db, scope)).find((p) => p.id === id) ?? null;
}

function checkPlan(input: FeePlanInput) {
  const name = input.name.trim();
  if (name.length < 2) throw new UserError("Enter the plan name.");
  if (!Number.isInteger(input.totalPaise) || input.totalPaise <= 0) throw new UserError("Enter the total fee.");
  if (input.totalPaise > 2_000_000_00) throw new UserError("That fee is too large.");
  if (!Number.isInteger(input.gstPercent) || input.gstPercent < 0 || input.gstPercent > 28) throw new UserError("GST must be between 0 and 28 percent.");
  if (!Number.isInteger(input.instalments) || input.instalments < 1 || input.instalments > 12) throw new UserError("Instalments must be between 1 and 12.");
  if (!Number.isInteger(input.firstDueDays) || input.firstDueDays < 0 || input.firstDueDays > 365) throw new UserError("First due days must be between 0 and 365.");
  if (!Number.isInteger(input.gapDays) || input.gapDays < 1 || input.gapDays > 365) throw new UserError("Days between instalments must be between 1 and 365.");
  return name;
}

export async function saveFeePlan(db: DB, scope: Scope, input: FeePlanInput & { id?: string }, ip = "") {
  assertBranch(scope, input.branchId);
  const name = checkPlan(input);
  const values = { name, totalPaise: input.totalPaise, gstPercent: input.gstPercent, instalments: input.instalments, firstDueDays: input.firstDueDays, gapDays: input.gapDays };
  const dup = await db.select({ id: feePlans.id }).from(feePlans).where(and(eq(feePlans.branchId, input.branchId), sql`lower(${feePlans.name}) = ${name.toLowerCase()}`, isNull(feePlans.deletedAt)));
  if (dup.some((d) => d.id !== input.id)) throw new UserError(`This branch already has a plan named "${name}".`);
  if (input.id) {
    const existing = await getFeePlan(db, scope, input.id);
    if (!existing) throw new UserError("Fee plan not found.");
    // Changing a plan never rewrites fees already assigned: enrolments keep their own snapshot.
    const [row] = await db.update(feePlans).set({ ...values, updatedAt: new Date() }).where(eq(feePlans.id, input.id)).returning();
    await audit(db, { userId: scope.userId, userName: scope.userName, branchId: row.branchId, action: "feeplan.update", entity: "fee_plan", entityId: row.id, details: { totalPaise: row.totalPaise }, ip });
    return row;
  }
  const [row] = await db.insert(feePlans).values({ branchId: input.branchId, ...values }).returning();
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: row.branchId, action: "feeplan.create", entity: "fee_plan", entityId: row.id, details: { totalPaise: row.totalPaise }, ip });
  return row;
}

export async function setFeePlanActive(db: DB, scope: Scope, id: string, active: boolean, ip = "") {
  const existing = await getFeePlan(db, scope, id);
  if (!existing) throw new UserError("Fee plan not found.");
  await db.update(feePlans).set({ active, updatedAt: new Date() }).where(eq(feePlans.id, id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: existing.branchId, action: active ? "feeplan.activate" : "feeplan.deactivate", entity: "fee_plan", entityId: id, ip });
}

// ---------------------------------------------------------------------------------------------
// Assigning a fee to an enrolment (snapshot + instalment schedule)
// ---------------------------------------------------------------------------------------------
export function computeFee(basePaise: number, discountPaise: number, gstPercent: number) {
  const net = basePaise - discountPaise;
  const gstPaise = gstOn(net, gstPercent);
  return { gstPaise, totalPaise: net + gstPaise };
}

export type FeeAssignment = { feePlanId: string; discountPaise: number; discountReason: string };

/** Sets the fee snapshot and rebuilds the instalment schedule. Only legal while the enrolment has no payments. Runs inside the caller's transaction. */
export async function applyFeePlanTx(tx: Tx, scope: Scope, enrolmentId: string, fee: FeeAssignment) {
  const [enr] = await tx.select().from(enrolments).where(and(eq(enrolments.id, enrolmentId), branchCond(scope, enrolments.branchId))).for("update");
  if (!enr) throw new UserError("Enrolment not found.");
  const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(payments).where(eq(payments.enrolmentId, enrolmentId));
  if (n > 0) throw new UserError("Payments were already recorded, so the fee can no longer be changed. Refund them first or adjust with the owner.");
  const [plan] = await tx.select().from(feePlans).where(and(eq(feePlans.id, fee.feePlanId), eq(feePlans.branchId, enr.branchId), isNull(feePlans.deletedAt)));
  if (!plan) throw new UserError("Pick a fee plan of this branch.");
  if (!plan.active) throw new UserError("That fee plan is switched off.");
  if (!Number.isInteger(fee.discountPaise) || fee.discountPaise < 0) throw new UserError("Enter the discount as a positive amount.");
  if (fee.discountPaise > plan.totalPaise) throw new UserError("The discount is more than the fee.");
  if (fee.discountPaise > 0 && fee.discountReason.trim().length < 3) throw new UserError("Give a short reason for the discount.");
  const { gstPaise, totalPaise } = computeFee(plan.totalPaise, fee.discountPaise, plan.gstPercent);
  await tx
    .update(enrolments)
    .set({
      feePlanId: plan.id,
      baseFeePaise: plan.totalPaise,
      discountPaise: fee.discountPaise,
      discountReason: fee.discountPaise > 0 ? fee.discountReason.trim() : "",
      gstPercent: plan.gstPercent,
      gstPaise,
      totalFeePaise: totalPaise,
      updatedAt: new Date(),
    })
    .where(eq(enrolments.id, enrolmentId));
  await tx.delete(feeInstalments).where(eq(feeInstalments.enrolmentId, enrolmentId));
  if (totalPaise > 0) {
    const parts = splitAmount(totalPaise, plan.instalments);
    await tx.insert(feeInstalments).values(
      parts.map((amountPaise, i) => ({
        enrolmentId,
        branchId: enr.branchId,
        seq: i + 1,
        dueOn: addDays(enr.joinedOn, plan.firstDueDays + i * plan.gapDays),
        amountPaise,
      })),
    );
  }
  await audit(tx, {
    userId: scope.userId,
    userName: scope.userName,
    branchId: enr.branchId,
    action: "enrolment.fee",
    entity: "enrolment",
    entityId: enrolmentId,
    details: { feePlanId: plan.id, totalPaise, discountPaise: fee.discountPaise },
  });
  return { totalPaise, gstPaise };
}

/** Changes the fee of an existing enrolment (only before any payment). */
export async function setEnrolmentFee(db: DB, scope: Scope, enrolmentId: string, fee: FeeAssignment) {
  return db.transaction((tx) => applyFeePlanTx(tx as unknown as Tx, scope, enrolmentId, fee));
}

// ---------------------------------------------------------------------------------------------
// Ledger: what an enrolment owes and has paid
// ---------------------------------------------------------------------------------------------
export type InstalmentView = { id: string; seq: number; dueOn: string; amountPaise: number; paidPaise: number; status: "paid" | "partial" | "due" | "overdue" };

/** Money received is applied to instalments oldest-first, so the schedule always agrees with the payments. */
export function allocateInstalments(list: { id: string; seq: number; dueOn: string; amountPaise: number }[], netPaidPaise: number, today: string): InstalmentView[] {
  let left = Math.max(0, netPaidPaise);
  return [...list]
    .sort((a, b) => a.seq - b.seq)
    .map((i) => {
      const paidPaise = Math.min(i.amountPaise, left);
      left -= paidPaise;
      const status = paidPaise >= i.amountPaise ? "paid" : i.dueOn < today ? "overdue" : paidPaise > 0 ? "partial" : "due";
      return { ...i, paidPaise, status };
    });
}

const sumPayments = (enrolmentId: SQLId) => sql<number>`coalesce((select sum(amount_paise) from ${payments} where ${payments.enrolmentId} = ${enrolmentId}), 0)::int`;
type SQLId = typeof enrolments.id;
const sumRefunds = (enrolmentId: SQLId) => sql<number>`coalesce((select sum(amount_paise) from ${refunds} where ${refunds.enrolmentId} = ${enrolmentId}), 0)::int`;

export type EnrolmentFeeRow = {
  enrolmentId: string;
  studentId: string;
  studentName: string;
  studentPhone: string;
  guardianPhone: string;
  batchId: string;
  batchName: string;
  programmeName: string;
  branchId: string;
  branchName: string;
  status: "active" | "completed" | "dropped";
  totalFeePaise: number;
  paidPaise: number;
  refundedPaise: number;
  netPaidPaise: number;
  balancePaise: number;
  feePlanId: string | null;
};

async function feeRows(db: DB, scope: Scope, where: (ReturnType<typeof and> | undefined)[]): Promise<EnrolmentFeeRow[]> {
  const rows = await db
    .select({
      e: enrolments,
      studentName: students.name,
      studentPhone: students.phone,
      guardianPhone: students.guardianPhone,
      batchName: batches.name,
      programmeName: programmes.name,
      branchName: branches.name,
      paid: sumPayments(enrolments.id),
      refunded: sumRefunds(enrolments.id),
    })
    .from(enrolments)
    .innerJoin(students, eq(students.id, enrolments.studentId))
    .innerJoin(batches, eq(batches.id, enrolments.batchId))
    .innerJoin(programmes, eq(programmes.id, batches.programmeId))
    .innerJoin(branches, eq(branches.id, enrolments.branchId))
    .where(and(branchCond(scope, enrolments.branchId), ...where))
    .orderBy(asc(students.name));
  return rows.map((r) => {
    const net = r.paid - r.refunded;
    return {
      enrolmentId: r.e.id,
      studentId: r.e.studentId,
      studentName: r.studentName,
      studentPhone: r.studentPhone,
      guardianPhone: r.guardianPhone,
      batchId: r.e.batchId,
      batchName: r.batchName,
      programmeName: r.programmeName,
      branchId: r.e.branchId,
      branchName: r.branchName,
      status: r.e.status,
      totalFeePaise: r.e.totalFeePaise,
      paidPaise: r.paid,
      refundedPaise: r.refunded,
      netPaidPaise: net,
      balancePaise: r.e.totalFeePaise - net,
      feePlanId: r.e.feePlanId,
    };
  });
}

export type Ledger = EnrolmentFeeRow & {
  baseFeePaise: number;
  discountPaise: number;
  discountReason: string;
  gstPercent: number;
  gstPaise: number;
  instalments: InstalmentView[];
  payments: PaymentRow[];
  refunds: { id: string; paymentId: string; amountPaise: number; mode: PaymentMode; reason: string; refundedOn: string; refundedByName: string }[];
};

export async function getLedger(db: DB, scope: Scope, enrolmentId: string, today = todayIST()): Promise<Ledger | null> {
  if (!/^[0-9a-f-]{36}$/i.test(enrolmentId)) return null;
  const [row] = await feeRows(db, scope, [eq(enrolments.id, enrolmentId)]);
  if (!row) return null;
  const [enr] = await db.select().from(enrolments).where(eq(enrolments.id, enrolmentId));
  const inst = await db.select().from(feeInstalments).where(eq(feeInstalments.enrolmentId, enrolmentId));
  const pays = await listPayments(db, scope, { enrolmentId, limit: 500 });
  const refs = await db.select().from(refunds).where(eq(refunds.enrolmentId, enrolmentId)).orderBy(desc(refunds.createdAt));
  return {
    ...row,
    baseFeePaise: enr.baseFeePaise,
    discountPaise: enr.discountPaise,
    discountReason: enr.discountReason,
    gstPercent: enr.gstPercent,
    gstPaise: enr.gstPaise,
    instalments: allocateInstalments(inst, row.netPaidPaise, today),
    payments: pays,
    refunds: refs.map((r) => ({ id: r.id, paymentId: r.paymentId, amountPaise: r.amountPaise, mode: r.mode, reason: r.reason, refundedOn: r.refundedOn, refundedByName: r.refundedByName })),
  };
}

export async function listStudentFees(db: DB, scope: Scope, studentId: string): Promise<EnrolmentFeeRow[]> {
  return feeRows(db, scope, [eq(enrolments.studentId, studentId)]);
}

// ---------------------------------------------------------------------------------------------
// Dues
// ---------------------------------------------------------------------------------------------
export type DueRow = EnrolmentFeeRow & { overduePaise: number; nextDueOn: string | null; daysOverdue: number };

export async function listDues(db: DB, scope: Scope, opts: { branchId?: string; q?: string; today?: string; onlyOverdue?: boolean } = {}): Promise<DueRow[]> {
  const today = opts.today ?? todayIST();
  const q = opts.q ? noNul(opts.q).trim() : undefined;
  const digits = (q ?? "").replace(/\D/g, "");
  const like = (v: string) => `%${v.replace(/[%_\\]/g, "\\$&")}%`;
  const rows = await feeRows(db, scope, [
    eq(enrolments.status, "active"),
    sql`${enrolments.totalFeePaise} > 0`,
    opts.branchId ? eq(enrolments.branchId, opts.branchId) : undefined,
    q ? (digits.length >= 3 ? or(ilike(students.name, like(q)), ilike(students.phone, like(digits)), ilike(students.guardianPhone, like(digits))) : ilike(students.name, like(q))) : undefined,
  ]);
  const open = rows.filter((r) => r.balancePaise > 0);
  if (!open.length) return [];
  const inst = await db.select().from(feeInstalments).where(inArray(feeInstalments.enrolmentId, open.map((r) => r.enrolmentId)));
  const out: DueRow[] = open.map((r) => {
    const view = allocateInstalments(inst.filter((i) => i.enrolmentId === r.enrolmentId), r.netPaidPaise, today);
    const overdue = view.filter((v) => v.status === "overdue");
    const overduePaise = overdue.reduce((a, v) => a + (v.amountPaise - v.paidPaise), 0);
    const firstOpen = view.find((v) => v.status !== "paid");
    const oldest = overdue[0]?.dueOn;
    return {
      ...r,
      overduePaise,
      nextDueOn: firstOpen?.dueOn ?? null,
      daysOverdue: oldest ? Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${oldest}T00:00:00Z`)) / 86_400_000) : 0,
    };
  });
  const filtered = opts.onlyOverdue ? out.filter((r) => r.overduePaise > 0) : out;
  return filtered.sort((a, b) => b.overduePaise - a.overduePaise || b.daysOverdue - a.daysOverdue || a.studentName.localeCompare(b.studentName));
}

/** Student-level dues summary for fee screens: all enrolments of students matching `q` (name or phone), with balances. */
export async function searchFeeEnrolments(db: DB, scope: Scope, q: string, opts: { branchId?: string; limit?: number } = {}): Promise<EnrolmentFeeRow[]> {
  const term = noNul(q).trim();
  if (!term) return [];
  const digits = term.replace(/\D/g, "");
  const like = (v: string) => `%${v.replace(/[%_\\]/g, "\\$&")}%`;
  const rows = await feeRows(db, scope, [
    eq(enrolments.status, "active"),
    opts.branchId ? eq(enrolments.branchId, opts.branchId) : undefined,
    digits.length >= 3 ? or(ilike(students.name, like(term)), ilike(students.phone, like(digits)), ilike(students.guardianPhone, like(digits))) : ilike(students.name, like(term)),
  ]);
  return rows.slice(0, opts.limit ?? 20);
}

// ---------------------------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------------------------
export type PaymentRow = {
  id: string;
  branchId: string;
  branchName: string;
  receiptPrefix: string;
  receiptNo: number;
  receiptLabel: string;
  enrolmentId: string;
  studentId: string;
  studentName: string;
  batchName: string;
  amountPaise: number;
  refundedPaise: number;
  mode: PaymentMode;
  reference: string;
  receivedOn: string;
  note: string;
  receivedByName: string;
  createdAt: Date;
};

export async function listPayments(
  db: DB,
  scope: Scope,
  opts: { branchId?: string; enrolmentId?: string; studentId?: string; from?: string; to?: string; mode?: PaymentMode; limit?: number } = {},
): Promise<PaymentRow[]> {
  const rows = await db
    .select({
      p: payments,
      branchName: branches.name,
      prefix: branches.receiptPrefix,
      studentName: students.name,
      batchName: batches.name,
      refunded: sql<number>`coalesce((select sum(amount_paise) from ${refunds} where ${refunds.paymentId} = ${payments.id}), 0)::int`,
    })
    .from(payments)
    .innerJoin(branches, eq(branches.id, payments.branchId))
    .innerJoin(students, eq(students.id, payments.studentId))
    .innerJoin(enrolments, eq(enrolments.id, payments.enrolmentId))
    .innerJoin(batches, eq(batches.id, enrolments.batchId))
    .where(
      and(
        branchCond(scope, payments.branchId),
        opts.branchId ? eq(payments.branchId, opts.branchId) : undefined,
        opts.enrolmentId ? eq(payments.enrolmentId, opts.enrolmentId) : undefined,
        opts.studentId ? eq(payments.studentId, opts.studentId) : undefined,
        opts.from ? gte(payments.receivedOn, opts.from) : undefined,
        opts.to ? lte(payments.receivedOn, opts.to) : undefined,
        opts.mode ? eq(payments.mode, opts.mode) : undefined,
      ),
    )
    .orderBy(desc(payments.receivedOn), desc(payments.createdAt))
    .limit(Math.min(opts.limit ?? 100, 1000));
  return rows.map((r) => ({
    id: r.p.id,
    branchId: r.p.branchId,
    branchName: r.branchName,
    receiptPrefix: r.prefix,
    receiptNo: r.p.receiptNo,
    receiptLabel: receiptLabel(r.prefix, r.p.receiptNo),
    enrolmentId: r.p.enrolmentId,
    studentId: r.p.studentId,
    studentName: r.studentName,
    batchName: r.batchName,
    amountPaise: r.p.amountPaise,
    refundedPaise: r.refunded,
    mode: r.p.mode,
    reference: r.p.reference,
    receivedOn: r.p.receivedOn,
    note: r.p.note,
    receivedByName: r.p.receivedByName,
    createdAt: r.p.createdAt,
  }));
}

/** `id` is only for seeding deterministic demo data. */
export type PaymentInput = { id?: string; enrolmentId: string; amountPaise: number; mode: PaymentMode; reference?: string; receivedOn?: string; note?: string };

/** Takes the branch's counter row lock without changing the number (held until the transaction ends). */
async function lockBranchLedger(tx: Tx, branchId: string) {
  await tx.insert(branchCounters).values({ branchId, kind: "receipt", value: 0 }).onConflictDoUpdate({ target: [branchCounters.branchId, branchCounters.kind], set: { value: sql`${branchCounters.value}` } });
}

async function assertDayOpen(tx: Tx, branchId: string, day: string) {
  const [c] = await tx.select({ id: cashCloses.id }).from(cashCloses).where(and(eq(cashCloses.branchId, branchId), eq(cashCloses.closeDate, day)));
  if (c) throw new UserError(`The cash for ${day} is already closed for this branch. Record this on today's date instead.`);
}

/**
 * Records a payment atomically. Inside one transaction it: locks the enrolment row, checks the amount against
 * the balance (so two simultaneous payments can never overpay), takes the next receipt number for the branch
 * (a row-locked counter, so numbers are unique and gap-free per branch) and inserts the payment.
 */
export async function recordPayment(db: DB, scope: Scope, input: PaymentInput, ip = "") {
  if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) throw new UserError("Enter an amount greater than zero.");
  if (!PAYMENT_MODES.includes(input.mode)) throw new UserError("Pick how the money was received.");
  const today = todayIST();
  const receivedOn = input.receivedOn || today;
  if (!isRealDate(receivedOn)) throw new UserError("Pick a valid date.");
  if (receivedOn > today) throw new UserError("The payment date cannot be in the future.");
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as Tx;
    const [enr] = await tx.select().from(enrolments).where(and(eq(enrolments.id, input.enrolmentId), branchCond(scope, enrolments.branchId))).for("update");
    if (!enr) throw new UserError("Enrolment not found.");
    if (enr.status !== "active") throw new UserError("This enrolment is not active.");
    if (enr.totalFeePaise <= 0) throw new UserError("No fee is set for this enrolment yet. Assign a fee plan first.");
    // Taking the branch counter first doubles as the branch-wide ledger lock: a cash close cannot slip in between the checks and the insert.
    const [counter] = await tx
      .insert(branchCounters)
      .values({ branchId: enr.branchId, kind: "receipt", value: 1 })
      .onConflictDoUpdate({ target: [branchCounters.branchId, branchCounters.kind], set: { value: sql`${branchCounters.value} + 1` } })
      .returning({ value: branchCounters.value });
    await assertDayOpen(tx, enr.branchId, receivedOn);
    const [{ paid }] = await tx.select({ paid: sql<number>`coalesce(sum(${payments.amountPaise}), 0)::int` }).from(payments).where(eq(payments.enrolmentId, enr.id));
    const [{ refunded }] = await tx.select({ refunded: sql<number>`coalesce(sum(${refunds.amountPaise}), 0)::int` }).from(refunds).where(eq(refunds.enrolmentId, enr.id));
    const balance = enr.totalFeePaise - (paid - refunded);
    if (input.amountPaise > balance) {
      throw new UserError(balance <= 0 ? "This enrolment is already fully paid." : `That is more than the balance due (${formatINR(balance)}). Enter ${formatINR(balance)} or less.`);
    }
    const [row] = await tx
      .insert(payments)
      .values({
        ...(input.id ? { id: input.id } : {}),
        branchId: enr.branchId,
        enrolmentId: enr.id,
        studentId: enr.studentId,
        amountPaise: input.amountPaise,
        mode: input.mode,
        reference: (input.reference ?? "").trim().slice(0, 60),
        receivedOn,
        receiptNo: counter.value,
        note: (input.note ?? "").trim().slice(0, 200),
        receivedBy: scope.userId,
        receivedByName: scope.userName,
      })
      .returning();
    await audit(tx, { userId: scope.userId, userName: scope.userName, branchId: enr.branchId, action: "payment.record", entity: "payment", entityId: row.id, details: { amountPaise: row.amountPaise, mode: row.mode, receiptNo: row.receiptNo, enrolmentId: enr.id }, ip });
    return row;
  });
}

// ---------------------------------------------------------------------------------------------
// Receipt view
// ---------------------------------------------------------------------------------------------
export type Receipt = PaymentRow & {
  studentPhone: string;
  guardianName: string;
  className: string;
  programmeName: string;
  branch: { name: string; address: string; phone: string; upiVpa: string; upiName: string };
  totalFeePaise: number;
  baseFeePaise: number;
  discountPaise: number;
  gstPercent: number;
  gstPaise: number;
  /** Paid up to and including this receipt, and what was still due right after it. */
  paidToDatePaise: number;
  balanceAfterPaise: number;
  refunds: { amountPaise: number; refundedOn: string; reason: string }[];
};

export async function getReceipt(db: DB, scope: Scope, paymentId: string): Promise<Receipt | null> {
  if (!/^[0-9a-f-]{36}$/i.test(paymentId)) return null;
  const [pay] = (await db.select({ id: payments.id }).from(payments).where(and(eq(payments.id, paymentId), branchCond(scope, payments.branchId))));
  if (!pay) return null;
  const [row] = await listPaymentsById(db, scope, paymentId);
  if (!row) return null;
  const [enr] = await db.select().from(enrolments).where(eq(enrolments.id, row.enrolmentId));
  const [stu] = await db.select().from(students).where(eq(students.id, row.studentId));
  const [bat] = await db.select({ programmeName: programmes.name }).from(batches).innerJoin(programmes, eq(programmes.id, batches.programmeId)).where(eq(batches.id, enr.batchId));
  const [br] = await db.select().from(branches).where(eq(branches.id, row.branchId));
  const [{ upTo }] = await db
    .select({ upTo: sql<number>`coalesce(sum(${payments.amountPaise}), 0)::int` })
    .from(payments)
    .where(and(eq(payments.enrolmentId, row.enrolmentId), lte(payments.receiptNo, row.receiptNo), eq(payments.branchId, row.branchId)));
  const refs = await db.select().from(refunds).where(eq(refunds.paymentId, paymentId)).orderBy(asc(refunds.createdAt));
  return {
    ...row,
    studentPhone: stu.phone,
    guardianName: stu.guardianName,
    className: stu.className,
    programmeName: bat.programmeName,
    branch: { name: br.name, address: br.address, phone: br.phone, upiVpa: br.upiVpa, upiName: br.upiName },
    totalFeePaise: enr.totalFeePaise,
    baseFeePaise: enr.baseFeePaise,
    discountPaise: enr.discountPaise,
    gstPercent: enr.gstPercent,
    gstPaise: enr.gstPaise,
    paidToDatePaise: upTo,
    balanceAfterPaise: enr.totalFeePaise - upTo,
    refunds: refs.map((r) => ({ amountPaise: r.amountPaise, refundedOn: r.refundedOn, reason: r.reason })),
  };
}

async function listPaymentsById(db: DB, scope: Scope, paymentId: string) {
  const all = await db.select({ e: payments.enrolmentId }).from(payments).where(and(eq(payments.id, paymentId), branchCond(scope, payments.branchId)));
  if (!all.length) return [];
  return (await listPayments(db, scope, { enrolmentId: all[0].e, limit: 1000 })).filter((p) => p.id === paymentId);
}

// ---------------------------------------------------------------------------------------------
// Refunds
// ---------------------------------------------------------------------------------------------
export type RefundInput = { paymentId: string; amountPaise: number; reason: string; mode?: PaymentMode; refundedOn?: string; dropEnrolment?: boolean };

/** Returns money against one payment (never more than was paid and not yet refunded). Optionally drops the enrolment so the unpaid rest stops showing as dues. */
export async function refundPayment(db: DB, scope: Scope, input: RefundInput, ip = "") {
  if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) throw new UserError("Enter the refund amount.");
  const reason = input.reason.trim();
  if (reason.length < 3) throw new UserError("Give a reason for the refund.");
  const today = todayIST();
  const refundedOn = input.refundedOn || today;
  if (refundedOn > today) throw new UserError("The refund date cannot be in the future.");
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as Tx;
    const [pay] = await tx.select().from(payments).where(and(eq(payments.id, input.paymentId), branchCond(scope, payments.branchId))).for("update");
    if (!pay) throw new UserError("Payment not found.");
    await lockBranchLedger(tx, pay.branchId);
    await assertDayOpen(tx, pay.branchId, refundedOn);
    const [{ done }] = await tx.select({ done: sql<number>`coalesce(sum(${refunds.amountPaise}), 0)::int` }).from(refunds).where(eq(refunds.paymentId, pay.id));
    const left = pay.amountPaise - done;
    if (input.amountPaise > left) throw new UserError(left <= 0 ? "This payment was already refunded in full." : `At most ${formatINR(left)} can still be refunded on this payment.`);
    const mode = input.mode ?? pay.mode;
    const [row] = await tx
      .insert(refunds)
      .values({ branchId: pay.branchId, paymentId: pay.id, enrolmentId: pay.enrolmentId, amountPaise: input.amountPaise, mode, reason: reason.slice(0, 200), refundedOn, refundedBy: scope.userId, refundedByName: scope.userName })
      .returning();
    if (input.dropEnrolment) await tx.update(enrolments).set({ status: "dropped", updatedAt: new Date() }).where(eq(enrolments.id, pay.enrolmentId));
    await audit(tx, { userId: scope.userId, userName: scope.userName, branchId: pay.branchId, action: "payment.refund", entity: "payment", entityId: pay.id, details: { amountPaise: row.amountPaise, mode, refundId: row.id, droppedEnrolment: !!input.dropEnrolment }, ip });
    return row;
  });
}

// ---------------------------------------------------------------------------------------------
// Daily cash close and summaries
// ---------------------------------------------------------------------------------------------
export type CashDay = {
  branchId: string;
  date: string;
  byMode: Record<PaymentMode, number>;
  refundsByMode: Record<PaymentMode, number>;
  paymentCount: number;
  expectedCashPaise: number;
  totalCollectedPaise: number;
  close: (typeof cashCloses.$inferSelect) | null;
};

const zeroModes = (): Record<PaymentMode, number> => ({ cash: 0, upi: 0, bank: 0, cheque: 0 });

export async function getCashDay(db: DB, scope: Scope, branchId: string, date: string): Promise<CashDay> {
  assertBranch(scope, branchId);
  const pay = await db
    .select({ mode: payments.mode, total: sql<number>`sum(${payments.amountPaise})::int`, n: sql<number>`count(*)::int` })
    .from(payments)
    .where(and(eq(payments.branchId, branchId), eq(payments.receivedOn, date)))
    .groupBy(payments.mode);
  const ref = await db
    .select({ mode: refunds.mode, total: sql<number>`sum(${refunds.amountPaise})::int` })
    .from(refunds)
    .where(and(eq(refunds.branchId, branchId), eq(refunds.refundedOn, date)))
    .groupBy(refunds.mode);
  const byMode = zeroModes();
  const refundsByMode = zeroModes();
  let paymentCount = 0;
  for (const r of pay) {
    byMode[r.mode] = r.total;
    paymentCount += r.n;
  }
  for (const r of ref) refundsByMode[r.mode] = r.total;
  const [close] = await db.select().from(cashCloses).where(and(eq(cashCloses.branchId, branchId), eq(cashCloses.closeDate, date)));
  return {
    branchId,
    date,
    byMode,
    refundsByMode,
    paymentCount,
    expectedCashPaise: byMode.cash - refundsByMode.cash,
    totalCollectedPaise: PAYMENT_MODES.reduce((a, m) => a + byMode[m] - refundsByMode[m], 0),
    close: close ?? null,
  };
}

export async function closeCashDay(db: DB, scope: Scope, input: { branchId: string; date: string; countedPaise: number; note?: string }, ip = "") {
  assertBranch(scope, input.branchId);
  if (!isRealDate(input.date)) throw new UserError("Pick a valid date.");
  if (input.date > todayIST()) throw new UserError("You cannot close a day that has not happened yet.");
  if (!Number.isInteger(input.countedPaise) || input.countedPaise < 0 || input.countedPaise > MAX_CASH_PAISE) throw new UserError("Enter the cash you counted.");
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as Tx;
    await lockBranchLedger(tx, input.branchId); // serialise with payments and refunds of this branch
    const day = await getCashDay(tx, scope, input.branchId, input.date);
    if (day.close) throw new UserError("This day is already closed.");
    const [row] = await tx
      .insert(cashCloses)
      .values({ branchId: input.branchId, closeDate: input.date, expectedPaise: day.expectedCashPaise, countedPaise: input.countedPaise, note: (input.note ?? "").trim().slice(0, 300), closedBy: scope.userId, closedByName: scope.userName })
      .returning();
    await audit(tx, { userId: scope.userId, userName: scope.userName, branchId: input.branchId, action: "cash.close", entity: "cash_close", entityId: row.id, details: { expectedPaise: row.expectedPaise, countedPaise: row.countedPaise, differencePaise: row.countedPaise - row.expectedPaise }, ip });
    return row;
  });
}

export async function listCashCloses(db: DB, scope: Scope, opts: { branchId?: string; limit?: number } = {}) {
  return db
    .select({ c: cashCloses, branchName: branches.name })
    .from(cashCloses)
    .innerJoin(branches, eq(branches.id, cashCloses.branchId))
    .where(and(branchCond(scope, cashCloses.branchId), opts.branchId ? eq(cashCloses.branchId, opts.branchId) : undefined))
    .orderBy(desc(cashCloses.closeDate))
    .limit(opts.limit ?? 30)
    .then((rows) => rows.map((r) => ({ ...r.c, branchName: r.branchName })));
}

/** Collections (payments minus refunds) between two dates, plus the outstanding dues total, for the caller's scope. */
export async function feeSummary(db: DB, scope: Scope, opts: { branchId?: string; from: string; to: string }) {
  const [p] = await db
    .select({ total: sql<number>`coalesce(sum(${payments.amountPaise}), 0)::int`, n: sql<number>`count(*)::int` })
    .from(payments)
    .where(and(branchCond(scope, payments.branchId), opts.branchId ? eq(payments.branchId, opts.branchId) : undefined, gte(payments.receivedOn, opts.from), lte(payments.receivedOn, opts.to)));
  const [r] = await db
    .select({ total: sql<number>`coalesce(sum(${refunds.amountPaise}), 0)::int` })
    .from(refunds)
    .where(and(branchCond(scope, refunds.branchId), opts.branchId ? eq(refunds.branchId, opts.branchId) : undefined, gte(refunds.refundedOn, opts.from), lte(refunds.refundedOn, opts.to)));
  return { collectedPaise: p.total - r.total, receivedPaise: p.total, refundedPaise: r.total, paymentCount: p.n };
}

/** Total outstanding fees across active enrolments in scope: sum of (fee - net paid) where positive. */
export async function totalDues(db: DB, scope: Scope, opts: { branchId?: string } = {}) {
  const rows = await listDues(db, scope, { branchId: opts.branchId });
  return { balancePaise: rows.reduce((a, r) => a + r.balancePaise, 0), overduePaise: rows.reduce((a, r) => a + r.overduePaise, 0), count: rows.length };
}

/**
 * Reopens a closed cash day (owner only). The close row is deleted so the day can take payments again and be closed
 * afresh; the audit entry keeps what the old close said and a coded reason (never free text, so no personal data).
 */
export async function reopenCashDay(db: DB, scope: Scope, input: { branchId: string; date: string; reason: ReopenReason }, ip = "") {
  if (scope.role !== "super_admin") throw new AuthzError("Only the owner can reopen a closed day.");
  if (!(input.reason in REOPEN_REASONS)) throw new UserError("Pick a reason.");
  if (!isRealDate(input.date)) throw new UserError("Pick a valid date.");
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as Tx;
    await lockBranchLedger(tx, input.branchId);
    const [row] = await tx.delete(cashCloses).where(and(eq(cashCloses.branchId, input.branchId), eq(cashCloses.closeDate, input.date))).returning();
    if (!row) throw new UserError("That day is not closed.");
    await audit(tx, { userId: scope.userId, userName: scope.userName, branchId: input.branchId, action: "cash.reopen", entity: "cash_close", entityId: row.id, details: { date: input.date, reason: input.reason, expectedPaise: row.expectedPaise, countedPaise: row.countedPaise }, ip });
    return row;
  });
}
