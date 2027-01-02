import "@/server/ai/agent/actions";
import { beforeAll, expect, it } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { branchId, groups, owner, pilotAccounts, studentId, teachers } from "@/db/exam-config";
import { seedExam } from "@/db/seed-exam";
import { addDays, todayIST } from "@/lib/money";
import { execRows } from "@/server/attendance";
import { loadAuthedUser } from "@/server/auth-core";
import { studentResult } from "@/server/tests";
import { adminSummary, latestResults, branchComparison, duesTotalOnce } from "@/server/dashboards";
import { duesLabel, duesSummary, feeSummary, totalDues } from "@/server/fees";
import { attendanceReport, collectionsReport, testsReport } from "@/server/reports";
import { makeScope } from "@/server/scope";
import { dashboardDues } from "@/components/dashboards/context";
import { countStudents } from "@/server/stats";
import { listApprovalQueue } from "@/server/requests";
import { listRequests } from "@/server/admissions";
import { feeView, homeFees } from "@/server/family";
import { calendarPreview } from "@/server/ai/agent/calendar";
import { viewer } from "@/server/ai/agent/datasets/family";
import { examRows } from "@/server/ai/agent/datasets/scores";
import { reportDocument } from "@/server/ai/agent/documents/report";
import { grid } from "@/server/ai/agent/documents/spec";
import { refreshReport } from "@/server/ai/agent/reports";
import { toolsFor, type ToolCtx } from "@/server/ai/agent/tools";
import { WorkResults, type Cell } from "@/server/ai/agent/work";

const now = new Date(), today = todayIST(now), month = today.slice(0, 7), from = month + "-01";
let db: DB, ctx: ToolCtx;
async function as(id: string): Promise<ToolCtx> {
  return { db, now, scope: makeScope((await loadAuthedUser(db, id))!), results: new WorkResults(), ip: "" };
}
beforeAll(async () => {
  db = await createTestDb(false);
  await seedExam(db);
  ctx = await as(owner.id);
});

it("delivers a complete scoped report in one call and never exports a suggested name", async () => {
  for (const [i, delivery] of ["screen", "docx", "pdf", "docx"].entries()) {
    const actor = await as([owner, ...pilotAccounts.slice(2)][i].id);
    const tool = toolsFor(actor.scope.role).find(t => t.name === "person_report")!;
    expect(await tool.prepare(actor, { name: "Aditi Verma", delivery })).toMatchObject({ kind: "clarify" });
    const result = await tool.prepare(actor, { name: "Aditi Tiwari", delivery });
    expect(result).toMatchObject({ kind: "answer", summary: expect.any(String),
      card: delivery === "screen" ? { type: "report", title: "Aditi Tiwari" } : { type: "file", format: delivery } });
  }
});

it("withholds answer counts on a held paper, including grouped staff reads",async()=>{
  const teacher=await as(teachers[0].id), student=await as(pilotAccounts[3].id);
  const options=filter("test","Accuracy drill");
  const held=await calendarPreview(db,async tx=>{
    await tx.execute(sql`update tests set results_published_at=null where title like '%Accuracy drill%'`);
    const marks=await read("test_results",options,{...teacher,db:tx});
    const totals=await read("test_results",{...options,measures:[{fn:"sum",column:"wrong"}]},{...teacher,db:tx});
    const released=await read("results",options,{...student,db:tx});
    return {marks,totals,released};
  });
  expect(held.marks.rows.length).toBeGreaterThan(0);
  for(const r of held.marks.rows) expect(r).toMatchObject({correct:null,wrong:null,skipped:null});
  expect(held.totals.rows[0].sum_wrong).toBeNull();
  expect(held.released.rows).toHaveLength(0);
});

it("offers separate visible names for a mixed first and last name, never a report", async () => {
  for (const account of pilotAccounts) {
    const actor = await as(account.id);
    const tool = toolsFor(actor.scope.role).find(t => t.name === "person_report")!;
    const r = await tool.prepare(actor, tool.schema.parse({ name: "Aditi Verma", kind: "student" }));
    if (r.kind !== "clarify") throw Error(account.role);
    expect(r.question).toMatch(/no exact match/i);
    expect(r.options?.some(o => o.startsWith("Aditi Tiwari · student"))).toBe(true);
    if (["parent", "student"].includes(account.role)) expect(r.options).toHaveLength(1);
    else expect(r.options?.some(o => o.startsWith("Abhishek Verma · teacher"))).toBe(true);
    expect(actor.results!.all()).toEqual([]);
  }
});

it("keeps the latest receipt, discount and absence distinct from cumulative figures",async()=>{
  const parent = await as(pilotAccounts[4].id);
  const released = await call("person_report", { name: "Aditi Tiwari" }, parent);
  expect(released.model).toMatchObject({ highlights: { tests: [
    expect.objectContaining({ duration_minutes: 10, questions: 4 }),
    expect.objectContaining({ duration_minutes: 10, questions: 4 }),
  ] } });
  const desk=await as(pilotAccounts[1].id);
  const report=await call("person_report",{name:"Aditi Tiwari"},desk);
  expect(report.model).toMatchObject({highlights:{latest_receipt:{receipt:expect.stringMatching(/^GC-\d+$/),amount_rupees:1000,mode:"upi"},discount_rupees:0}});
  const teacher=await as(teachers[0].id);
  const absence=await read("attendance",{...filter("student","Aditi Tiwari"),period:"till_date"},teacher);
  const [own] = execRows<{ latest: string | null }>(await db.execute(sql`
    select max(h.sheet_date)::text latest from attendance_sheets h join attendance_exceptions x on x.sheet_id=h.id
    join students s on s.id=x.student_id where h.counts and x.code='absent' and s.name='Aditi Tiwari' and h.marked_by=${teacher.scope.userId}`));
  expect((await call("person_report",{name:"Aditi Tiwari"},teacher)).model)
    .toMatchObject({highlights:{latest_absence:absence.rows.filter(r=>r.absent).map(r=>r.date).sort().at(-1) ?? null,
      latest_absence_marked_by_you:own.latest}});
  expect(released.model).not.toHaveProperty("highlights.latest_absence_marked_by_you");
});

