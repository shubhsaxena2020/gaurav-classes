import { and, eq, inArray } from "drizzle-orm";
import { batches } from "@/db/schema";
import { AuthzError } from "@/lib/errors";
import { todayIST } from "@/lib/money";
import { isUuid, viewerContext } from "../../../access";
import { noticeBoard } from "../../../announcements";
import { studentLibraries } from "../../../content";
import { overduePaiseFor } from "../../../fees";
import { feeView } from "../../../family";
import { myNotes } from "../../../notes";
import { familyRemarks } from "../../../remarks";
import { assertBranch } from "../../../scope";
import { studentTests } from "../../../tests";
import type { ToolCtx } from "../tools";
import { movements } from "./records";
import { dataset, pages } from "./base";
import { requestFields, requests } from "./centre";
import { attendance, classes, classTypes, results, scores, submissions, topics } from "./learning";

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
  dataset("attendance", "Your counted lessons by date. For days missed filter absent > 0 and select date. Use absent_dates for distinct dates.", "progress.view",
    { batch: "text", date: "date", status: "text", classes: "number", present: "number", late: "number", absent: "number", leave: "number", medical: "number", percent: "percent" },
    async (ctx, range) => attendance(ctx, range, await viewer(ctx))),
  dataset("results", "Your released results and ranks by test end date.", "progress.view", scores, async (ctx, range) => results(ctx, false, await viewer(ctx), range)),
  dataset("topics", "Your released topic marks.", "progress.view", topics, async (ctx, range) => results(ctx, true, await viewer(ctx), range)),
  dataset("fees", "Total is the course fee before payments. Paid is received less refunds. Balance is still unpaid, including future dues. Late means overdue. Dates filter the next upcoming instalment.", "statement.view",
    { batch: "text", total: "rupees", paid: "rupees", balance: "rupees", overdue: "rupees", next_due: "date", overdue_since: "date" }, async ctx => {
      const view = await feeView(ctx.db, await viewer(ctx), ctx.scope.userId, todayIST(ctx.now));
      return view.ledgers.map(l => ({ batch: l.batchName, total: l.totalFeePaise / 100, paid: l.netPaidPaise / 100, balance: l.balancePaise / 100,
        overdue: overduePaiseFor(l.instalments) / 100, overdue_since:l.instalments.find(i=>i.status==="overdue")?.dueOn ?? null,
        next_due: l.instalments.find(i => i.status !== "paid" && i.status !== "overdue")?.dueOn ?? null }));
    }),
  dataset("payments", "Each payment and refund on the linked learner's active fee accounts, by date and mode. Use fees for the remaining balance.", "statement.view",
    { batch:"text", date:"date", mode:"text", kind:"text", received:"rupees", refunded:"rupees", net:"rupees" }, async (ctx, range) => {
      const child = await viewer(ctx);
      const view = await feeView(ctx.db, child, ctx.scope.userId, todayIST(ctx.now));
      const accounts = new Set(view.ledgers.map(l => l.enrolmentId));
      return (await movements(ctx, child.studentId, range)).filter(r => accounts.has(r.enrolment_id))
        .map(({batch,date,mode,kind,received,refunded,net}) => ({batch,date,mode,kind,received,refunded,net}));
    }),
  dataset("homework", "Assignments only. Read instructions verbatim for details and times. Assigned time is not a deadline. Only report missing instructions when the field says so.", "homework.view",
    { title: "text", instructions: "text", assigned_at_ist: "text", due_date: "date", status: "text", batch: "text", subject: "text", submitted: "date" },
    async ctx => (await submissions(ctx, await viewer(ctx))).map(r => ({
      title: r.homework, instructions: r.instructions?.trim() || "No instructions were written.", assigned_at_ist: r.assigned_at_ist,
      due_date: r.date, status: r.status, batch: r.batch, subject: r.subject, submitted: r.submitted,
    }))),
  dataset("teacher_feedback", "Quote only the recorded comment verbatim. Never infer a teacher remark from marks. Separate from assignments and notes.", "progress.view",
    { date: "date", teacher: "text", comment: "text" }, async ctx =>
      (await familyRemarks(ctx.db, await viewer(ctx), ctx.scope.role === "parent" ? "parent" : "student", "all"))
        .map(r => ({ date: todayIST(r.createdAt), teacher: r.teacherName, comment: r.body }))),
  dataset("classes", "Your classes with timetable changes. Defaults to 30 days either side of today.", "timetable.view", classTypes, async (ctx, range) => classes(ctx, range, await viewer(ctx))),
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
