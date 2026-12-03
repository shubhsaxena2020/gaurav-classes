import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, enrolments, feeInstalments, payments, refunds, students, branches } from "@/db/schema";
import { receiptLabel, todayIST } from "@/lib/money";
import { isUuid, type StudentContext } from "./access";
import { allocateInstalments, getReceipt, type InstalmentView, type Receipt } from "./fees";
import { branchCond, makeScope, type Scope } from "./scope";

/** Read-only scope for a family login: the student's own branch, student role. The StudentContext it is paired with is what proves the login may see this student. */
export const familyScopeOf = (ctx: StudentContext, userId: string): Scope => makeScope({ id: userId, name: ctx.name, role: "student", branchIds: [ctx.branchId] });

export type StatementKind = "fee" | "discount" | "gst" | "payment" | "refund";
export type StatementLine = { key: string; date: string; kind: StatementKind; label: string; batchName: string; debitPaise: number; creditPaise: number; balancePaise: number; paymentId: string | null; receipt: string };
export type StatementSchedule = { batchName: string; instalments: InstalmentView[] };
export type Statement = {
  studentId: string;
  studentName: string;
  lines: StatementLine[];
  schedule: StatementSchedule[];
  totals: { chargedPaise: number; paidPaise: number; refundedPaise: number; balancePaise: number };
};

/**
 * The fee statement of one student: every charge, discount, GST, payment and refund in date order with a running balance (what is still owed;
 * a minus sign means the family is ahead), plus each instalment schedule with its status. The student's branch must be inside `scope`; for a family login pass
 * familyScopeOf(ctx, userId) together with the ctx.studentId that viewerContext produced, never an id from the URL.
 */
export async function studentStatement(db: DB, scope: Scope, studentId: string, today = todayIST()): Promise<Statement | null> {
  if (!isUuid(studentId)) return null;
  const [stu] = await db.select({ id: students.id, name: students.name }).from(students).where(and(eq(students.id, studentId), branchCond(scope, students.branchId), isNull(students.deletedAt)));
  if (!stu) return null;
  const enr = await db
    .select({ e: enrolments, batchName: batches.name, prefix: branches.receiptPrefix })
    .from(enrolments)
    .innerJoin(batches, eq(batches.id, enrolments.batchId))
    .innerJoin(branches, eq(branches.id, enrolments.branchId))
    .where(and(eq(enrolments.studentId, studentId), branchCond(scope, enrolments.branchId)))
    .orderBy(asc(enrolments.joinedOn), asc(enrolments.id));
  const ids = enr.map((x) => x.e.id);
  const [pays, refs, inst] = ids.length
    ? await Promise.all([
        db.select().from(payments).where(inArray(payments.enrolmentId, ids)).orderBy(asc(payments.receivedOn), asc(payments.receiptNo)).limit(2000),
        db.select().from(refunds).where(inArray(refunds.enrolmentId, ids)).orderBy(asc(refunds.refundedOn), asc(refunds.createdAt)).limit(2000),
        db.select().from(feeInstalments).where(inArray(feeInstalments.enrolmentId, ids)),
      ])
    : [[], [], []];
  const by = new Map(enr.map((x) => [x.e.id, x]));
  type Raw = Omit<StatementLine, "balancePaise" | "key"> & { order: number };
  const raw: Raw[] = [];
  for (const { e, batchName } of enr) {
    if (e.baseFeePaise > 0) raw.push({ date: e.joinedOn, kind: "fee", label: "Course fee", batchName, debitPaise: e.baseFeePaise, creditPaise: 0, paymentId: null, receipt: "", order: 0 });
    if (e.discountPaise > 0) raw.push({ date: e.joinedOn, kind: "discount", label: e.discountReason ? `Discount: ${e.discountReason}` : "Discount", batchName, debitPaise: 0, creditPaise: e.discountPaise, paymentId: null, receipt: "", order: 1 });
    if (e.gstPaise > 0) raw.push({ date: e.joinedOn, kind: "gst", label: `GST ${e.gstPercent}%`, batchName, debitPaise: e.gstPaise, creditPaise: 0, paymentId: null, receipt: "", order: 2 });
  }
  for (const p of pays) {
    const x = by.get(p.enrolmentId)!;
    raw.push({ date: p.receivedOn, kind: "payment", label: `Payment (${p.mode.toUpperCase()})`, batchName: x.batchName, debitPaise: 0, creditPaise: p.amountPaise, paymentId: p.id, receipt: receiptLabel(x.prefix, p.receiptNo), order: 3 });
  }
  for (const r of refs) {
    const x = by.get(r.enrolmentId)!;
    raw.push({ date: r.refundedOn, kind: "refund", label: `Refund: ${r.reason}`, batchName: x.batchName, debitPaise: r.amountPaise, creditPaise: 0, paymentId: null, receipt: "", order: 4 });
  }
  raw.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);
  let bal = 0;
  const lines = raw.map((r, i): StatementLine => {
    bal += r.debitPaise - r.creditPaise;
    return { key: `${i}`, date: r.date, kind: r.kind, label: r.label, batchName: r.batchName, debitPaise: r.debitPaise, creditPaise: r.creditPaise, balancePaise: bal, paymentId: r.paymentId, receipt: r.receipt };
  });
  const schedule = enr
    .map(({ e, batchName }) => {
      const mine = inst.filter((i) => i.enrolmentId === e.id);
      const paid = pays.filter((p) => p.enrolmentId === e.id).reduce((s, p) => s + p.amountPaise, 0) - refs.filter((r) => r.enrolmentId === e.id).reduce((s, r) => s + r.amountPaise, 0);
      return { batchName, instalments: allocateInstalments(mine, paid, today) };
    })
    .filter((s) => s.instalments.length);
  const charged = raw.reduce((t, r) => t + (r.kind === "fee" || r.kind === "gst" ? r.debitPaise : r.kind === "discount" ? -r.creditPaise : 0), 0);
  const paid = pays.reduce((s, p) => s + p.amountPaise, 0);
  const refunded = refs.reduce((s, r) => s + r.amountPaise, 0);
  return { studentId, studentName: stu.name, lines, schedule, totals: { chargedPaise: charged, paidPaise: paid, refundedPaise: refunded, balancePaise: bal } };
}

/** One receipt for a family login: only a payment that belongs to this very student. */
export async function familyReceipt(db: DB, ctx: StudentContext, userId: string, paymentId: string): Promise<Receipt | null> {
  if (!isUuid(paymentId)) return null;
  const [p] = await db.select({ id: payments.id }).from(payments).where(and(eq(payments.id, paymentId), eq(payments.studentId, ctx.studentId)));
  return p ? getReceipt(db, familyScopeOf(ctx, userId), p.id) : null;
}