it("uses the assigned weekly slots, unit counts, assignment dates and instructions",async()=>{
  const teacher=await as(teachers[0].id);
  expect((await read("timetable",filter("weekday","Tuesday"),teacher)).rows).toHaveLength(3);
  const tuesday=addDays(today,(9-new Date(today).getUTCDay())%7);
  const dated=await call("timetable",{date:tuesday,days:1},teacher);
  expect(dated.model).toMatchObject({regular_lessons:3});
  expect((dated.model as {batch_count?:number}).batch_count).toBeUndefined();
  const units=(await read("syllabus",filter("batch","Railway NTPC"),teacher)).rows;
  expect((await read("syllabus",filter("subject","Railway NTPC","contains"),teacher)).rows).toEqual(units);
  expect(units.reduce((n,r)=>n+Number(r.covered)+Number(r.pending),0)).toBe(12);
  const tasks=(await read("homework",{filters:[...filter("batch","SSC Morning").filters,...filter("homework","Percentages revision").filters]},teacher)).rows;
  expect(tasks[0].date).toBeTruthy();
  expect((await read("homework",filter("homework","Ratios against"),teacher)).rows[0].instructions).toContain("lose time");
});

it("agrees on released response counts without sharing other pupils or held answers",async()=>{
  const teacher=await as(teachers[0].id);
  const hits=await read("test_results",filter("student","Aditi Tiwari"),teacher);
  const group=await read("test_results",{...filter("student","Aditi Tiwari"),measures:[{fn:"sum",column:"correct"}]},teacher);
  for(const a of pilotAccounts.slice(3)){
    const actor=await as(a.id);
    const child=await viewer(actor);
    const expected=execRows(await db.execute(sql`select t.title test,a.correct,a.wrong,a.skipped from attempts a join tests t on t.id=a.test_id
      where a.student_id=${child.studentId} and a.submitted_at is not null and t.results_published_at is not null and t.ends_at<=${now.toISOString()}`));
    const fields=["test","correct","wrong","skipped"];
    const results=await read("results",{columns:fields,ref:"none"},actor);
    expect(results.rows).toHaveLength(2);
    expect(results.rows).toEqual(expect.arrayContaining(expected));
    for(const row of results.rows) expect(hits.rows).toContainEqual(expect.objectContaining(row));
    expect(group.rows[0].sum_correct).toBe(results.rows.reduce((n,r)=>n+Number(r.correct),0));
    const plan=await read("timetable",filter("weekday","Friday"),actor);
    expect(plan.rows[0].duration_minutes).toBeGreaterThan(0);
    expect((await read("timetable",filter("weekday","Thursday"),actor)).rows[0].subject).toBeTruthy();
    expect((await read("enrolments",{},actor)).rows[0].date).toBeTruthy();
    if(a.role==="student") expect((await read("tests",filter("test","Timed practice"),actor)).rows[0].duration_minutes).toBeGreaterThan(0);
    expect((await read("homework",filter("title","Ratios against"),actor)).rows[0].instructions).toContain("lose time");
    const schedule=await read("instalments",{},actor);
    const report=await call("person_report",{name:"Aditi Tiwari"},actor);
    expect(report.model).toMatchObject({highlights:{original_schedule:schedule.rows.map(({date,amount})=>({date,amount}))}});
    const money=await read("payments",{measures:[{fn:"sum",column:"net"}]},actor);
    expect(money.title).toContain(a.role==="student"?"Your fee":"Your child's fee");
    expect(money.columns[0].label).toBe("Paid after refunds");
  }
});
async function call(name: string, args: object, actor = ctx) {
  const tool = toolsFor(actor.scope.role).find(t => t.name === name)!;
  const response = await tool.prepare(actor, tool.schema.parse(args));
  if (response.kind !== "answer") throw Error(JSON.stringify(response));
  return response;
}
async function read(dataset: string, opts: object = {}, actor = ctx) {
  const r = await call("query_data", { dataset, ...opts }, actor);
  return actor.results!.get((r.model as { ref: string }).ref)!;
}
const filter = (column: string, value: Cell, op = "is") => ({ filters: [{ column, op, value }] });
const money = (col: string) => ({ measures: [{ column: col, fn: "sum" }] });
async function check(dataset: string, opts: object, independent: SQL) {
  const result = await read(dataset, opts);
  const sqlRows = execRows<Record<string, unknown>>(await db.execute(independent));
  const rows = sqlRows.map(r => Object.fromEntries(Object.entries(r).map(([key, v]) => [key, v == null || isNaN(Number(v)) ? v : Number(v)])));
  expect(result.rows, dataset + JSON.stringify(opts)).toEqual(rows);
}
const feeSQL = sql`with amounts as (
  select e.*, coalesce((select sum(amount_paise) from payments where enrolment_id=e.id),0)
    -coalesce((select sum(amount_paise) from refunds where enrolment_id=e.id),0) paid,
    coalesce((select sum(amount_paise) from fee_instalments where enrolment_id=e.id and due_on<${today}),0) due
  from enrolments e where e.status='active')`;

