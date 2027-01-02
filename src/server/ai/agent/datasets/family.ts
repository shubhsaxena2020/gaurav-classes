import { and, eq, inArray } from "drizzle-orm";
import { batches, enrolments, storeProducts } from "@/db/schema";
import { AuthzError } from "@/lib/errors";
import { todayIST } from "@/lib/money";
import { isUuid, viewerContext } from "../../../access";
import { noticeBoard } from "../../../announcements";
import { studentLibraries } from "../../../content";
import { overduePaiseFor } from "../../../fees";
import { feeView } from "../../../family";
import { familyScopeOf, studentStatement } from "../../../ledger";
import { purchases } from "../../../store-bills";
import { myNotes, sharedNotes } from "../../../notes";
import { familyRemarks } from "../../../remarks";
import { assertBranch } from "../../../scope";
import { listSlotsForBatches, WEEKDAYS } from "../../../timetable";
import { studentTests } from "../../../tests";
import type { ToolCtx } from "../tools";
import { movements } from "./records";
import { dataset, pages } from "./base";
import { requestFields, requests } from "./centre";
import { accuracy, weakTopics, attendance, classes, classTypes, results, scores, slot, submissions, topics, weekly } from "./learning";
import { topicAccuracy } from "./scores";

export async function viewer(ctx: ToolCtx) {
  const { db, scope, child, now } = ctx;
  if (scope.role === "parent" && child && !isUuid(child)) throw new AuthzError();
  const s = await viewerContext(db, { id: scope.userId, role: scope.role }, child);
  if (!s || (scope.role === "parent" && child && s.studentId !== child)) throw new AuthzError();
  assertBranch(scope, s.branchId);
  if ((await studentTests(db, s, now)).some(t => t.state === "in_progress")) throw new AuthzError("Finish the test before using the assistant.");
  return s;
}

