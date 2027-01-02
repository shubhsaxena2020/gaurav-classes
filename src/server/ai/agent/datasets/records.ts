import { and, desc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { batches, branches, expenses, offlineMarks, enrolments, feeInstalments, payments, refunds, students } from "@/db/schema";
import { todayIST, receiptLabel } from "@/lib/money";
import { listBatches, listProgrammes } from "../../../academic";
import { workableBatches } from "../../../access";
import { reviewQueue } from "../../../notes";
import { listFeePlans, allocateInstalments, overduePaiseFor, listCashCloses } from "../../../fees";
import { branchCond } from "../../../scope";
import { listEnrolments } from "../../../students";
import type { ToolCtx } from "../tools";
import { dataset, status, type Range } from "./base";

const member = { student_id: "text", student: "text", batch: "text", branch: "text", enrolment_id: "text" } as const;
const feeColumns = { ...member, base_fee:"rupees", discount:"rupees", tax:"rupees", total: "rupees", paid: "rupees", balance: "rupees", overdue: "rupees", next_due: "date", overdue_since: "date" } as const;
const instalmentColumns = { ...member, date: "date", instalment: "number", amount: "rupees", paid: "rupees", balance: "rupees", status: "text" } as const;

// Receipts and refunds are separate events. A later refund changes collections on the refund date only.
export async function movements({ db, scope }: ToolCtx, studentId?: string, range: Range = {}, activeOnly = false) {
  const identity = {
    student_id: payments.studentId, student: students.name, batch: batches.name, branch: branches.name, enrolment_id: payments.enrolmentId,
    issued: payments.issuedLabel, prefix: branches.receiptPrefix, no: payments.receiptNo,
  };
  const permitted = and(activeOnly ? and(eq(enrolments.status,"active"),eq(enrolments.studentId,payments.studentId),
    eq(enrolments.branchId,payments.branchId)) : undefined, range.batchIds ? inArray(enrolments.batchId,range.batchIds) : undefined,
    range.studentIds ? inArray(payments.studentId,range.studentIds) : undefined, branchCond(scope,payments.branchId), studentId ? eq(payments.studentId,studentId) : undefined);
  const history = db.select({ ...identity, date: payments.receivedOn, mode: payments.mode, amount: payments.amountPaise, cashier: payments.receivedByName })
    .from(payments).innerJoin(students,eq(students.id,payments.studentId)).innerJoin(branches,eq(branches.id,payments.branchId))
    .innerJoin(enrolments,eq(enrolments.id,payments.enrolmentId)).innerJoin(batches,eq(batches.id,enrolments.batchId))
    .where(and(permitted,range.from ? gte(payments.receivedOn,range.from) : undefined,range.to ? lte(payments.receivedOn,range.to) : undefined))
    .orderBy(desc(payments.receivedOn),desc(payments.receiptNo),desc(payments.id));
  const returns = db.select({ ...identity, date: refunds.refundedOn, mode: refunds.mode, amount: refunds.amountPaise, cashier: refunds.refundedByName })
    .from(refunds).innerJoin(payments,eq(payments.id,refunds.paymentId))
    .innerJoin(students,eq(students.id,payments.studentId)).innerJoin(branches,eq(branches.id,payments.branchId))
    .innerJoin(enrolments,eq(enrolments.id,payments.enrolmentId)).innerJoin(batches,eq(batches.id,enrolments.batchId))
    .where(and(permitted,branchCond(scope,refunds.branchId),range.from ? gte(refunds.refundedOn,range.from) : undefined,range.to ? lte(refunds.refundedOn,range.to) : undefined));
  const entry = ({issued,prefix,no,amount,...row}: (Awaited<typeof history>)[number], refund: boolean) => ({
    ...row, receipt: issued || receiptLabel(prefix,no), kind: refund ? "refund" : "payment",
    received: refund ? 0 : amount/100, refunded: refund ? amount/100 : 0, net: (refund ? -amount : amount)/100,
  });
  return [...(await history).map(r=>entry(r,false)), ...(await returns).map(r=>entry(r,true))];
}

export async function balances(ctx: ToolCtx, studentId?: string, transactions?: Awaited<ReturnType<typeof movements>>, batchId?:string) {
  const { db, scope, now } = ctx;
  const all = await listEnrolments(db, scope, { studentId, batchId, status: "active" });
  const paid = new Map<string, number>();
  if (transactions) {
    for (const p of transactions) paid.set(p.enrolment_id, (paid.get(p.enrolment_id) ?? 0) + Math.round(p.net * 100));
  } else {
    // Compute the net per enrolment before sending any ledger rows across the database boundary.
    const account=batchId ? inArray(payments.enrolmentId,all.map(e=>e.id)) : undefined;
    const collected = await db.select({ id: payments.enrolmentId, total: sql<number>`sum(${payments.amountPaise})`.mapWith(Number) })
      .from(payments).where(and(branchCond(scope,payments.branchId),account,studentId ? eq(payments.studentId,studentId) : undefined)).groupBy(payments.enrolmentId);
    const returned = await db.select({id:payments.enrolmentId,total:sql<number>`sum(${refunds.amountPaise})`.mapWith(Number)})
      .from(refunds).innerJoin(payments,eq(payments.id,refunds.paymentId))
      .where(and(branchCond(scope,refunds.branchId),branchCond(scope,payments.branchId),account,studentId ? eq(payments.studentId,studentId) : undefined)).groupBy(payments.enrolmentId);
    for (const p of collected) paid.set(p.id,p.total);
    for (const r of returned) paid.set(r.id,(paid.get(r.id) ?? 0)-r.total);
  }
  const schedule = await db.select({id:feeInstalments.id,enrolmentId:feeInstalments.enrolmentId,seq:feeInstalments.seq,dueOn:feeInstalments.dueOn,amountPaise:feeInstalments.amountPaise}).from(feeInstalments).innerJoin(enrolments, eq(enrolments.id, feeInstalments.enrolmentId))
    .where(and(branchCond(scope, enrolments.branchId), eq(enrolments.status, "active"), batchId ? eq(enrolments.batchId,batchId) : undefined, studentId ? eq(enrolments.studentId, studentId) : undefined));
  const byId = Map.groupBy(schedule, i => i.enrolmentId);
  const today = todayIST(now);
  return all.map(e => {
    const net = paid.get(e.id) ?? 0;
    const items = allocateInstalments(byId.get(e.id) ?? [], net, today);
    const overdue = overduePaiseFor(items);
    const person = { student_id: e.studentId, student: e.studentName, batch: e.batchName, branch: e.branchName, enrolment_id: e.id };
    return {
      batchId: e.batchId,
      fee: { ...person, base_fee:e.baseFeePaise/100, discount:e.discountPaise/100, tax:e.gstPaise/100, total: e.totalFeePaise / 100, paid: net / 100, balance: (e.totalFeePaise - net) / 100, overdue: overdue / 100, overdue_since: items.find(i=>i.status==="overdue")?.dueOn ?? null, next_due: items.find(i => i.status !== "paid" && i.status !== "overdue")?.dueOn ?? null },
      instalments: items.map(i => ({ ...person, date: i.dueOn, instalment: i.seq, amount: i.amountPaise / 100, paid: i.paidPaise / 100, balance: (i.amountPaise - i.paidPaise) / 100, status: i.status })),
    };
  });
}

async function allStudents({db,scope}: ToolCtx) {
  return db.select({id:students.id,name:students.name,className:students.className,school:students.school,active:students.active,
    phoneStatus:sql<string>`case when coalesce(btrim(${students.phone}),'')='' then 'missing' when count(*) over(partition by ${students.phone})>1 then 'shared' else 'recorded' end`,
    createdAt:students.createdAt,branchName:branches.name}).from(students).innerJoin(branches,eq(branches.id,students.branchId))
    .where(and(branchCond(scope,students.branchId),isNull(students.deletedAt))).orderBy(students.name,students.id);
}

export async function roster(ctx: ToolCtx, studentId?: string) {
  const { db, scope } = ctx;
  if (scope.role !== "teacher") return listEnrolments(db, scope, {studentId});
  const ids = await workableBatches(db, scope);
  const rows = [];
  for (const b of ids) rows.push(...await listEnrolments(db, scope, { studentId, batchId: b.id, status: "active" }));
  return rows;
}

export const records = [
  dataset("expenses", "Centre expenses by spending date.", "fees.view", {branch:"text",date:"date",purpose:"text",amount:"rupees"},
    async ({db,scope}) => (await db.select({branch:branches.name,date:expenses.spentOn,purpose:expenses.purpose,amount:expenses.amountPaise})
      .from(expenses).innerJoin(branches,eq(expenses.branchId,branches.id)).where(branchCond(scope,expenses.branchId))).map(r=>({...r,amount:r.amount/100}))),
  dataset("offline_marks", "Manually recorded test marks.", "tests.manage",
    {batch:"text",student:"text",student_id:"text",test:"text",date:"date",score:"number",maximum:"number"}, async ({db,scope}) => {
      const m = offlineMarks, ids = (await workableBatches(db,scope)).map(b=>b.id);
      return (await db.select({batch:batches.name,student:students.name,student_id:m.studentId,test:m.test,date:m.takenOn,score:m.score,maximum:m.maximum})
        .from(m).innerJoin(batches,eq(m.batchId,batches.id)).innerJoin(students,and(eq(m.studentId,students.id),eq(students.branchId,batches.branchId)))
        .where(and(inArray(m.batchId,ids),isNull(students.deletedAt)))).map(r=>({...r,score:r.score/100,maximum:r.maximum/100}));
    }),
  dataset("fee_plans", "Fee plans before discounts and tax.", "fees.view",
    { plan:"text", branch:"text", amount:"rupees", gst:"percent", instalments:"number", status:"text" },
    async ({db,scope})=>(await listFeePlans(db,scope)).map(p=>({plan:p.name,branch:p.branchName,amount:p.totalPaise/100,
      gst:p.gstPercent,instalments:p.instalments,status:status(p.active)}))),
  dataset("note_reviews", "Pending and shared student notes for your batches.", "notes.review",
    { id:"text", title:"text", student:"text", batch:"text", status:"text", date:"date" },
    async ({db,scope})=>(await reviewQueue(db,scope)).map(n=>({id:n.id,title:n.title,student:n.studentName,
      batch:n.batchName,status:n.status,date:todayIST(n.createdAt)}))),
  dataset("students", "One student, including inactive. Filter status for active only. Date added in India.", "progress.view",
    { student_id: "text", student: "text", branch: "text", class: "text", school: "text", phone_status: "text", status: "text", date: "date", batches: "text", enrolled: "number" }, async ctx => {
      const { db, scope } = ctx;
      const membership = Map.groupBy((await roster(ctx)).filter(e => e.status === "active"), e => e.studentId);
      const rows = scope.role === "teacher"
        ? await db.select({ id: students.id, name: students.name, className: students.className, active: students.active, createdAt: students.createdAt })
          .from(students).where(and(branchCond(scope, students.branchId), isNull(students.deletedAt), inArray(students.id, [...membership.keys()])))
          .then(rs => rs.map(r => ({ ...r, school: "", phoneStatus: null, branchName: membership.get(r.id)![0].branchName })))
        : await allStudents(ctx);
      return rows.map(s => ({ student_id: s.id, student: s.name, branch: s.branchName, class: s.className || null, school: s.school || null, phone_status: s.phoneStatus,
        status: status(s.active), date: todayIST(s.createdAt), batches: membership.get(s.id)?.map(e => e.batchName).join(", ") || null, enrolled: membership.get(s.id)?.length ?? 0 }));
    }),
  dataset("enrolments", "One student per batch, by joining date. Teachers see active memberships only.", "attendance.mark",
    { ...member, batch_id: "text", course: "text", date: "date", status: "text" }, async (ctx, range) => (await roster(ctx, range.studentIds?.[0])).map(e => ({
      student_id: e.studentId, student: e.studentName, batch: e.batchName, batch_id: e.batchId, branch: e.branchName,
      enrolment_id: e.id, course: e.programmeName, date: e.joinedOn, status: e.status,
    }))),
  dataset("fees", "Current active enrolments. Paid is net of refunds. Count distinct student_id for people. Owing or pending means balance, including future instalments. Late, overdue or crossed the date means overdue only. Dates filter next due.", "fees.view", feeColumns,
    async (ctx,range) => (await balances(ctx,range.studentIds?.[0])).map(r => r.fee)),
  dataset("instalments", "Active fee instalments by due date. Overdue starts the next day.", "fees.view", instalmentColumns,
    async (ctx,range) => (await balances(ctx,range.studentIds?.[0])).flatMap(r => r.instalments)),
  dataset("payments", "Fee receipts and fee refunds by transaction day. Sum net for fee collections after refunds. Filter kind payment for receipts.", "fees.view",
    { ...member, receipt: "text", date: "date", kind: "text", mode: "text", received: "rupees", refunded: "rupees", net: "rupees", cashier: "text" },
    (ctx,range) => movements(ctx,undefined,range)),
  dataset("cash_close", "Daily cash closes by branch.", "cash.close",
    { branch: "text", date: "date", expected: "rupees", counted: "rupees", difference: "rupees", cashier: "text" },
    async ({ db, scope }) => (await listCashCloses(db, scope, { limit: 2147483647 })).map(c => ({ branch: c.branchName, date: c.closeDate,
      expected: c.expectedPaise / 100, counted: c.countedPaise / 100, difference: (c.countedPaise - c.expectedPaise) / 100, cashier: c.closedByName }))),
  dataset("batches", "Scoped classes. Running means status is active. No date filter. Enrolled is the active student count.", "attendance.mark",
    { batch_id: "text", batch: "text", branch: "text", course: "text", status: "text", enrolled: "number", teachers: "text", capacity: "number" },
    async ({ db, scope }) => {
      const allowed = new Set((await workableBatches(db, scope)).map(b => b.id));
      return (await listBatches(db, scope, { includeInactive: true })).filter(b => allowed.has(b.id)).map(b => ({
        batch_id: b.id, batch: b.name, branch: b.branchName, course: b.programmeName, status: status(b.active),
        enrolled: b.enrolled, teachers: b.teachers.map(t => t.name).join(", ") || null, capacity: b.capacity,
      }));
    }),
  dataset("courses", "Courses and subjects in the centre catalogue.", "programmes.view", { course: "text", status: "text", subjects: "text" },
    async ({ db, scope }) => (await listProgrammes(db, scope, { includeInactive: true })).map(p => ({ course: p.name, status: status(p.active), subjects: p.subjects.map(s => s.name).join(", ") || null }))),
];