// Each row asks a different question. Only these fixed test statements run as SQL.
const counts: [string, object, SQL][] = [
  ["students", {}, sql`select count(*) from students where deleted_at is null`],
  ["students", filter("status", "active"), sql`select count(*) from students where active and deleted_at is null`],
  ["students", filter("student", " adITi  "), sql`select count(*) from students where name ilike 'Aditi %'`],
  ["enrolments", {}, sql`select count(*) from enrolments`],
  ["enrolments", filter("status", "active"), sql`select count(*) from enrolments where status='active'`],
  ["fees", filter("overdue", 0, "gt"), sql`${feeSQL} select count(*) from amounts where due>paid`],
  ["fees", filter("balance", 0, "gt"), sql`${feeSQL} select count(*) from amounts where total_fee_paise>paid`],
  ["fees", filter("balance", 0), sql`${feeSQL} select count(*) from amounts where total_fee_paise=paid`],
  ["payments", filter("kind", "refund"), sql`select count(*) from refunds`],
  ["payments", filter("kind", "payment"), sql`select count(*) from payments`],
  ["payments", { from: today, to: today }, sql`select (select count(*) from payments where received_on=${today})+(select count(*) from refunds where refunded_on=${today}) as count`],
  ["instalments", { to: addDays(today, -1) }, sql`select count(*) from fee_instalments where due_on<${today}`],
  ["instalments", { from: today }, sql`select count(*) from fee_instalments where due_on>=${today}`],
  ["batches", {}, sql`select count(*) from batches where deleted_at is null`],
  ["courses", {}, sql`select count(*) from programmes where deleted_at is null`],
  ["teachers", {}, sql`select count(*) from users where role='teacher' and deleted_at is null`],
  ["staff", {}, sql`select count(*) from users where role in ('teacher','branch_admin') and deleted_at is null`],
  ["parents", {}, sql`select count(*) from parent_links`],
  ["enquiries", {}, sql`select count(*) from registration_requests`],
  ["requests", {}, sql`select count(*) from service_requests`],
  ["remarks", {}, sql`select count(*) from teacher_remarks where deleted_at is null`],
  ["tests", {}, sql`select count(*) from tests where deleted_at is null`],
  ["tests", { from: addDays(today,-5), to: addDays(today,-5) }, sql`select count(*) from tests where (ends_at at time zone 'Asia/Kolkata')::date=${addDays(today,-5)}`],
  ["test_results", {}, sql`select count(*) from attempts where submitted_at is not null`],
  ["timetable", {}, sql`select count(*) from timetable_slots where deleted_at is null`],
  ["homework", {}, sql`select count(*) from homework where deleted_at is null`],
  ["submissions", filter("status", "done"), sql`select count(*) from homework_done`],
  ["study_material", {}, sql`select count(*) from content_items where deleted_at is null`],
  ["live_classes", {}, sql`select count(*) from live_classes`],
  ["announcements", {}, sql`select count(*) from announcements where deleted_at is null`],
  ["products", {}, sql`select count(*) from store_products`],
  ["orders", {}, sql`select count(*) from store_orders`],
  ["bills", {}, sql`select count(*) from store_bills`],
  ["closures", {}, sql`select count(*) from closures`],
  ["cash_close", {}, sql`select count(*) from cash_closes`],
];
it.each(counts)("counts %s with %j against SQL", async (ds, opts, q) => {
  await check(ds, { ...opts, measures: [{ column: "*", fn: "count" }] }, q);
});
const figures: [string, object, SQL][] = [
  ["fees", money("total"), sql`${feeSQL} select sum(total_fee_paise)/100.0 sum_total from amounts`],
  ["fees", money("paid"), sql`${feeSQL} select sum(paid)/100.0 sum_paid from amounts`],
  ["fees", money("balance"), sql`${feeSQL} select sum(total_fee_paise-paid)/100.0 sum_balance from amounts`],
  ["fees", money("overdue"), sql`${feeSQL} select sum(greatest(0,due-paid))/100.0 sum_overdue from amounts`],
  ["payments", money("received"), sql`select sum(amount_paise)/100.0 sum_received from payments`],
  ["payments", money("refunded"), sql`select sum(amount_paise)/100.0 sum_refunded from refunds`],
  ["payments", { ...money("net"), from: addDays(today,-5), to: addDays(today,-5) },
    sql`select (coalesce((select sum(amount_paise) from payments where received_on=${addDays(today,-5)}),0)-(select sum(amount_paise) from refunds where refunded_on=${addDays(today,-5)}))/100.0 sum_net`],
  ["payments", { ...money("net"), group_by: ["mode"], sort: { column: "mode" } },
    sql`select mode, sum(amount)/100.0 sum_net from (select mode, amount_paise amount from payments union all select mode,-amount_paise from refunds) p group by mode order by mode::text`],
  ["payments", { ...money("received"), group_by: [{ column: "date", period: "month" }, "mode"], sort: [{ column: "date" }, { column: "mode" }], ...filter("kind", "payment") },
    sql`select to_char(received_on,'YYYY-MM') date,mode,sum(amount_paise)/100.0 sum_received from payments group by 1,2 order by 1,mode::text`],
  ["payments", { ...money("received"), group_by: [{ column: "date", period: "week" }], sort: { column: "date" }, ...filter("kind", "payment") },
    sql`select date_trunc('week',received_on)::date::text date,sum(amount_paise)/100.0 sum_received from payments group by 1 order by 1`],
  ["instalments", money("amount"), sql`select sum(amount_paise)/100.0 sum_amount from fee_instalments`],
  ["stock", money("stock"), sql`select sum(stock) sum_stock from store_products`],
  ["attendance", { ...money("absent"),from:"2000-01-01" }, sql`select count(*) sum_absent from attendance_exceptions x join attendance_sheets s on s.id=x.sheet_id where s.counts and code='absent'`],
  ["batch_attendance", { ...money("classes"),from:"2000-01-01" }, sql`select sum(roster_size) sum_classes from attendance_sheets where counts`],
  ["test_results", { measures: [{ column: "score", fn: "max" }, { column: "score", fn: "min" }] },
    sql`select max(score_hundredths)/100.0 max_score,min(score_hundredths)/100.0 min_score from attempts where submitted_at is not null`],
  ["fees", { measures: [{ column: "paid", fn: "avg" }] }, sql`${feeSQL} select round(avg(paid))/100.0 avg_paid from amounts`],
  ["fees", { ...filter("overdue", 0, "gt"), measures: [{ column: "student_id", fn: "count_distinct" }] },
    sql`${feeSQL} select count(distinct student_id) count_distinct_student_id from amounts where due>paid`],
];
it.each(figures)("computes %s with %j against SQL", async (ds, opts, q) => { await check(ds, opts, q); });

