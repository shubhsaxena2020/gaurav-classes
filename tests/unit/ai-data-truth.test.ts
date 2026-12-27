import { beforeAll, expect, it } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { branchId, groups, owner, pilotAccounts, studentId, teachers } from "@/db/exam-config";
import { seedExam } from "@/db/seed-exam";
import { addDays, todayIST } from "@/lib/money";
import { execRows } from "@/server/attendance";
import { loadAuthedUser } from "@/server/auth-core";
import { branchComparison, duesTotalOnce } from "@/server/dashboards";
import { duesLabel, duesSummary, feeSummary, totalDues } from "@/server/fees";
import { attendanceReport, collectionsReport, testsReport } from "@/server/reports";
import { makeScope } from "@/server/scope";
import { countStudents } from "@/server/stats";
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
  ["attendance", money("absent"), sql`select count(*) sum_absent from attendance_exceptions x join attendance_sheets s on s.id=x.sheet_id where s.counts and code='absent'`],
  ["batch_attendance", money("classes"), sql`select sum(roster_size) sum_classes from attendance_sheets where counts`],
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
  const totals = (await read("fees", { measures: ["overdue", "balance"].map(column => ({ column, fn: "sum" })) })).rows[0];
  for (const d of [dashboard, await duesTotalOnce(db, scope, today), await totalDues(db, scope), await duesSummary(db, scope, { today })]) {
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
  expect((await read("test_results", dates)).rows.length).toBe((await testsReport(db, scope, dates)).totals.attempts);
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
      expect(weekly.rows?.[0][0]).toMatch(/(am|pm) – .* (am|pm)/);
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
      expect((await read("results", {}, actor)).rows).toHaveLength(2);
      await expect(call("person_report", { name: "Abhishek Verma" }, actor)).rejects.toThrow();
    }
  }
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
  const [extra] = execRows<{ id: string }>(await db.execute(sql`insert into enrolments(student_id,branch_id,batch_id,joined_on,total_fee_paise)
    values (${studentId(7)},${branchId},${groups[0].id},${addDays(today,-10)},10001) returning id`));
  await db.execute(sql`insert into fee_instalments(enrolment_id,branch_id,seq,due_on,amount_paise) values (${extra.id},${branchId},1,${addDays(today,-1)},10001)`);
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
