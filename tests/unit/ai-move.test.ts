import { expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { createTestDb } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { attendanceSheets, attendanceExceptions, timetableOccurrences, batches, feeInstalments, payments } from "@/db/schema";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { confirmPending, createPending } from "@/server/ai/agent/pending";
import { toolByName } from "@/server/ai/agent/tools";
import { duesSummary, enrolmentFees, recordPayment } from "@/server/fees";
import { listEnrolments, moveEnrolment } from "@/server/students";
import { getSheet, monthlyReport, recentMarks, rebuildMonthly } from "@/server/attendance";
import { attendanceSeries } from "@/server/analytics";
import { attendanceTrend } from "@/server/dashboards";
import { attendanceReport } from "@/server/reports";
import { centreNow } from "@/server/live-dashboard";
import { correctableClasses } from "@/server/requests";
import { feedbackDue, submitFeedback } from "@/server/feedback";
import { viewerContext } from "@/server/access";
import { classHistory } from "@/server/ai/agent/datasets/teaching";
import { attendance } from "@/server/ai/agent/datasets/learning";
import { todayIST, addDays } from "@/lib/money";

it("moves three accounts intact, keeps old attendance and accepts the next paisa", async () => {
  const db = await createTestDb("multi");
  const scope = makeScope((await loadAuthedUser(db, ids.owner))!);
  await setSwitch(db, scope, ids.geeta, "assistant", true);
  const ctx = { db, scope, now: new Date(), ip: "", userText: "Move these three students" };
  const from = ids.batchGnMaths10, to = ids.batchGnScience12;
  const rows = (await listEnrolments(db, scope, { batchId: from, status: "active" })).slice(0,3);
  expect(rows).toHaveLength(3);
  const keys = rows.map(r => r.id);
  const today=todayIST(), week=addDays(today,-7);
  const lessons = await db.insert(timetableOccurrences).values([from,from,to].map((batchId,i)=>({
    batchId,branchId:ids.geeta,date:i===0?week:today,teacherId:ids.teacherMath,subject:"Transfer check",
    startMin:420+i*60,endMin:480+i*60,status:"completed" as const,
  }))).returning();
  const sheets=await db.insert(attendanceSheets).values(lessons.map(o=>({
    batchId:o.batchId,branchId:o.branchId,sheetDate:o.date,occurrenceId:o.id,rosterSize:o.batchId===from?3:1,
  }))).returning();
  await db.insert(attendanceExceptions).values({sheetId:sheets[0].id,studentId:ids.stuDemo,code:"absent"});
  const month=today.slice(0,7);
  const rebuild=async()=>{for(const batch of [from,to]) for(const m of new Set([week.slice(0,7),month])) await rebuildMonthly(db,batch,m);};
  await rebuild();
  const snapshot = async () => ({
    total: await duesSummary(db, scope),
    accounts: (await enrolmentFees(db, scope, keys)).map(f => [f.enrolmentId,f.paidPaise,f.refundedPaise,f.balancePaise,f.status]),
    receipts: await db.select().from(payments).where(inArray(payments.enrolmentId, keys)).orderBy(payments.id),
    schedule: await db.select().from(feeInstalments).where(inArray(feeInstalments.enrolmentId, keys)).orderBy(feeInstalments.id),
    marks: await recentMarks(db, ids.stuDemo),
    analytics: await attendanceSeries(db,scope,{range:30,today}),
    dashboard: await attendanceTrend(db,scope,today),
    report: await attendanceReport(db,scope,{month}),
    page: (await monthlyReport(db,scope,from,month)).rows,
    daily: await attendance(ctx,{from:week,to:today},undefined,false,ids.stuDemo),
    yearly: await attendance(ctx,{from:addDays(today,-364),to:today,summary:true},undefined,false,ids.stuDemo),
    classes: (await classHistory(ctx,ids.teacherMath)).filter(r=>r.subject==="Transfer check").sort((a,b)=>a.date.localeCompare(b.date)),
    live: (await centreNow(db,scope,new Date(today+"T06:00:00+05:30"))).classes.filter(c=>lessons.some(o=>o.id===c.id)).map(c=>c.present),
    correction: (await correctableClasses(db,(await viewerContext(db,{id:ids.student,role:"student"}))!)).filter(r=>sheets.some(sh=>sh.id===r.sheetId)),
    feedback: (await feedbackDue(db,(await viewerContext(db,{id:ids.student,role:"student"}))!)).map(f=>f.sheetId).sort(),
  });
  const before = await snapshot();
  expect(before.receipts.length).toBeGreaterThan(0);
  expect(before.schedule.length).toBeGreaterThan(0);
  expect(before.marks.length).toBeGreaterThan(0);
  const tool = toolByName("do_action")!;
  const preview = await tool.prepare(ctx,{action:"move_batch",values:rows.map(e=>({student:e.studentId,from,to}))});
  if (preview.kind !== "preview") throw Error(JSON.stringify(preview));
  for(const line of preview.preview.lines) expect(line.value).toMatch(/unpaid moves.*fee stays.*60,000/);
  const card = await createPending(db, scope, tool.name, preview.payload, preview.preview);
  const saved = await confirmPending(db,scope,card.actionId);
  expect(saved.ok,JSON.stringify(saved)).toBe(true);
  await rebuild();
  expect(await snapshot()).toEqual(before);
  expect(before.correction.map(r=>r.current)).toEqual(["present","absent"]);
  expect(before.feedback).toContain(sheets[1].id);
  for (const [i,o] of lessons.entries()) {
    const saved=await getSheet(db,scope,o.batchId,o.date,o.id);
    expect(saved.rows.find(r=>r.studentId===ids.stuDemo)?.status).toBe(["absent","present",undefined][i]);
  }
  const child=(await viewerContext(db,{id:ids.student,role:"student"}))!;
  await submitFeedback(db,child,{sheetId:sheets[1].id,rating:4});
  await expect(submitFeedback(db,child,{sheetId:sheets[2].id,rating:4})).rejects.toThrow();
  const moved = await enrolmentFees(db,scope,keys);
  expect(moved.every(f=>f.batchId===to)).toBe(true);
  await expect(moveEnrolment(db,scope,{id:keys[0],from,to})).rejects.toThrow(/changed/);
  await expect(moveEnrolment(db,{...scope,all:false,branchIds:[ids.kakadeo]}, {id:keys[0],from:to,to:from})).rejects.toThrow();
  const f = moved.find(f=>f.balancePaise>0)!;
  await recordPayment(db, scope, {enrolmentId:f.enrolmentId,amountPaise:1,mode:"cash"});
  expect((await duesSummary(db,scope)).balancePaise).toBe(before.total.balancePaise-1);
  await db.update(batches).set({capacity:1}).where(eq(batches.id,to));
  await moveEnrolment(db,scope,{id:keys[0],from:to,to:from});
  await expect(moveEnrolment(db,scope,{id:keys[0],from,to})).rejects.toThrow(/full/);
});