it("agrees with Dashboard, Fees and Reports queries", async () => {
  const scope = ctx.scope;
  const [dashboard] = await branchComparison(db, scope, today);
  const active = (await read("students", filter("status", "active"))).rows.length;
  expect(active).toBe(await countStudents(db, scope));
  expect(active).toBe(dashboard.students);
  const kpi=await adminSummary(db,scope,today);
  expect(kpi.students).toBe(active);
  expect(kpi.todayFees.collectedPaise).toBe(dashboard.collectedTodayPaise);
  expect(kpi.monthFees.collectedPaise).toBe(dashboard.collectedMonthPaise);
  expect((await read("dashboard")).rows).toEqual([{students:kpi.students,admissions:kpi.admissions,requests:kpi.requests,
    receipts_today:kpi.todayFees.paymentCount,collected_today:dashboard.collectedTodayPaise/100,collected_this_month:dashboard.collectedMonthPaise/100}]);
  const header=await dashboardDues({scope,today,nowMin:0},db);
  const ledger=await duesSummary(db,scope,{today});
  expect(header.overdueCount).toBe(ledger.overdueCount);
  expect(header.ageing.reduce((n,b)=>n+b.paise,0)).toBe(ledger.balancePaise);
  const totals = (await read("fees", { measures: ["overdue", "balance"].map(column => ({ column, fn: "sum" })) })).rows[0];
  for (const d of [dashboard, header, await duesTotalOnce(db, scope, today), await totalDues(db, scope), await duesSummary(db, scope, { today })]) {
    expect(totals.sum_overdue).toBe(d.overduePaise / 100);
    expect(totals.sum_balance).toBe(d.balancePaise / 100);
  }
  for (const start of [from, today]) {
    const dates = { from: start, to: today };
    const net = (await read("payments", { ...money("net"), ...dates })).rows[0].sum_net;
    expect(net).toBe((await feeSummary(db, scope, dates)).collectedPaise / 100);
    expect(net).toBe((await collectionsReport(db, scope, dates)).totals.netPaise / 100);
    expect(net).toBe((start === today ? dashboard.collectedTodayPaise : dashboard.collectedMonthPaise) / 100);
  }
  const report = await attendanceReport(db, scope, { month });
  const attendance = await read("batch_attendance", { from, to: today, group_by: ["batch_id"], measures: ["classes", "absent"].map(column => ({ column, fn: "sum" })) });
  for (const r of attendance.rows) expect(Math.round((1 - Number(r.sum_absent) / Number(r.sum_classes)) * 1000) / 10)
    .toBe(report.batches.find(b => b.batchId === r.batch_id)!.percent);
  const dates = { from: addDays(today, -31), to: today };
  expect((await read("test_results", {...dates,measures:[{column:"*",fn:"count"}]})).rows[0].count).toBe((await testsReport(db, scope, dates)).totals.attempts);
});

it("reports every person kind with references and safe refresh", async () => {
  for (const name of [" Abhishek  verMA ", "Aditi Tiwari", "Nidhi Tripathi", "Sunita Tiwari", "Aparna Bajpai"]) {
    const r = await call("person_report", { name });
    if (r.card?.type !== "report") throw Error(name);
    const refs = (r.model as { tables: { ref: string; rows: number }[] }).tables;
    for (const t of refs) expect(ctx.results!.get(t.ref)?.rows).toHaveLength(t.rows);
    if (r.card.title === "Abhishek Verma") {
      const n = Number(execRows<{ n: number }>(await db.execute(sql`select count(*) n from timetable_occurrences where teacher_id=${teachers[0].id} and status='completed' and date<=${today}`))[0].n);
      expect(r.card.stats.find(s => s.label === "Classes taken")?.value).toBe(n ? String(n) : "Not recorded");
      expect(r.card.stats.some(s=>s.label==="Covered for others")).toBe(true);
      const weekly = r.card.sections.find(s=>s.heading==="Weekly timetable")!;
      expect(weekly.columns).toEqual(["Time","Mon","Tue","Wed","Thu","Fri","Sat","Sun"]);
      expect(weekly.rows?.[0][0]).toMatch(/\d.*–.* (am|pm)/);
      expect(r.card.sections.some(s=>s.heading==="Upcoming classes")).toBe(false);
      expect(r.card.sections.some(s=>s.heading.includes("14 days"))).toBe(true);
      expect(r.card.sections.find(s=>s.heading==="Tests made")?.columns?.[0]).toBe("Last day");
      expect((await refreshReport(ctx, r.card.source!)).title).toBe("Abhishek Verma");
    }
    if (r.card.title === "Aditi Tiwari") expect(r.card.sections.map(s => s.heading)).toEqual(expect.arrayContaining(["Instalments", "Test results", "Monthly attendance", "Homework"]));
  }
});
it("keeps a teacher within assigned batches and both family roles on their own child", async () => {
  for (const a of pilotAccounts.slice(2)) {
    const actor = await as(a.id);
    const r = await call("person_report", { name: "Aditi Tiwari" }, actor);
    if (r.card?.type !== "report") throw Error(a.role);
    if (a.role === "teacher") expect(JSON.stringify(r)).not.toMatch(/rupees|receipts|instalments|active fees/i);
    else {
      const marks=await read("results",{},actor);
      expect(marks.rows).toHaveLength(2);
      const child=await viewer(actor);
      const home=await latestResults(db,child,now);
      expect(home).toHaveLength(marks.rows.length);
      for(const row of home) {
        const full=(await studentResult(db,child,row.testId,now))!;
        expect(row).toMatchObject({score:full.score,max:full.max,rank:full.rank,participants:full.participants});
        expect(marks.rows.find(r=>r.test_id===row.testId)).toMatchObject({score:row.score/100,maximum:row.max/100,rank:row.rank,participants:row.participants});
      }
      expect((await call("person_report",{name:a.role==="parent"?"my child":"me"},actor)).card).toMatchObject({title:child.name});
      await expect(call("person_report", { name: "Abhishek Verma" }, actor)).rejects.toThrow();
      await expect(call("person_report", { name: studentId(7) }, actor)).rejects.toThrow();
    }
  }
});