export const familyDatasets = [
  dataset("identity","Name and current batches of the selected learner only.","progress.view",{student:"text",batches:"text"},async ctx=>{
    const child=await viewer(ctx);
    const rows=await ctx.db.select({name:batches.name}).from(batches)
      .where(and(eq(batches.branchId,child.branchId),inArray(batches.id,child.batchIds))).orderBy(batches.name);
    return [{student:child.name,batches:rows.map(r=>r.name).join(", ") || null}];
  }),
  dataset("enrolments","Current batches and dates joined.","progress.view",{batch:"text",date:"date"},async ctx=>{
    const child=await viewer(ctx);
    return ctx.db.select({batch:batches.name,date:enrolments.joinedOn}).from(enrolments)
      .innerJoin(batches,eq(batches.id,enrolments.batchId)).where(and(eq(enrolments.studentId,child.studentId),
        eq(enrolments.status,"active"),eq(enrolments.branchId,child.branchId),inArray(batches.id,child.batchIds)));
  }),
  dataset("timetable","Your regular weekly classes by weekday, subject and duration.","timetable.view",weekly,async ctx=>{
    const child=await viewer(ctx);
    return (await listSlotsForBatches(ctx.db,child.batchIds)).map(s=>({...slot(s),weekday:WEEKDAYS[s.weekday-1]}));
  }),
  dataset("statement","Statement across current and former batches, with discounts, taxes, refunds and the running balance after each entry.","statement.view",
    {date:"date",batch:"text",kind:"text",description:"text",receipt:"text",debit:"rupees",credit:"rupees",running_balance:"rupees"},async ctx=>{
      const child=await viewer(ctx);
      const account=await studentStatement(ctx.db,familyScopeOf(child,ctx.scope.userId),child.studentId,todayIST(ctx.now));
      return (account?.lines??[]).map(l=>({date:l.date,batch:l.batchName,kind:l.kind,description:l.label,receipt:l.receipt||null,
        debit:l.debitPaise/100,credit:l.creditPaise/100,running_balance:l.balancePaise/100}));
    }),
  dataset("instalments","Original scheduled dates and amounts, including paid and future instalments.","statement.view",
    {batch:"text",date:"date",instalment:"number",amount:"rupees",paid:"rupees",balance:"rupees",status:"text"},async ctx=>{
      const view=await feeView(ctx.db,await viewer(ctx),ctx.scope.userId,todayIST(ctx.now));
      return view.ledgers.flatMap(l=>l.instalments.map(i=>({batch:l.batchName,date:i.dueOn,instalment:i.seq,
        amount:i.amountPaise/100,paid:i.paidPaise/100,balance:(i.amountPaise-i.paidPaise)/100,status:i.status})));
    }),
  dataset("tests","Scheduled tests with time limits in minutes. Marks are only in released results.","learn.view",
    {test:"text",batch:"text",date:"date",ends:"date",duration_minutes:"number",questions:"number",status:"text"},
    async ctx=>(await studentTests(ctx.db,await viewer(ctx),ctx.now)).map(t=>({test:t.title,batch:t.batchName,date:todayIST(t.startsAt),
      ends:todayIST(t.endsAt),duration_minutes:t.durationMin,questions:t.questions,status:t.state}))),
  dataset("study_material","Published lessons, notes and your progress.","learn.view",
    {batch:"text",chapter:"text",subject:"text",type:"text",title:"text",seconds:"number",status:"text",last_opened:"date"},async ctx=>{
      const child=await viewer(ctx);
      return (await studentLibraries(ctx.db,ctx.scope.userId,child,child.batchIds,ctx.now)).flatMap(l=>l.chapters.flatMap(c=>
        c.items.map(i=>({batch:l.batch.name,chapter:c.title,subject:c.subject,type:i.type,title:i.title,seconds:i.seconds,
          status:i.completed?"completed":i.lastOpened?"started":"unopened",last_opened:i.lastOpened?todayIST(i.lastOpened):null}))));
    }),
  dataset("products","Active products at your centre.","store.family",{product:"text",kind:"text",price:"rupees",mrp:"rupees",stock:"number"},
    async ctx=>{
      const child=await viewer(ctx),p=storeProducts;
      return (await ctx.db.select({product:p.name,kind:p.kind,price:p.price,mrp:p.mrp,stock:p.stock}).from(p)
        .where(and(eq(p.branchId,child.branchId),eq(p.active,true)))).map(r=>({...r,price:r.price/100,mrp:r.mrp/100}));
    }),
  dataset("orders","Your latest 50 shop orders.","store.family",{order:"text",date:"date",total:"rupees",mode:"text",status:"text"},
    async ctx=>(await purchases(ctx.db,await viewer(ctx))).mine.map(o=>({order:o.number,date:todayIST(o.createdAt),total:o.total/100,mode:o.mode,status:o.status}))),
  dataset("bills","Your latest 50 shop bills.","store.family",{bill:"text",date:"date",total:"rupees",paid:"rupees",balance:"rupees",status:"text"},
    async ctx=>(await purchases(ctx.db,await viewer(ctx))).issued.map(b=>({bill:b.number,date:b.issuedOn,total:b.total/100,
      paid:b.paid/100,balance:(b.total-b.paid)/100,status:b.reversedOn?"reversed":"issued"}))),
  dataset("attendance", "Your counted lessons by date. For days missed filter absent > 0 and select date. Use absent_dates for distinct dates.", "progress.view",
    { batch: "text", date: "date", status: "text", classes: "number", present: "number", late: "number", absent: "number", leave: "number", medical: "number", percent: "percent" },
    async (ctx, range) => attendance(ctx, range, await viewer(ctx))),
  dataset("results", "Your released results by closing date, with duration in minutes, question count, right, wrong and blank answers.", "progress.view", scores, async (ctx, range) => results(ctx, false, await viewer(ctx), range)),
  dataset("topic_accuracy", weakTopics, "progress.view", accuracy, async (ctx, range) => topicAccuracy(ctx, range, await viewer(ctx))),
  dataset("topics", "Your released topic marks.", "progress.view", topics, async (ctx, range) => results(ctx, true, await viewer(ctx), range)),
  dataset("fees", "Total is the course fee before payments. Paid is received less refunds. Balance is still unpaid, including future dues. Late means overdue. Dates filter the next upcoming instalment.", "statement.view",
    { batch: "text", total: "rupees", paid: "rupees", balance: "rupees", overdue: "rupees", next_due: "date", overdue_since: "date" }, async ctx => {
      const view = await feeView(ctx.db, await viewer(ctx), ctx.scope.userId, todayIST(ctx.now));
      return view.ledgers.map(l => ({ batch: l.batchName, total: l.totalFeePaise / 100, paid: l.netPaidPaise / 100, balance: l.balancePaise / 100,
        overdue: overduePaiseFor(l.instalments) / 100, overdue_since:l.instalments.find(i=>i.status==="overdue")?.dueOn ?? null,
        next_due: l.instalments.find(i => i.status !== "paid" && i.status !== "overdue")?.dueOn ?? null }));
    }),
  dataset("payments", "Each payment and refund on the linked learner's active fee accounts, by receipt, date and mode. Use fees for the remaining balance.", "statement.view",
    { batch:"text", receipt:"text", date:"date", mode:"text", kind:"text", received:"rupees", refunded:"rupees", net:"rupees" }, async (ctx, range) => {
      const child = await viewer(ctx);
      return (await movements(ctx, child.studentId, range, true))
        .map(({batch,receipt,date,mode,kind,received,refunded,net}) => ({batch,receipt,date,mode,kind,received,refunded,net}));
    }),
  dataset("homework", "Assignments only. Read instructions verbatim for details and times. Assigned time is not a deadline. Only report missing instructions when the field says so.", "homework.view",
    { title: "text", instructions: "text", assigned_at_ist: "text", due_date: "date", accepting:"text", status: "text", batch: "text", subject: "text", submitted: "date" },
    async ctx => (await submissions(ctx, await viewer(ctx))).map(r => ({
      title: r.homework, instructions: r.instructions?.trim() || "No instructions were written.", assigned_at_ist: r.assigned_at_ist,
      due_date: r.date, accepting:r.accepting, status: r.status, batch: r.batch, subject: r.subject, submitted: r.submitted,
    }))),
  dataset("teacher_feedback", "Quote only the recorded comment verbatim. Never infer a teacher remark from marks. Separate from assignments and notes.", "progress.view",
    { date: "date", teacher: "text", comment: "text" }, async ctx =>
      (await familyRemarks(ctx.db, await viewer(ctx), ctx.scope.role === "parent" ? "parent" : "student", "all"))
        .map(r => ({ date: todayIST(r.createdAt), teacher: r.teacherName, comment: r.body }))),
  dataset("classes", "Your classes with timetable changes. Defaults to 30 days either side of today.", "timetable.view", classTypes, async (ctx, range) => classes(ctx, range, await viewer(ctx))),
  dataset("shared_notes","Approved notes from classmates.","learn.view",{title:"text",batch:"text",date:"date",author:"text"},
    async ctx=>(await sharedNotes(ctx.db,await viewer(ctx))).map(n=>({title:n.title,batch:n.batchName,date:todayIST(n.createdAt),author:n.by}))),
  dataset("study_plans","Your saved plans and practice sets.","study.save",{title:"text",item:"text",details:"text"},
    async ctx=>(await (await import("../study")).shelf(ctx.db,ctx.scope,await viewer(ctx)))
      .flatMap(p=>p.lines.map(l=>({title:p.title,item:l.label,details:l.value})))),
  dataset("private_notes", "Only private files uploaded by the learner.", "learn.view",
    { title: "text", batch: "text", date: "date" }, async ctx =>
      (await myNotes(ctx.db, await viewer(ctx))).filter(n => n.status === "private")
        .map(n => ({ title: n.title, batch: n.batchName, date: todayIST(n.createdAt) }))),
  dataset("notes", "Class materials and your non-private uploads.", "learn.view", { title: "text", batch: "text", status: "text" }, async ctx => {
    const s = await viewer(ctx);
    const own = await myNotes(ctx.db, s);
    const libs = await studentLibraries(ctx.db, ctx.scope.userId, s, s.batchIds, ctx.now);
    return [...own.filter(n => n.status !== "private").map(n => ({ title: n.title, batch: n.batchName, status: n.status })),
      ...libs.flatMap(l => l.chapters.flatMap(c => c.items.filter(i => i.type === "notes").map(i => ({ title: i.title, batch: l.batch.name, status: "published" }))))];
  }),
  dataset("notices", "Current and archived notices for your account.", "notices.view",
    { date: "date", title: "text", body: "text", category: "text", status: "text", seen: "text" }, async ctx => {
      const s = await viewer(ctx);
      const role = ctx.scope.role === "parent" ? "parent" : "student";
      const list = [];
      for (const archive of [false, true]) list.push(...await pages(cursor => noticeBoard(ctx.db, s, { userId: ctx.scope.userId, role }, { cursor, archive })));
      return list.map(n => ({ date: todayIST(n.createdAt), title: n.title, body: n.body, category: n.category,
        status: n.expired ? "expired" : "current", seen: n.read ? "yes" : "no" }));
    }),
  dataset("requests", "Requests you made for this student.", "requests.make", requestFields, async ctx => requests(ctx, await viewer(ctx))),
];
