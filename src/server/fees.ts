import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, branchCounters, branches, cashCloses, storeBills, storeEntries, collectionsDaily, enrolments, feeInstalments, feePlans, payments, programmes, refunds, students } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, BillError, UserError } from "@/lib/errors";
import { REOPEN_REASONS, type ReopenReason } from "@/lib/cash-reasons";
import { addDays, formatINR, gstOn, receiptLabel, splitAmount, todayIST, isRealDate } from "@/lib/money";
import { afterCursor, decodeCursor, finishPage, pageSize, searchText, studentSearchCond, type CursorValue, type Page } from "./paging";
import { validGstin } from "@/lib/gst";
import { assertLiveBranch } from "./live-branch";
import { assertBranch, branchCond, type Scope } from "./scope";
import { bumpCollections } from "./summaries";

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

async function checkFeeGst(db: DB, branchId: string, percent: number) {
  if (!percent) return;
  const [b] = await db.select({ gstin: branches.gstin }).from(branches).where(eq(branches.id, branchId));
  if (!b || !validGstin(b.gstin)) throw new UserError("GST requires a saved GSTIN in Centre settings.");
}

export async function saveFeePlan(db: DB, scope: Scope, input: FeePlanInput & { id?: string }, ip = "") {
  await assertLiveBranch(db, scope, input.branchId);
  const name = checkPlan(input);
  await checkFeeGst(db, input.branchId, input.gstPercent);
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
  await checkOpenBill(tx, enr.branchId, enrolmentId);
  const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(payments).where(eq(payments.enrolmentId, enrolmentId));
  if (n > 0) throw new UserError("Payments were already recorded, so the fee can no longer be changed. Refund them first or adjust with the owner.");
  const [plan] = await tx.select().from(feePlans).where(and(eq(feePlans.id, fee.feePlanId), eq(feePlans.branchId, enr.branchId), isNull(feePlans.deletedAt)));
  if (!plan) throw new UserError("Pick a fee plan of this branch.");
  if (!plan.active) throw new UserError("That fee plan is switched off.");
  if (!Number.isInteger(fee.discountPaise) || fee.discountPaise < 0) throw new UserError("Enter the discount as a positive amount.");
  if (fee.discountPaise > plan.totalPaise) throw new UserError("The discount is more than the fee.");
  if (fee.discountPaise > 0 && fee.discountReason.trim().length < 3) throw new UserError("Give a short reason for the discount.");
  await checkFeeGst(tx, enr.branchId, plan.gstPercent);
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

export type FeeSnapshot = Pick<typeof enrolments.$inferSelect, "feePlanId" | "baseFeePaise" | "discountPaise" | "discountReason" | "gstPercent" | "gstPaise" | "totalFeePaise">;

// Only called with a server-saved snapshot in the confirmation transaction. A plan may have changed since assignment.
export async function restoreFeeTx(tx: DB, scope: Scope, id: string, snapshot: FeeSnapshot, schedule: (typeof feeInstalments.$inferSelect)[]) {
  const [e] = await tx.select().from(enrolments).where(and(eq(enrolments.id,id),branchCond(scope,enrolments.branchId))).for("update");
  if (!e || e.status !== "active") throw new UserError("Check this enrolment first.");
  await checkOpenBill(tx,e.branchId,id);
  const [paid] = await tx.select({id:payments.id}).from(payments).where(eq(payments.enrolmentId,id)).limit(1);
  if (paid) throw new UserError("This fee has payments and cannot be undone.");
  await checkFeeGst(tx,e.branchId,snapshot.gstPercent);
  await tx.update(enrolments).set({...snapshot,updatedAt:new Date()}).where(eq(enrolments.id,id));
  await tx.delete(feeInstalments).where(eq(feeInstalments.enrolmentId,id));
  if (schedule.length) await tx.insert(feeInstalments).values(schedule);
  await audit(tx,{userId:scope.userId,userName:scope.userName,branchId:e.branchId,action:"enrolment.fee",entity:"enrolment",entityId:id,
    details:{feePlanId:snapshot.feePlanId,totalPaise:snapshot.totalFeePaise,undo:true}});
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
/** Sum every past-due remainder in paise. One partially paid instalment is only part of the arrears. */
export function overduePaiseFor(items: InstalmentView[]) {
  return items.reduce((n,i)=>n+(i.status==="overdue" ? i.amountPaise-i.paidPaise : 0),0);
}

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

export function enrolmentFees(db: DB, scope: Scope, ids: string[]) {
  return feeRows(db, scope, [inArray(enrolments.id, ids)]);
}

/** Fee rows in (student name, enrolment id) order. `limit`/`cursor` make it one keyset page; without them every match is read (small, bounded callers only). */
async function feeRows(db: DB, scope: Scope, where: (SQL | undefined)[], opts: { limit?: number; cursor?: CursorValue[] | null; recent?: boolean } = {}) {
  const base = db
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
    .where(and(branchCond(scope, enrolments.branchId), ...where, afterCursor([sql`${students.name}`, sql`${enrolments.id}`], opts.cursor ?? null)))
    .orderBy(...(opts.recent ? [desc(enrolments.createdAt)] : [asc(students.name), asc(enrolments.id)]));
  const rows = await (opts.limit ? base.limit(opts.limit) : base);
  return rows.map((r) => {
    const net = r.paid - r.refunded;
    return {
      enrolmentId: r.e.id,
      joinedOn: r.e.joinedOn,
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

export function profileFees(db: DB, scope: Scope, studentId: string) {
  return feeRows(db, scope, [eq(enrolments.studentId, studentId)], { recent: true });
}

export async function listStudentFees(db: DB, scope: Scope, studentId: string): Promise<EnrolmentFeeRow[]> {
  return feeRows(db, scope, [eq(enrolments.studentId, studentId)]);
}

// ---------------------------------------------------------------------------------------------
// Dues
export type DueRow = EnrolmentFeeRow & { overduePaise: number; nextDueOn: string | null; daysOverdue: number };

type DuesOpts = { branchId?: string; q?: string; today?: string; onlyOverdue?: boolean };

// The same money rules as allocateInstalments, written in SQL so a list or a total never has to load every enrolment: payments fill instalments
// oldest-first, so what is overdue is (instalments already due) minus (net money received), never below zero.
const paidSql = sql`coalesce((select sum(p.amount_paise) from ${payments} p where p.enrolment_id = ${enrolments.id}), 0)`;
const refundedSql = sql`coalesce((select sum(r.amount_paise) from ${refunds} r where r.enrolment_id = ${enrolments.id}), 0)`;
const balanceSql = sql`(${enrolments.totalFeePaise} - (${paidSql} - ${refundedSql}))`;
const overdueSql = (today: string) =>
  sql`greatest(0, coalesce((select sum(fi.amount_paise) from ${feeInstalments} fi where fi.enrolment_id = ${enrolments.id} and fi.due_on < ${today}), 0) - greatest(${paidSql} - ${refundedSql}, 0))`;

function duesConds(opts: DuesOpts, today: string) {
  return [
    eq(enrolments.status, "active"),
    sql`${enrolments.totalFeePaise} > 0`,
    sql`${balanceSql} > 0`,
    opts.branchId ? eq(enrolments.branchId, opts.branchId) : undefined,
    studentSearchCond(opts.q),
    opts.onlyOverdue ? sql`${overdueSql(today)} > 0` : undefined,
  ];
}

async function toDueRows(db: DB, rows: EnrolmentFeeRow[], today: string): Promise<DueRow[]> {
  const open = rows.filter((r) => r.balancePaise > 0);
  if (!open.length) return [];
  const inst = await db.select().from(feeInstalments).where(inArray(feeInstalments.enrolmentId, open.map((r) => r.enrolmentId)));
  return open.map((r) => {
    const view = allocateInstalments(inst.filter((i) => i.enrolmentId === r.enrolmentId), r.netPaidPaise, today);
    const overdue = view.filter((v) => v.status === "overdue");
    const overduePaise = overduePaiseFor(view);
    const firstOpen = view.find((v) => v.status !== "paid");
    const oldest = overdue[0]?.dueOn;
    return {
      ...r,
      overduePaise,
      nextDueOn: firstOpen?.dueOn ?? null,
      daysOverdue: oldest ? Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${oldest}T00:00:00Z`)) / 86_400_000) : 0,
    };
  });
}

/**
 * EVERY open due in scope, most overdue first, loaded in one go. This is the plain-JavaScript REFERENCE the tests compare the SQL against; no screen,
 * export or AI feature calls it any more (they page with pageDues / duesPage, which keep memory flat). Do not use it on a real centre's data.
 */
export async function listDues(db: DB, scope: Scope, opts: DuesOpts = {}): Promise<DueRow[]> {
  const today = opts.today ?? todayIST();
  const rows = await feeRows(db, scope, duesConds({ ...opts, onlyOverdue: false }, today));
  const out = await toDueRows(db, rows, today);
  const filtered = opts.onlyOverdue ? out.filter((r) => r.overduePaise > 0) : out;
  return filtered.sort((a, b) => b.overduePaise - a.overduePaise || b.daysOverdue - a.daysOverdue || a.studentName.localeCompare(b.studentName));
}

/**
 * Money received, refunded and already-due-instalment totals per enrolment as three grouped sub-selects joined once (a hash join over the
 * branch's rows), instead of three correlated lookups per enrolment: the list and the totals then cost the same however many students match.
 */
function duesParts(db: DB, scope: Scope, today: string) {
  const pa = db.select({ enrolmentId: payments.enrolmentId, paid: sql<string>`sum(${payments.amountPaise})`.as("paid") }).from(payments).where(branchCond(scope, payments.branchId)).groupBy(payments.enrolmentId).as("pa");
  const rf = db.select({ enrolmentId: refunds.enrolmentId, refunded: sql<string>`sum(${refunds.amountPaise})`.as("refunded") }).from(refunds).where(branchCond(scope, refunds.branchId)).groupBy(refunds.enrolmentId).as("rf");
  const da = db
    .select({ enrolmentId: feeInstalments.enrolmentId, dueAmt: sql<string>`sum(${feeInstalments.amountPaise})`.as("due_amt") })
    .from(feeInstalments)
    .where(and(branchCond(scope, feeInstalments.branchId), sql`${feeInstalments.dueOn} < ${today}`))
    .groupBy(feeInstalments.enrolmentId)
    .as("da");
  const paid = sql`coalesce(${pa.paid}, 0)`;
  const refunded = sql`coalesce(${rf.refunded}, 0)`;
  const balance = sql`(${enrolments.totalFeePaise} - (${paid} - ${refunded}))`;
  const overdue = sql`greatest(0, coalesce(${da.dueAmt}, 0) - greatest(${paid} - ${refunded}, 0))`;
  return { pa, rf, da, paid, refunded, balance, overdue };
}

function joinedDuesConds(parts: ReturnType<typeof duesParts>, opts: DuesOpts) {
  return [
    eq(enrolments.status, "active"),
    sql`${enrolments.totalFeePaise} > 0`,
    sql`${parts.balance} > 0`,
    opts.branchId ? eq(enrolments.branchId, opts.branchId) : undefined,
    studentSearchCond(opts.q),
    opts.onlyOverdue ? sql`${parts.overdue} > 0` : undefined,
  ];
}

export type DuesPageOpts = DuesOpts & { cursor?: string; size?: number; /** "name" (default): student name; "overdue": most overdue first (then name). */ sort?: "name" | "overdue" };

/** One page of open dues, by student name (or most overdue first) then enrolment id. The overdue filter runs in SQL, so every page is one page of work. At most MAX_PAGE rows. */
export async function pageDues(db: DB, scope: Scope, opts: DuesPageOpts = {}): Promise<Page<DueRow>> {
  return duesPage(db, scope, opts, pageSize(opts.size));
}

/** The same keyset page with the caller's own size: only for streamed exports and bounded reminder drafts, which read it in chunks of a fixed, reviewed size. */
export async function duesPage(db: DB, scope: Scope, opts: DuesPageOpts, size: number): Promise<Page<DueRow>> {
  const today = opts.today ?? todayIST();
  const byOverdue = opts.sort === "overdue";
  const parts = duesParts(db, scope, today);
  // Keyset on a computed value: sorting by -overdue ascending is "most overdue first" with every column ascending, so one row comparison works.
  const negOverdue = sql`-(${parts.overdue})`;
  const cursor = decodeCursor(opts.cursor, byOverdue ? 3 : 2);
  const keyCols = byOverdue ? [negOverdue, sql`${students.name}`, sql`${enrolments.id}`] : [sql`${students.name}`, sql`${enrolments.id}`];
  const rows = await db
    .select({
      e: enrolments,
      studentName: students.name,
      studentPhone: students.phone,
      guardianPhone: students.guardianPhone,
      batchName: batches.name,
      programmeName: programmes.name,
      branchName: branches.name,
      paid: sql<string>`${parts.paid}::text`,
      refunded: sql<string>`${parts.refunded}::text`,
      sqlOverdue: sql<string>`${parts.overdue}::text`,
    })
    .from(enrolments)
    .innerJoin(students, eq(students.id, enrolments.studentId))
    .innerJoin(batches, eq(batches.id, enrolments.batchId))
    .innerJoin(programmes, eq(programmes.id, batches.programmeId))
    .innerJoin(branches, eq(branches.id, enrolments.branchId))
    .leftJoin(parts.pa, eq(parts.pa.enrolmentId, enrolments.id))
    .leftJoin(parts.rf, eq(parts.rf.enrolmentId, enrolments.id))
    .leftJoin(parts.da, eq(parts.da.enrolmentId, enrolments.id))
    .where(and(branchCond(scope, enrolments.branchId), ...joinedDuesConds(parts, opts), afterCursor(keyCols, cursor, "asc", byOverdue ? ["bigint"] : [])))
    .orderBy(...(byOverdue ? [asc(negOverdue), asc(students.name), asc(enrolments.id)] : [asc(students.name), asc(enrolments.id)]))
    .limit(size + 1);
  const overdueOf = new Map(rows.map((r) => [r.e.id, Number(r.sqlOverdue)]));
  const fee: EnrolmentFeeRow[] = rows.map((r) => {
    const paid = Number(r.paid);
    const refunded = Number(r.refunded);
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
      paidPaise: paid,
      refundedPaise: refunded,
      netPaidPaise: paid - refunded,
      balancePaise: r.e.totalFeePaise - (paid - refunded),
      feePlanId: r.e.feePlanId,
    };
  });
  const dues = await toDueRows(db, fee, today);
  return finishPage(dues, size, (r) => (byOverdue ? [-(overdueOf.get(r.enrolmentId) ?? r.overduePaise), r.studentName, r.enrolmentId] : [r.studentName, r.enrolmentId]));
}

/** Totals for the whole filter (all pages): outstanding balance, overdue amount, and how many students. */
export async function duesSummary(db: DB, scope: Scope, opts: DuesOpts = {}) {
  const today = opts.today ?? todayIST();
  const parts = duesParts(db, scope, today);
  const [r] = await db
    .select({
      balance: sql<string>`coalesce(sum(${parts.balance}), 0)::text`,
      overdue: sql<string>`coalesce(sum(${parts.overdue}), 0)::text`,
      billed: sql<string>`coalesce(sum(${enrolments.totalFeePaise}), 0)::text`,
      students: sql<number>`count(distinct ${enrolments.studentId})::int`,
      overdueStudents: sql<number>`(count(distinct ${enrolments.studentId}) filter (where ${parts.overdue} > 0))::int`,
      n: sql<number>`count(*)::int`,
      nOverdue: sql<number>`(count(*) filter (where ${parts.overdue} > 0))::int`,
    })
    .from(enrolments)
    .innerJoin(students, eq(students.id, enrolments.studentId))
    .leftJoin(parts.pa, eq(parts.pa.enrolmentId, enrolments.id))
    .leftJoin(parts.rf, eq(parts.rf.enrolmentId, enrolments.id))
    .leftJoin(parts.da, eq(parts.da.enrolmentId, enrolments.id))
    .where(and(branchCond(scope, enrolments.branchId), ...joinedDuesConds(parts, opts)));
  return { balancePaise: Number(r.balance), overduePaise: Number(r.overdue), billedPaise: Number(r.billed),
    count: r.n, overdueCount: r.nOverdue, studentCount: r.students, overdueStudentCount: r.overdueStudents };
}

export function duesLabel(people: number, accounts: number) {
  return people + (people === 1 ? " student" : " students") + (accounts === people ? "" : " across " + accounts + " fee accounts");
}

/** Outstanding and overdue totals per branch in one grouped statement (the owner dashboard's branch comparison), inside the caller's scope. */
export async function duesByBranch(db: DB, scope: Scope, today = todayIST()) {
  const parts = duesParts(db, scope, today);
  const rows = await db
    .select({
      branchId: enrolments.branchId,
      balance: sql<string>`coalesce(sum(${parts.balance}), 0)::text`,
      overdue: sql<string>`coalesce(sum(${parts.overdue}), 0)::text`,
      nOverdue: sql<number>`(count(*) filter (where ${parts.overdue} > 0))::int`,
    })
    .from(enrolments)
    .leftJoin(parts.pa, eq(parts.pa.enrolmentId, enrolments.id))
    .leftJoin(parts.rf, eq(parts.rf.enrolmentId, enrolments.id))
    .leftJoin(parts.da, eq(parts.da.enrolmentId, enrolments.id))
    .where(and(branchCond(scope, enrolments.branchId), ...joinedDuesConds(parts, {})))
    .groupBy(enrolments.branchId);
  return new Map(rows.map((r) => [r.branchId, { balancePaise: Number(r.balance), overduePaise: Number(r.overdue), overdueCount: r.nOverdue }]));
}

/** Collect-screen search: active enrolments of students matching `q` (name or phone), with balances. At most `limit` rows are read. */
export async function searchFeeEnrolments(db: DB, scope: Scope, q: string, opts: { branchId?: string; limit?: number } = {}): Promise<EnrolmentFeeRow[]> {
  if (!searchText(q).q) return [];
  return feeRows(db, scope, [eq(enrolments.status, "active"), opts.branchId ? eq(enrolments.branchId, opts.branchId) : undefined, studentSearchCond(q)], { limit: Math.min(opts.limit ?? 20, 50) });
}
// Payments
// ---------------------------------------------------------------------------------------------
export type PaymentRow = {
  id: string;
  branchId: string;
  branchName: string;
  receiptPrefix: string;
  receiptNo: number;
  /** The label as first issued and printed (never changes). */
  receiptLabel: string;
  /** The centre's current sequence label (live prefix + number); differs from receiptLabel for receipts renumbered by the R7 merge or issued before a prefix edit. */
  sequenceLabel: string;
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

type PaymentListOpts = { branchId?: string; enrolmentId?: string; studentId?: string; from?: string; to?: string; mode?: PaymentMode; /** A receipt label or number as printed (old or current), e.g. "GN-00012" or "12". */ receipt?: string };

/** Matches a payment by the label it was issued with or by the centre's current sequence label (or a bare number matching either). Unparseable text matches nothing. */
export function receiptCond(text: string) {
  const m = /^(?:([A-Z0-9]{1,8})-)?0*(\d{1,9})$/.exec(text.trim().toUpperCase());
  if (!m) return sql`false`;
  const no = Number(m[2]);
  const pfx = m[1];
  const live = sql`(select coalesce(nullif(b.receipt_prefix, ''), 'RC') from branches b where b.id = ${payments.branchId})`;
  return pfx
    ? or(and(eq(payments.issuedPrefix, pfx), eq(payments.issuedNo, no)), and(sql`${live} = ${pfx}`, eq(payments.receiptNo, no)))
    : or(eq(payments.issuedNo, no), eq(payments.receiptNo, no));
}

function paymentConds(scope: Scope, opts: PaymentListOpts) {
  return [
    branchCond(scope, payments.branchId),
    opts.branchId ? eq(payments.branchId, opts.branchId) : undefined,
    opts.enrolmentId ? eq(payments.enrolmentId, opts.enrolmentId) : undefined,
    opts.studentId ? eq(payments.studentId, opts.studentId) : undefined,
    opts.from ? gte(payments.receivedOn, opts.from) : undefined,
    opts.to ? lte(payments.receivedOn, opts.to) : undefined,
    opts.mode ? eq(payments.mode, opts.mode) : undefined,
    opts.receipt?.trim() ? receiptCond(opts.receipt) : undefined,
  ];
}

async function paymentRows(db: DB, scope: Scope, opts: PaymentListOpts & { paymentId?: string }, cursor: CursorValue[] | null, limit: number): Promise<PaymentRow[]> {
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
    .where(and(...paymentConds(scope, opts), opts.paymentId ? eq(payments.id, opts.paymentId) : undefined, afterCursor([sql`${payments.receivedOn}`, sql`${payments.receiptNo}`, sql`${payments.id}`], cursor, "desc")))
    // Newest first. (date, receipt number, id) is a total order, so a page boundary can never split or repeat a row.
    .orderBy(desc(payments.receivedOn), desc(payments.receiptNo), desc(payments.id))
    .limit(limit);
  return rows.map((r) => ({
    id: r.p.id,
    branchId: r.p.branchId,
    branchName: r.branchName,
    receiptPrefix: r.prefix,
    receiptNo: r.p.receiptNo,
    receiptLabel: r.p.issuedLabel || receiptLabel(r.prefix, r.p.receiptNo),
    sequenceLabel: receiptLabel(r.prefix, r.p.receiptNo),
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

/** A plain list for ledgers, receipts and small widgets (default 100, at most 1000 rows). The Payments screen pages with pagePayments. */
export async function listPayments(db: DB, scope: Scope, opts: PaymentListOpts & { limit?: number } = {}): Promise<PaymentRow[]> {
  return paymentRows(db, scope, opts, null, Math.min(opts.limit ?? 100, 1000));
}

/** One page of receipts, newest first, for any filter. */
export async function pagePayments(db: DB, scope: Scope, opts: PaymentListOpts & { cursor?: string; size?: number } = {}): Promise<Page<PaymentRow>> {
  const size = pageSize(opts.size);
  const rows = await paymentRows(db, scope, opts, decodeCursor(opts.cursor, 3), size + 1);
  return finishPage(rows, size, (r) => [r.receivedOn, r.receiptNo, r.id]);
}

/** Receipt count and net takings (payments minus their refunds) for the whole filter, not just the page on screen. */
export async function paymentsSummary(db: DB, scope: Scope, opts: PaymentListOpts = {}) {
  const [r] = await db
    .select({
      n: sql<number>`count(*)::int`,
      gross: sql<string>`coalesce(sum(${payments.amountPaise}), 0)::text`,
      refunded: sql<string>`coalesce(sum((select coalesce(sum(rf.amount_paise), 0) from ${refunds} rf where rf.payment_id = ${payments.id})), 0)::text`,
    })
    .from(payments)
    .where(and(...paymentConds(scope, opts)));
  return { count: r.n, netPaise: Number(r.gross) - Number(r.refunded) };
}

/** `id` is only for seeding deterministic demo data. */
export type PaymentInput = {
  id?: string;
  enrolmentId: string;
  amountPaise: number;
  mode: PaymentMode;
  reference?: string;
  receivedOn?: string;
  note?: string;
  /** One token per rendered form. Submitting the same form again (Back button, double tap) returns the first payment instead of recording another. */
  idempotencyKey?: string;
};

/** Takes the branch's counter row lock without changing the number (held until the transaction ends). */
export async function lockBranchLedger(tx: Tx, branchId: string) {
  await tx.insert(branchCounters).values({ branchId, kind: "receipt", value: 0 }).onConflictDoUpdate({ target: [branchCounters.branchId, branchCounters.kind], set: { value: sql`${branchCounters.value}` } });
}

export async function assertDayOpen(tx: Tx, branchId: string, day: string) {
  const [c] = await tx.select({ id: cashCloses.id, coverage: cashCloses.coverage }).from(cashCloses).where(and(eq(cashCloses.branchId, branchId), eq(cashCloses.closeDate, day)));
  if (c) throw new UserError(`The cash for ${day} is already closed${c.coverage === "centre" ? " for this centre" : " (closed before the centres were merged, for a former branch)"}. Record this on today's date instead, or ask the owner to reopen the day.`);
}

async function checkOpenBill(tx: Tx, branchId: string, enrolmentId: string, except?: string) {
  const [bill] = await tx.select({ id: storeBills.id, number: storeBills.number }).from(storeBills)
    .where(and(eq(storeBills.branchId, branchId), isNull(storeBills.reversedOn), except ? sql`${storeBills.id} <> ${except}` : undefined,
      sql`${storeBills.paid} < ${storeBills.total} and ${storeBills.lines} @> ${JSON.stringify([{ enrolmentId }])}::jsonb`)).limit(1);
  if (bill) throw new BillError("Collect or cancel bill " + bill.number + " before changing this fee.", bill.id);
}

/**
 * Records a payment atomically. Inside one transaction it: locks the enrolment row, checks the amount against
 * the balance (so two simultaneous payments can never overpay), takes the next receipt number for the branch
 * (a row-locked counter, so numbers are unique and gap-free per branch) and inserts the payment.
 */
export async function recordPayment(db: DB, scope: Scope, input: PaymentInput, ip = "", collectingBillId?: string) {
  const key = (input.idempotencyKey ?? "").trim().slice(0, 64) || null;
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
    if (key) {
      // Checked under the enrolment lock and before every balance rule: a repeat of a form that already went through must answer with the
      // original receipt, not "fully paid" or a second payment. A token belonging to another enrolment is never replayed.
      const [seen] = await tx.select().from(payments).where(eq(payments.idempotencyKey, key));
      if (seen) {
        if (seen.enrolmentId !== enr.id) throw new UserError("This payment form was already used. Reload the page to start a new one.");
        return { ...seen, replayed: true };
      }
    }
    if (enr.status !== "active") throw new UserError("This enrolment is not active.");
    if (enr.totalFeePaise <= 0) throw new UserError("No fee is set for this enrolment yet. Assign a fee plan first.");
    if (!collectingBillId) await checkOpenBill(tx, enr.branchId, enr.id);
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
    // The receipt identity is fixed now (R9): the branch's prefix as it is at this moment, and the fee and balance this receipt leaves behind.
    const [{ prefix }] = await tx.select({ prefix: branches.receiptPrefix }).from(branches).where(eq(branches.id, enr.branchId));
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
        issuedBranchId: enr.branchId,
        issuedPrefix: prefix || "RC",
        issuedNo: counter.value,
        issuedLabel: receiptLabel(prefix, counter.value),
        issuedFeePaise: enr.totalFeePaise,
        issuedBalancePaise: balance - input.amountPaise,
        note: (input.note ?? "").trim().slice(0, 200),
        receivedBy: scope.userId,
        receivedByName: scope.userName,
        idempotencyKey: key,
      })
      .returning();
    await bumpCollections(tx, { branchId: row.branchId, day: row.receivedOn, mode: row.mode, receipts: 1, receivedPaise: row.amountPaise });
    await audit(tx, { userId: scope.userId, userName: scope.userName, branchId: enr.branchId, action: "payment.record", entity: "payment", entityId: row.id, details: { amountPaise: row.amountPaise, mode: row.mode, receiptNo: row.receiptNo, enrolmentId: enr.id }, ip });
    return { ...row, replayed: false };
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
  const [[row], [detail], refs] = await Promise.all([
    paymentRows(db, scope, { paymentId }, null, 1),
    db.select({
      pay: { issuedBalancePaise: payments.issuedBalancePaise, issuedFeePaise: payments.issuedFeePaise, createdAt: payments.createdAt },
      enr: { totalFeePaise: enrolments.totalFeePaise, baseFeePaise: enrolments.baseFeePaise, discountPaise: enrolments.discountPaise,
        gstPercent: enrolments.gstPercent, gstPaise: enrolments.gstPaise },
      stu: { phone: students.phone, guardianName: students.guardianName, className: students.className },
      programmeName: programmes.name,
      branch: { name: branches.name, address: branches.address, phone: branches.phone, upiVpa: branches.upiVpa, upiName: branches.upiName },
    }).from(payments).innerJoin(enrolments, eq(enrolments.id, payments.enrolmentId))
      .innerJoin(students, eq(students.id, payments.studentId)).innerJoin(batches, eq(batches.id, enrolments.batchId))
      .innerJoin(programmes, eq(programmes.id, batches.programmeId)).innerJoin(branches, eq(branches.id, payments.branchId))
      .where(and(eq(payments.id, paymentId), branchCond(scope, payments.branchId))),
    db.select({ amountPaise: refunds.amountPaise, refundedOn: refunds.refundedOn, reason: refunds.reason })
      .from(refunds).innerJoin(payments, eq(payments.id, refunds.paymentId))
      .where(and(eq(payments.id, paymentId), branchCond(scope, payments.branchId))).orderBy(asc(refunds.createdAt)),
  ]);
  if (!row || !detail) return null;
  const { pay, enr, stu, programmeName, branch } = detail;
  // What was still due right after this receipt. Receipts issued since R9 carry their own snapshot. Older ones are rebuilt from one documented order of events:
  // payments up to and including this one, minus refunds recorded before this receipt was issued (a refund made later does not rewrite what this receipt said).
  let upTo: number;
  if (pay.issuedBalancePaise !== null && pay.issuedFeePaise !== null) upTo = pay.issuedFeePaise - pay.issuedBalancePaise;
  else {
    const [g] = await db
      .select({ gross: sql<number>`coalesce(sum(${payments.amountPaise}), 0)::int` })
      .from(payments)
      .where(and(eq(payments.enrolmentId, row.enrolmentId), lte(payments.receiptNo, row.receiptNo), eq(payments.branchId, row.branchId)));
    const [r0] = await db
      .select({ before: sql<number>`coalesce(sum(${refunds.amountPaise}), 0)::int` })
      .from(refunds)
      .where(and(eq(refunds.enrolmentId, row.enrolmentId), lte(refunds.createdAt, pay.createdAt)));
    upTo = g.gross - r0.before;
  }
  return {
    ...row,
    studentPhone: stu.phone,
    guardianName: stu.guardianName,
    className: stu.className,
    programmeName, branch,
    totalFeePaise: enr.totalFeePaise,
    baseFeePaise: enr.baseFeePaise,
    discountPaise: enr.discountPaise,
    gstPercent: enr.gstPercent,
    gstPaise: enr.gstPaise,
    paidToDatePaise: upTo,
    balanceAfterPaise: (pay.issuedFeePaise ?? enr.totalFeePaise) - upTo,
    refunds: refs,
  };
}

// ---------------------------------------------------------------------------------------------
// Refunds
// ---------------------------------------------------------------------------------------------
export type RefundInput = {
  paymentId: string;
  amountPaise: number;
  reason: string;
  mode?: PaymentMode;
  refundedOn?: string;
  dropEnrolment?: boolean;
  /** One token per rendered refund form. Sending the same form again (lost response, double tap) returns the first refund instead of recording another. */
  idempotencyKey?: string;
};

/** Returns money against one payment (never more than was paid and not yet refunded). Optionally drops the enrolment so the unpaid rest stops showing as dues. */
export async function refundPayment(db: DB, scope: Scope, input: RefundInput, ip = "", reversingBillId?: string) {
  if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) throw new UserError("Enter the refund amount.");
  const reason = input.reason.trim();
  if (reason.length < 3) throw new UserError("Give a reason for the refund.");
  const today = todayIST();
  const refundedOn = input.refundedOn || today;
  if (!isRealDate(refundedOn)) throw new UserError("Pick a valid date.");
  if (refundedOn > today) throw new UserError("The refund date cannot be in the future.");
  const key = (input.idempotencyKey ?? "").trim().slice(0, 64) || null;
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as Tx;
    const [pay] = await tx.select().from(payments).where(and(eq(payments.id, input.paymentId), branchCond(scope, payments.branchId))).for("update");
    if (!pay) throw new UserError("Payment not found.");
    const [linked] = await tx.select({ id: storeEntries.billId }).from(storeEntries).where(eq(storeEntries.paymentId, pay.id));
    if (linked && linked.id !== reversingBillId) throw new BillError("Reverse the bill to refund this receipt.", linked.id);
    if (refundedOn < pay.receivedOn) throw new UserError(`A refund cannot be dated before the payment it returns (received ${pay.receivedOn}).`);
    // Same lock order as recordPayment (enrolment, then the branch counter). Without this a refund and a payment on one enrolment could deadlock: the refund holds the
    // counter and its insert wants a key-share lock on the enrolment, while the payment holds the enrolment and wants the counter. Found by the phase I concurrency test.
    await tx.select({ id: enrolments.id }).from(enrolments).where(eq(enrolments.id, pay.enrolmentId)).for("update");
    await lockBranchLedger(tx, pay.branchId);
    if (key) {
      // Checked under the payment lock: a repeat of a form that already went through gets the original refund back. A token used for anything
      // else (another payment, amount or reason) is refused, never replayed as if it were this request.
      const [seen] = await tx.select().from(refunds).where(eq(refunds.idempotencyKey, key));
      if (seen) {
        if (seen.paymentId !== pay.id || seen.amountPaise !== input.amountPaise || seen.reason !== reason.slice(0, 200)) throw new UserError("This refund form was already used. Reload the page to start a new one.");
        return Object.assign(seen, { replayed: true });
      }
    }
    await checkOpenBill(tx, pay.branchId, pay.enrolmentId, reversingBillId);
    await assertDayOpen(tx, pay.branchId, refundedOn);
    const [{ done }] = await tx.select({ done: sql<number>`coalesce(sum(${refunds.amountPaise}), 0)::int` }).from(refunds).where(eq(refunds.paymentId, pay.id));
    const left = pay.amountPaise - done;
    if (input.amountPaise > left) throw new UserError(left <= 0 ? "This payment was already refunded in full." : `At most ${formatINR(left)} can still be refunded on this payment.`);
    const mode = input.mode ?? pay.mode;
    const [row] = await tx
      .insert(refunds)
      .values({ branchId: pay.branchId, paymentId: pay.id, enrolmentId: pay.enrolmentId, amountPaise: input.amountPaise, mode, reason: reason.slice(0, 200), refundedOn, refundedBy: scope.userId, refundedByName: scope.userName, idempotencyKey: key })
      .returning();
    await bumpCollections(tx, { branchId: row.branchId, day: row.refundedOn, mode: row.mode, refunds: 1, refundedPaise: row.amountPaise });
    if (input.dropEnrolment) await tx.update(enrolments).set({ status: "dropped", updatedAt: new Date() }).where(eq(enrolments.id, pay.enrolmentId));
    await audit(tx, { userId: scope.userId, userName: scope.userName, branchId: pay.branchId, action: "payment.refund", entity: "payment", entityId: pay.id, details: { amountPaise: row.amountPaise, mode, refundId: row.id, droppedEnrolment: !!input.dropEnrolment }, ip });
    return Object.assign(row, { replayed: false });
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
  const store = await db.select({
    mode: storeEntries.mode,
    received: sql<string>`sum(greatest(amount, 0))`,
    returned: sql<string>`sum(greatest(-amount, 0))`,
    n: sql<number>`(count(*) filter (where amount > 0))::int`,
  }).from(storeEntries).where(and(eq(storeEntries.branchId, branchId), eq(storeEntries.day, date), isNull(storeEntries.paymentId))).groupBy(storeEntries.mode);
  for (const r of store) {
    byMode[r.mode] += Number(r.received);
    refundsByMode[r.mode] += Number(r.returned);
    paymentCount += r.n;
  }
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
  await assertLiveBranch(db, scope, input.branchId);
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

/** Collections (payments minus refunds) between two dates, plus the outstanding dues total, for the caller's scope. Reads the daily summary (phase I), never the ledger. */
export async function feeSummary(db: DB, scope: Scope, opts: { branchId?: string; from: string; to: string }) {
  // Sums are cast to text and read as numbers: a month's takings across all branches can pass the 32-bit limit (about Rs 2.1 crore).
  const [r] = await db
    .select({ received: sql<string>`coalesce(sum(${collectionsDaily.receivedPaise}), 0)::text`, refunded: sql<string>`coalesce(sum(${collectionsDaily.refundedPaise}), 0)::text`, n: sql<string>`coalesce(sum(${collectionsDaily.receipts}), 0)::text` })
    .from(collectionsDaily)
    .where(and(branchCond(scope, collectionsDaily.branchId), opts.branchId ? eq(collectionsDaily.branchId, opts.branchId) : undefined, gte(collectionsDaily.day, opts.from), lte(collectionsDaily.day, opts.to)));
  const received = Number(r.received);
  const refunded = Number(r.refunded);
  return { collectedPaise: received - refunded, receivedPaise: received, refundedPaise: refunded, paymentCount: Number(r.n) };
}

/** Total outstanding fees across active enrolments in scope: sum of (fee - net paid) where positive. One aggregate query, no rows loaded. */
export async function totalDues(db: DB, scope: Scope, opts: { branchId?: string } = {}) {
  const s = await duesSummary(db, scope, { branchId: opts.branchId });
  return { balancePaise: s.balancePaise, overduePaise: s.overduePaise, count: s.count, studentCount: s.studentCount };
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