it("keeps overdue instalments distinct from the full balances on those accounts", async () => {
  const args = { dataset:"fees", ...filter("overdue",0,"gt"), ...money("balance"), limit:1 };
  const d = await duesSummary(db,ctx.scope,{today,onlyOverdue:true});
  const all = await duesSummary(db,ctx.scope,{today});
  const r = await call("query_data",args);
  expect(d.balancePaise).toBeGreaterThan(d.overduePaise);
  expect(r.model).toMatchObject({row_count:d.overdueCount, distinct_students:d.overdueStudentCount,
    facts:{overdue_only_rupees:d.overduePaise/100,full_balance_including_future_rupees:all.balancePaise/100,
      balance_of_these_students_rupees:d.balancePaise/100,
      overdue_students_before_amount_filters:d.overdueStudentCount,balance_students_before_amount_filters:all.studentCount}});
  const file = await reportDocument(ctx,{tool:"query_data",args});
  expect(file.blocks).toContainEqual(expect.objectContaining({type:"table",rows:[[d.overduePaise/100,d.balancePaise/100]]}));
  const insight = await call("insights",{topic:"dues"});
  expect(insight.model).toMatchObject({topics:[{students:d.overdueStudentCount,count:d.overdueCount,
    remaining:d.overdueCount-5,overdue:d.overduePaise/100}]});
});

it("combines every unpaid overdue instalment for both family roles and the person file", async () => {
  for(const account of pilotAccounts.filter(a=>a.role==="parent" || a.role==="student")) {
    const actor=await as(account.id);
    const view=await feeView(db,await viewer(actor),account.id,today);
    const schedule=await read("instalments",{},actor);
    expect(schedule.rows.map(r=>[r.batch,r.date,r.amount,r.paid,r.balance,r.status]).sort()).toEqual(
      view.ledgers.flatMap(l=>l.instalments.map(i=>[l.batchName,i.dueOn,i.amountPaise/100,i.paidPaise/100,(i.amountPaise-i.paidPaise)/100,i.status])).sort());
    const arrears=view.ledgers.flatMap(l=>l.instalments).filter(i=>i.dueOn<today).reduce((n,i)=>n+i.amountPaise-i.paidPaise,0);
    expect(arrears).toBeGreaterThan(0);
    expect(await homeFees(db,await viewer(actor),account.id,today)).toEqual({
      balancePaise:view.balancePaise,overduePaise:arrears,nextDue:view.nextDue});
    expect(view.overduePaise).toBe(arrears);
    expect(view.nextDue?.amountPaise).toBe(arrears);
    const fees=await read("fees",{},actor);
    for(const [k,paise] of Object.entries({total:view.totalFeePaise,paid:view.paidPaise,balance:view.balancePaise,overdue:arrears}))
      expect(fees.rows.reduce((n,r)=>n+Math.round(Number(r[k])*100),0)).toBe(paise);
    const report=await call("person_report",{name:"Aditi Tiwari"},actor);
    expect(report.model).toMatchObject({highlights:{overdue:{amount_rupees:arrears/100}}});
    if(report.card?.type!=="report") throw Error("missing report");
    const file=await reportDocument(actor,report.card.source!);
    const table=file.blocks.find(b=>b.type==="table" && b.title==="Active fees");
    if(table?.type!=="table") throw Error("missing fee table");
    for(const k of ["total","paid","balance","overdue"])
      expect(table.rows.map(r=>r[table.columns.findIndex(c=>c.key===k)])).toEqual(fees.rows.map(r=>r[k]));
  }
});

it("deducts signed refunds even when a net query includes a receipt-only filter",async()=>{
  for(const first of [from,today,addDays(today,-10)]) {
    const dates={from:first,to:today};
    const screen=await feeSummary(db,ctx.scope,dates);
    const report=(await collectionsReport(db,ctx.scope,dates)).totals;
    const data=await read("payments",{...dates,...filter("kind","payment"),group_by:["mode"],
      measures:["net","received","refunded"].map(column=>({column,fn:"sum"}))});
    for(const [key,paise] of Object.entries({net:screen.collectedPaise,received:screen.receivedPaise,refunded:screen.refundedPaise})) {
      const file=grid(data), idx=file.columns.findIndex(c=>c.key==="sum_"+key);
      expect(file.rows.reduce((n,r)=>n+Math.round(Number(r[idx])*100),0)).toBe(paise);
      expect(report[(key+"Paise") as keyof typeof report]).toBe(paise);
    }
    const receipts=await read("payments",{...dates,...filter("kind","payment"),measures:[{column:"*",fn:"count"}]});
    expect(grid(receipts).rows).toEqual([[screen.paymentCount]]);
    expect(report.payments).toBe(screen.paymentCount);
  }
});

