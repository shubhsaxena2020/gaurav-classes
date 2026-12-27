import { and, eq, inArray, isNull } from "drizzle-orm";
import { batches, branches, expenses, offlineMarks, enrolments, feeInstalments, payments, refunds, students } from "@/db/schema";
import { todayIST } from "@/lib/money";
import { listBatches, listProgrammes } from "../../../academic";
import { workableBatches } from "../../../access";
import { reviewQueue } from "../../../notes";
import { listInbox } from "../../../notifications";
import { listFeePlans, allocateInstalments, overduePaiseFor, listCashCloses, pagePayments } from "../../../fees";
import { branchCond } from "../../../scope";
import { listEnrolments, listStudents, pageStudents } from "../../../students";
import type { ToolCtx } from "../tools";
import { dataset, pages, status } from "./base";

const member = { student_id: "text", student: "text", batch: "text", branch: "text", enrolment_id: "text" } as const;
const feeColumns = { ...member, total: "rupees", paid: "rupees", balance: "rupees", overdue: "rupees", next_due: "date", overdue_since: "date" } as const;
const instalmentColumns = { ...member, date: "date", instalment: "number", amount: "rupees", paid: "rupees", balance: "rupees", status: "text" } as const;

// Receipts and refunds are separate events. A later refund changes collections on the refund date only.
export async function movements({ db, scope }: ToolCtx, studentId?: string) {
  const receipts = await pages(cursor => pagePayments(db, scope, { cursor, size: 50, studentId }));
  const returns = await db.select({ r: refunds }).from(refunds).innerJoin(payments, eq(payments.id, refunds.paymentId))
    .where(and(branchCond(scope, refunds.branchId), branchCond(scope, payments.branchId), studentId ? eq(payments.studentId, studentId) : undefined));
  const byId = new Map(receipts.map(p => [p.id, p]));
  const identity = (p: typeof receipts[number]) => ({ student_id: p.studentId, student: p.studentName, batch: p.batchName,
    branch: p.branchName, enrolment_id: p.enrolmentId, receipt: p.receiptLabel });
  return [
    ...receipts.map(p => ({ ...identity(p), date: p.receivedOn, kind: "payment", mode: p.mode, received: p.amountPaise / 100, refunded: 0, net: p.amountPaise / 100, cashier: p.receivedByName })),
    ...returns.flatMap(({ r }) => {
      const p = byId.get(r.paymentId);
      return p ? [{ ...identity(p), date: r.refundedOn, kind: "refund", mode: r.mode, received: 0, refunded: r.amountPaise / 100, net: -r.amountPaise / 100, cashier: r.refundedByName }] : [];
    }),
  ];
}

export async function balances(ctx: ToolCtx, studentId?: string, transactions?: Awaited<ReturnType<typeof movements>>) {
  const { db, scope, now } = ctx;
  const all = await listEnrolments(db, scope, { studentId, status: "active" });
  const paid = new Map<string, number>();
  for (const p of transactions ?? await movements(ctx, studentId)) paid.set(p.enrolment_id, (paid.get(p.enrolment_id) ?? 0) + Math.round(p.net * 100));
  const schedule = await db.select({ i: feeInstalments }).from(feeInstalments).innerJoin(enrolments, eq(enrolments.id, feeInstalments.enrolmentId))
    .where(and(branchCond(scope, enrolments.branchId), eq(enrolments.status, "active"), studentId ? eq(enrolments.studentId, studentId) : undefined));
  const byId = Map.groupBy(schedule.map(r => r.i), i => i.enrolmentId);
  const today = todayIST(now);
  return all.map(e => {
    const net = paid.get(e.id) ?? 0;
    const items = allocateInstalments(byId.get(e.id) ?? [], net, today);
    const overdue = overduePaiseFor(items);
    const person = { student_id: e.studentId, student: e.studentName, batch: e.batchName, branch: e.branchName, enrolment_id: e.id };
    return {
      fee: { ...person, total: e.totalFeePaise / 100, paid: net / 100, balance: (e.totalFeePaise - net) / 100, overdue: overdue / 100, overdue_since: items.find(i=>i.status==="overdue")?.dueOn ?? null, next_due: items.find(i => i.status !== "paid" && i.status !== "overdue")?.dueOn ?? null },
      instalments: items.map(i => ({ ...person, date: i.dueOn, instalment: i.seq, amount: i.amountPaise / 100, paid: i.paidPaise / 100, balance: (i.amountPaise - i.paidPaise) / 100, status: i.status })),
    };
  });
}

async function allStudents({db,scope}: ToolCtx) {
  const first = await listStudents(db,scope,{limit:1000,includeInactive:true});
  return first.length < 1000 ? first : pages(cursor => pageStudents(db,scope,{cursor,size:50,includeInactive:true}));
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
  dataset("inbox", "Notices received by your staff login.", "inbox.view",
    { title:"text", kind:"text", date:"date", status:"text" },
    async ({db,scope})=>(await pages(cursor=>listInbox(db,scope.userId,{cursor,size:100}))).map(n=>({
      title:n.title,kind:n.kind,date:todayIST(n.createdAt),status:n.read?"read":"unread"}))),
  dataset("students", "One student, including inactive. Filter status for active only. Date added in India.", "progress.view",
    { student_id: "text", student: "text", branch: "text", class: "text", school: "text", status: "text", date: "date", batches: "text", enrolled: "number" }, async ctx => {
      const { db, scope } = ctx;
      const membership = Map.groupBy((await roster(ctx)).filter(e => e.status === "active"), e => e.studentId);
      const rows = scope.role === "teacher"
        ? await db.select({ id: students.id, name: students.name, className: students.className, active: students.active, createdAt: students.createdAt })
          .from(students).where(and(branchCond(scope, students.branchId), isNull(students.deletedAt), inArray(students.id, [...membership.keys()])))
          .then(rs => rs.map(r => ({ ...r, school: "", branchName: membership.get(r.id)![0].branchName })))
        : await allStudents(ctx);
      return rows.map(s => ({ student_id: s.id, student: s.name, branch: s.branchName, class: s.className || null, school: s.school || null,
        status: status(s.active), date: todayIST(s.createdAt), batches: membership.get(s.id)?.map(e => e.batchName).join(", ") || null, enrolled: membership.get(s.id)?.length ?? 0 }));
    }),
  dataset("enrolments", "One student per batch, by joining date. Teachers see active memberships only.", "attendance.mark",
    { ...member, batch_id: "text", course: "text", date: "date", status: "text" }, async (ctx, range) => (await roster(ctx, range.studentIds?.[0])).map(e => ({
      student_id: e.studentId, student: e.studentName, batch: e.batchName, batch_id: e.batchId, branch: e.branchName,
      enrolment_id: e.id, course: e.programmeName, date: e.joinedOn, status: e.status,
    }))),
  dataset("fees", "Current active enrolments. Paid is net of refunds. Count distinct student_id for people. Owing or pending means balance, including future instalments. Late, overdue or crossed the date means overdue only. Dates filter next due.", "fees.view", feeColumns,
    async ctx => (await balances(ctx)).map(r => r.fee)),
  dataset("instalments", "Active fee instalments by due date. Overdue starts the next day.", "fees.view", instalmentColumns,
    async ctx => (await balances(ctx)).flatMap(r => r.instalments)),
  dataset("payments", "Fee receipts and fee refunds by transaction day. Sum net for fee collections after refunds. Filter kind payment for receipts.", "fees.view",
    { ...member, receipt: "text", date: "date", kind: "text", mode: "text", received: "rupees", refunded: "rupees", net: "rupees", cashier: "text" },
    ctx => movements(ctx)),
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