it("uses lesson counts for batch percentages, chart points and chart downloads",async()=>{
  const screen=await attendanceReport(db,ctx.scope,{month});
  for(const start of [from,today]) {
    const data=await read("batch_attendance",{from:start,to:today,group_by:["batch"],
      measures:[{column:"percent",fn:"avg"},{column:"classes",fn:"sum"},{column:"absent",fn:"sum"}]});
    const raw=execRows<{batch:string;classes:number;absent:number}>(await db.execute(sql`
      select b.name batch,sum(s.roster_size)::int classes,sum((select count(*) from attendance_exceptions x where x.sheet_id=s.id and code='absent'))::int absent
      from attendance_sheets s join batches b on b.id=s.batch_id where s.counts and s.sheet_date between ${start} and ${today} group by 1`));
    expect(data.rows).toHaveLength(raw.length);
    for(const r of raw) {
      const pct=Math.round((r.classes-r.absent)*1000/r.classes)/10;
      expect(data.rows).toContainEqual({batch:r.batch,weighted_percent:pct,sum_classes:r.classes,sum_absent:r.absent});
      if(start===from) expect(screen.batches.find(b=>b.batchName===r.batch)?.percent).toBe(pct);
    }
    if(!raw.length) continue;
    expect(grid(data).rows).toEqual(data.rows.map(r=>[r.batch,r.weighted_percent,r.sum_classes,r.sum_absent]));
    const c=await call("make_chart",{ref:data.ref,label:"batch",values:["avg_percent"],kind:"bar"});
    if(c.card?.type!=="chart") throw Error("missing chart");
    const expected=data.rows.length>12 ? [...data.rows].sort((a,b)=>Number(b.weighted_percent)-Number(a.weighted_percent)).slice(0,11) : data.rows;
    const rest=data.rows.filter(r=>!expected.includes(r));
    const pairs=expected.map(r=>[r.batch,r.weighted_percent]);
    if(rest.length) {
      const lessons=rest.reduce((n,r)=>n+Number(r.sum_classes),0),absent=rest.reduce((n,r)=>n+Number(r.sum_absent),0);
      pairs.push(["Others",Math.round(1000*(lessons-absent)/lessons)/10]);
    }
    const rates=await read("batch_attendance",{from:start,to:today,group_by:["batch"],measures:[{column:"percent",fn:"avg"}]});
    const ratesChart=await call("make_chart",{ref:rates.ref,label:"batch",values:["weighted_percent"],kind:"bar"});
    expect(ratesChart.card).toMatchObject({labels:c.card.labels,series:c.card.series});
    expect(c.card.labels).toEqual(pairs.map(p=>p[0]));
    expect(c.card.series[0].values).toEqual(pairs.map(p=>p[1]));
    expect(c.model).toMatchObject({labels:c.card.labels,series:c.card.series});
    const file=await reportDocument(ctx,c.card.source!);
    expect(file.blocks[0]).toMatchObject({rows:expect.arrayContaining(pairs)});
  }
});

it("uses the linked identity, full fee, unique diary count, combined quiz roster and the teacher’s own subjects",async()=>{
  const parent=await as(pilotAccounts.find(a=>a.role==="parent")!.id);
  expect((await read("identity",{},parent)).rows).toEqual([{student:"Aditi Tiwari",batches:"SSC CGL Morning"}]);
  const fees=await read("fees",{},parent);
  expect(fees.rows).toMatchObject([{total:12000,paid:5000,balance:7000}]);
  expect((await call("calculate",{operation:"divide",values:[{ref:fees.ref,column:"balance"},2]},parent)).model).toMatchObject({value:3500});
  const roster=await call("query_data",{dataset:"students",...filter("status","active"),measures:[{fn:"count_distinct",column:"student_id"}]});
  expect(roster.model).toMatchObject({distinct_students:180});
  const teacher=await as(teachers[0].id);
  const weekly=await read("timetable",{},teacher);
  expect(weekly.rows.length).toBeGreaterThan(0);
  expect(new Set(weekly.rows.map(r=>r.teacher_id))).toEqual(new Set([teacher.scope.userId]));
  const selected=await read("batches",{filters:[{column:"batch",op:"in",value:groups.slice(0,2).map(g=>g.name)}]},teacher);
  expect((await call("calculate",{operation:"sum",values:[{ref:selected.ref,column:"enrolled"},2]},teacher)).model).toMatchObject({value:47});
});
it("returns the actual teacher instructions, family quotation and two requested headcounts",async()=>{
  const [hw]=execRows<{teacher:string;title:string;details:string}>(await db.execute(sql`select created_by teacher,title,details from homework
    where batch_id=${groups[0].id} and title='Ratios against the clock' limit 1`));
  const teacher=await as(hw.teacher);
  expect((await read("homework",{},teacher)).rows).toContainEqual(expect.objectContaining({homework:hw.title,instructions:hw.details}));
  const parent=await as(pilotAccounts.find(a=>a.role==="parent")!.id);
  const child=await viewer(parent);
  const [remark]=execRows<{body:string}>(await db.execute(sql`select body from teacher_remarks where student_id=${child.studentId}`));
  expect((await read("teacher_feedback",{},parent)).rows).toContainEqual(expect.objectContaining({comment:remark.body}));
  const headcount=await read("batches",{filters:[{column:"batch",op:"in",value:["NDA Foundation","Bank PO Morning"]},{column:"status",op:"is",value:"active"}]});
  expect(headcount.rows).toHaveLength(2);
  expect(headcount.rows.reduce((n,r)=>n+Number(r.enrolled),0)).toBe(39);
});

it("scopes the payment history and statement to the linked child, with each receipt date and mode",async()=>{
  for(const user of pilotAccounts.filter(a=>["student","parent"].includes(a.role))){
    const actor=await as(user.id), child=await viewer(actor);
    const paid=execRows(await db.execute(sql`select received_on::text date,mode,amount_paise/100.0::float received from payments
      where student_id=${child.studentId} order by received_on desc,receipt_no desc`));
    const history=await read("payments",{columns:["date","mode","received"],...filter("kind","payment")},actor);
    expect(history.rows).toEqual(paid);
    expect(history.basis).toContain(user.role==="student"?"Yours":child.name);
    expect((await call("query_data",{dataset:"fees"},actor)).model).toMatchObject({facts:{agreed_fee_rupees:12000,paid_so_far_rupees:5000,full_balance_including_future_rupees:7000}});
  }
});
it("uses exact batch matches before naming any looser matches",async()=>{
  const one=await read("batches",{...filter("batch","Bank PO Morning"),period:"any",from:"",to:""});
  expect(one.rows.map(r=>r.batch)).toEqual(["Bank PO Morning"]);
  const loose=await read("batches",filter("batch","Bank PO"));
  expect(loose.basis).toContain("matched Bank PO Morning");
});
it("finds a qualified syllabus unit and offers relevant alternatives across the whole batch",async()=>{
  const tool=toolsFor(ctx.scope.role).find(t=>t.name==="do_action")!;
  const preview=(unit:string)=>tool.prepare(ctx,{action:"cover_unit",values:{batch:"UP Police Foundation",unit,covered:true}});
  expect(await preview("Maths Time and work")).toMatchObject({kind:"preview"});
  const miss=await preview("Time and wrk");
  expect(miss).toMatchObject({kind:"clarify"});
  expect(JSON.stringify(miss)).toContain("Time and work");
  expect(JSON.stringify(await preview("Dirctions"))).toContain("Directions");
});
it("previews the desk school edit, one-day leave and offline marks using the documented fields",async()=>{
  const student="Aditi Tiwari";
  for(const [actor,action,values] of [
    [await as(pilotAccounts[1].id),"edit_student",{student,changes:{school:"Model School"}}],
    [await as(pilotAccounts[3].id),"ask_leave",{from:today,to:today,kind:"leave",reason:"Travel"}],
    ...[13,15].map(score=>[ctx,"enter_marks",{student,batch:"SSC CGL Morning",test:"Practice",score,maximum:20}] as const)
  ] as const){
    const tool=toolsFor(actor.scope.role).find(t=>t.name==="do_action")!;
    expect(await tool.prepare(actor,{action,values})).toMatchObject({kind:"preview"});
  }
});

it("counts absent dates independently of grouped rows",async()=>{
  const actor=await as(pilotAccounts.find(a=>a.role==="parent")!.id);
  const child=await viewer(actor);
  const [r]=execRows<{days:number;absent:number}>(await db.execute(sql`select count(distinct s.sheet_date)::int days,count(*)::int absent
    from attendance_sheets s join attendance_exceptions x on x.sheet_id=s.id where s.counts and x.student_id=${child.studentId}
    and x.code='absent' and s.sheet_date between ${from} and ${today}`));
  const query=await call("query_data",{dataset:"attendance",from,to:today,group_by:["batch"],...money("absent")},actor);
  const dates=execRows<{d:string}>(await db.execute(sql`select distinct s.sheet_date::text d from attendance_sheets s join attendance_exceptions x on x.sheet_id=s.id
    where s.counts and x.student_id=${child.studentId} and x.code='absent' and s.sheet_date between ${from} and ${today} order by d`)).map(x=>x.d);
  expect(query.model).toMatchObject({facts:{absent_days:r.days,absent_lessons:r.absent,absent_dates:dates}});
  const only=await call("query_data",{dataset:"attendance",period:"this_month",columns:["date"],...filter("absent",0,"gt")},actor);
  expect(only.model).toMatchObject({facts:{absent_dates:dates}});
  const report=await call("person_report",{name:"Aditi Tiwari"},actor);
  const {facts}=query.model as {facts:{attendance_percent:number}};
  expect(report.model).toMatchObject({highlights:{attendance:expect.arrayContaining([expect.objectContaining({month,absent:r.absent,percent:facts.attendance_percent})])}});
});

it("compares grouped scores, topic marks and downloads with answer reviews and Tests",async()=>{
  const dates={from:addDays(today,-31),to:today};
  const raw=await examRows(ctx,dates);
  const screen=await testsReport(db,ctx.scope,dates);
  for(const [ds,rows] of [["test_results",raw.marks],["topics",raw.parts]] as const) {
    const data=await read(ds,{...dates,group_by:["test_id","test"],measures:[{column:"score",fn:"sum"},{column:"maximum",fn:"sum"},
      {column:"score",fn:"avg"},{column:"score",fn:"max"},{column:"*",fn:"count"}]});
    expect(data.rows.length).toBeGreaterThan(0);
    for(const [id,marks] of Map.groupBy(rows,r=>r.test_id)) {
      const sum=(key:string)=>marks.reduce((n,r)=>n+Math.round(Number(r[key])*100),0);
      const row=data.rows.find(r=>r.test_id===id)!;
      expect(row).toMatchObject({sum_score:sum("score")/100,sum_maximum:sum("maximum")/100,count:marks.length});
      if(ds==="test_results") {
        const test=screen.page.rows.find(t=>t.testId===id)!;
        expect(row.avg_score).toBe(test.averageHundredths/100);
        expect(row.max_score).toBe(test.highestHundredths/100);
        expect(row.count).toBe(test.attempts);
        expect(grid(data).columns.map(c=>c.key)).not.toContain("test_id");
        expect(grid(data).rows).toContainEqual([row.test,row.sum_score,row.sum_maximum,row.avg_score,row.max_score,row.count]);
      }
    }
  }
});

it("matches pending enquiries, requests and leave in the screen queues and file",async()=>{
  for(const kind of [undefined,"leave"] as const) {
    const queue=await listApprovalQueue(db,ctx.scope,{kind,size:100});
    expect(queue.next).toBeNull();
    const filters=[{column:"status",op:"is",value:"pending"}];
    if(kind) filters.push({column:"kind",op:"is",value:kind});
    expect(grid(await read("requests",{filters,measures:[{column:"*",fn:"count"}]})).rows).toEqual([[queue.rows.length]]);
  }
  const kpi=await adminSummary(db,ctx.scope,today);
  expect(kpi.requests).toBe((await listApprovalQueue(db,ctx.scope,{size:100})).rows.length);
  const pending=await listRequests(db,ctx.scope,{status:"pending",limit:100});
  expect(kpi.admissions).toBe(pending.length);
  expect(grid(await read("enquiries",{...filter("status","pending"),measures:[{column:"*",fn:"count"}]})).rows).toEqual([[pending.length]]);
});

it("asks about a teacher and a student with the same name", async () => {
  await db.execute(sql`update students set name='Abhishek Verma' where id=${studentId(3)}`);
  const t = toolsFor("super_admin").find(t => t.name === "person_report")!;
  const answer = await t.prepare(ctx, { name: "Abhishek Verma" });
  expect(answer).toMatchObject({ kind: "clarify", options: expect.arrayContaining([expect.stringContaining("student"), expect.stringContaining("teacher")]) });
  expect(await t.prepare({ ...ctx, userText: "Full report of Abhishek Verma" }, { name: "Abhishek Verma", kind: "teacher" })).toMatchObject({ kind: "clarify" });
});

it("keeps inactive people, dropped enrolments, India midnight and dual memberships distinct", async () => {
  const day = "2026-01-01";
  await db.execute(sql`update students set active=false,created_at='2025-12-31T18:30:00Z' where id=${studentId(4)}`);
  await db.execute(sql`update students set created_at='2025-12-31T18:29:59.999Z' where id=${studentId(5)}`);
  await db.execute(sql`update enrolments set status='dropped' where student_id=${studentId(2)}`);
  const [extra] = execRows<{ id: string }>(await db.execute(sql`insert into enrolments(student_id,branch_id,batch_id,joined_on,base_fee_paise,discount_paise,total_fee_paise)
    values (${studentId(7)},${branchId},${groups[0].id},${addDays(today,-10)},12000,1999,10001) returning id`));
  await db.execute(sql`insert into fee_instalments(enrolment_id,branch_id,seq,due_on,amount_paise) values (${extra.id},${branchId},1,${addDays(today,-1)},10001)`);
  const discounted=await read("fees",filter("enrolment_id",extra.id));
  expect(discounted.rows[0]).toMatchObject({total:100.01,balance:100.01,overdue:100.01});
  const batch=groups[0].id, learner=studentId(7);
  const start=addDays(today,-12), end=addDays(today,-8);
  const before=await read("attendance",{from:start,to:end,filters:[...filter("student_id",learner).filters,...filter("batch_id",batch).filters]});
  expect(before.rows.every(r=>String(r.date)>=addDays(today,-10))).toBe(true);
  await db.execute(sql`insert into closures(branch_id,date_from,date_to,title) values (${branchId},${end},${end},'Local holiday')`);
  await db.execute(sql`with skipped as (insert into timetable_occurrences(batch_id,branch_id,date,start_min,end_min,status)
    values (${batch},${branchId},${end},900,930,'cancelled'),(${batch},${branchId},${addDays(end,-1)},960,990,'cancelled')
    returning id,date)
    insert into attendance_sheets(batch_id,branch_id,sheet_date,occurrence_id,counts,roster_size)
    select ${batch},${branchId},date,id,false,40 from skipped`);
  const after=await read("attendance",{from:start,to:end,filters:[...filter("student_id",learner).filters,...filter("batch_id",batch).filters]});
  expect(after.rows).toEqual(before.rows);
  expect((await read("closures",filter("title","Local holiday"))).rows).toHaveLength(1);
  await check("students", { from: day, to: day, columns: ["student_id"] }, sql`select id student_id from students where (created_at at time zone 'Asia/Kolkata')::date=${day}`);
  await check("students", { ...filter("status","inactive"), columns: ["student_id"] }, sql`select id student_id from students where not active`);
  await check("enrolments", { ...filter("status","dropped"), columns: ["student_id"] }, sql`select student_id from enrolments where status='dropped'`);
  await check("fees", money("overdue"), sql`${feeSQL} select sum(greatest(0,due-paid))/100.0 sum_overdue from amounts`);
  const counts = (await read("fees", { ...filter("overdue",0,"gt"), measures: [{ column: "student_id", fn: "count_distinct" }, { column: "*", fn: "count" }] })).rows[0];
  const summary = await duesSummary(db, ctx.scope);
  expect(counts.count).toBe(summary.overdueCount);
  expect(counts.count_distinct_student_id).toBe(summary.overdueStudentCount);
  expect((await totalDues(db, ctx.scope)).studentCount).toBe(summary.studentCount);
  expect(duesLabel(1, 1)).toBe("1 student");
  expect(duesLabel(1, 2)).toBe("1 student across 2 fee accounts");
  expect(counts.count_distinct_student_id).toBeLessThan(Number(counts.count));
});

it("ranks weak topics by how low accuracy is now, agreeing with each learner's own answer review", async () => {
  const family = await as(pilotAccounts[3].id), teacher = await as(teachers[0].id);
  const child = await viewer(family);
  const own = await read("topic_accuracy", {}, family);
  // The same figures, counted the slow way from the reviews the learner sees.
  const counted = new Map<string, { correct: number; answered: number; blank: number }>();
  for (const t of (await read("results", { columns: ["test_id"], ref: "none" }, family)).rows) {
    for (const q of (await studentResult(db, child, String(t.test_id), now))!.review) {
      const key = q.chapter || "General", n = counted.get(key) ?? { correct: 0, answered: 0, blank: 0 };
      n[q.verdict === "skipped" ? "blank" : "answered"]++;
      if (q.verdict === "correct") n.correct++;
      counted.set(key, n);
    }
  }
  expect(own.rows.length).toBe(counted.size);
  for (const r of own.rows) {
    expect(r).toMatchObject(counted.get(String(r.topic))!);
    if (Number(r.answered) && Number(r.answered) < 5) expect(r.note).toMatch(/too few/);
  }
  const accuracy = own.rows.map(r => r.accuracy ?? 101);
  expect(accuracy).toEqual([...accuracy].sort((a, b) => Number(a) - Number(b)));
  // Staff see the whole batch, and one named learner's figures match that learner's own.
  const batch = String(own.rows[0].batch);
  const all = await read("topic_accuracy", filter("batch", batch), teacher);
  expect(all.rows.every(r => r.student === "Whole batch" && r.batch === batch)).toBe(true);
  const one = await read("topic_accuracy", filter("student", child.name), teacher);
  expect(one.rows.length).toBeGreaterThan(0);
  for (const r of one.rows) expect(own.rows).toContainEqual(r);
});
