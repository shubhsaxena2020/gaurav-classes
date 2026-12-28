import { choice, unused } from "./optional";
import { z } from "zod";
import { lastMonths } from "@/lib/dashboard-math";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, formatINR, todayIST } from "@/lib/money";
import { assertBranch } from "../../scope";
import { viewerContext, studentContextById, workableBatches, type StudentContext } from "../../access";
import { attendancePercent, monthlyReport } from "../../attendance";
import { attendanceTrend, branchComparison } from "../../dashboards";
import { listDues } from "../../fees";
import { studentProgress } from "../../progress";
import { collectionsReport } from "../../reports";
import { searchStaffStudents, staffStudent } from "../../student-access";
import { listTests, studentResult, studentTests, testResults } from "../../tests";
import { resolveBatch } from "./resolve";
import { can } from "@/lib/permissions";
import { defineTool, registerTool, toolByName, type ToolCtx } from "./tools";
import "./data";
import { WorkResults } from "./work";
import type { CardSource, ChartCard, ReportCard } from "./events";

type LiveCard = ChartCard | ReportCard;
const name = z.string().trim().min(1).max(160);
const chart = (ctx: ToolCtx, title: string, labels: string[], series: ChartCard["series"], unit: ChartCard["unit"] = "percent", kind: ChartCard["kind"] = "bar"): ChartCard =>
  ({ type: "chart", title, labels, series, unit, kind, asOf: ctx.now.toISOString(), ...(!labels.length && { note: "No records for this period." }) });

function answer(tool: string, args: Record<string, unknown>, card: LiveCard) {
  const { asOf, ...model } = card;
  return { kind: "answer" as const, model, card: { ...card, asOf, source: { tool, args } } };
}

registerTool(defineTool({
  hidden: true, name: "collections", perm: "fees.view", kind: "read",
  description: "Live chart of net fees collected by day (this month by default) or month (last 12 months). For who to call also use top_dues.",
  schema: z.strictObject({ group: choice(["day", "month"]), from: unused(z.iso.date()), to: unused(z.iso.date()) }),
  async prepare(ctx, a) {
    const monthly = a.group === "month";
    const to = a.to ?? todayIST(ctx.now);
    const from = a.from ?? (monthly ? lastMonths(to, 12)[0] : to.slice(0, 7)) + "-01";
    if (from > to || from < addDays(to, -366)) throw new UserError("Choose a period of up to one year.");
    const data = await collectionsReport(ctx.db, ctx.scope, { from, to });
    const totals = new Map<string, number>();
    const key = (date: string) => monthly ? date.slice(0, 7) : date;
    for (let day = from; day <= to; day = addDays(day, 1)) totals.set(key(day), 0);
    for (const row of data.rows) totals.set(key(row.date), (totals.get(key(row.date)) ?? 0) + row.netPaise);
    const card = chart(ctx, "Fee collections", [...totals.keys()], [{ name: "Net collected", values: [...totals.values()].map(n => n / 100) }], "rupees", monthly ? "bar" : "line");
    card.note = `${formatINR(data.totals.netPaise)} after refunds from ${from} to ${to}.`;
    return answer("collections", a, card);
  },
}));

registerTool(defineTool({
  hidden: true, name: "dues_by_batch", perm: "fees.view", kind: "read", untrustedText: true,
  description: "Live chart of outstanding fees and overdue amounts by batch.",
  schema: z.strictObject({}),
  async prepare(ctx) {
    const batches = new Map<string, { label: string; balance: number; overdue: number }>();
    for (const r of await listDues(ctx.db, ctx.scope, { today: todayIST(ctx.now) })) {
      const entry = batches.get(r.batchId) ?? { label: r.batchName + " · " + r.branchName, balance: 0, overdue: 0 };
      entry.balance += r.balancePaise;
      entry.overdue += r.overduePaise;
      batches.set(r.batchId, entry);
    }
    const rows = [...batches.values()].sort((a, b) => b.overdue - a.overdue);
    return answer("dues_by_batch", {}, chart(ctx, "Fees due by batch", rows.map(r => r.label), [
      { name: "Overdue", values: rows.map(r => r.overdue / 100) },
      { name: "Not yet overdue", values: rows.map(r => (r.balance - r.overdue) / 100) },
    ], "rupees", "stacked"));
  },
}));

registerTool(defineTool({
  hidden: true, name: "attendance_trend", perm: "attendance.mark", kind: "read", untrustedText: true,
  description: "Attendance chart for one batch over six months, or all your classes over 30 days.",
  schema: z.strictObject({ batch: unused(name) }),
  async prepare(ctx, a) {
    const today = todayIST(ctx.now);
    if (!a.batch) {
      const days = (await attendanceTrend(ctx.db, ctx.scope, today)).filter(d => d.value !== null);
      return answer("attendance_trend", a, chart(ctx, "Daily attendance", days.map(d => d.day), [{ name: "Attendance", values: days.map(d => d.value!) }], "percent", "line"));
    }
    const b = await resolveBatch(ctx.db, ctx.scope, a.batch);
    if ("clarify" in b) return { kind: "clarify", ...b };
    if (!b.ok) throw new UserError(b.error);
    const points = await Promise.all(lastMonths(today, 6).map(async month => {
      const { rows } = await monthlyReport(ctx.db, ctx.scope, b.value.id, month);
      const sum = (k: "present" | "late" | "absent" | "leave" | "medical") => rows.reduce((n, r) => n + r[k], 0);
      return { month, value: attendancePercent(sum("present"), sum("late"), sum("absent"), sum("leave"), sum("medical")) };
    }));
    const recorded = points.filter(p => p.value !== null);
    return answer("attendance_trend", { batch: b.value.id }, chart(ctx, b.value.name + " attendance", recorded.map(p => p.month), [{ name: "Attendance", values: recorded.map(p => p.value!) }], "percent", "line"));
  },
}));

registerTool(defineTool({
  hidden: true, name: "test_results", perm: "tests.manage", kind: "read", untrustedText: true,
  description: "Test results by batch and weak topics. Analyses up to six recent closed tests with submissions. Optionally filter by batch or test title.",
  schema: z.strictObject({ batch: unused(name), test: unused(name) }),
  async prepare(ctx, a) {
    let batchId: string | undefined;
    if (a.batch) {
      const b = await resolveBatch(ctx.db, ctx.scope, a.batch);
      if ("clarify" in b) return { kind: "clarify", ...b };
      if (!b.ok) throw new UserError(b.error);
      batchId = b.value.id;
    }
    const tests = (await listTests(ctx.db, ctx.scope, ctx.now)).filter(t => t.phase === "closed" && t.submitted &&
      (!batchId || batchId === t.batchId) && (!a.test || t.title.toLowerCase().includes(a.test.toLowerCase())))
      .sort((x, y) => +y.endsAt - +x.endsAt).slice(0, 6);
    const results = await Promise.all(tests.map(t => testResults(ctx.db, ctx.scope, t.id, ctx.now)));
    const topics = new Map<string, { obtained: number; max: number }>();
    for (const result of results) for (const t of result.topics) {
      const key = t.subject + " · " + t.chapter;
      const row = topics.get(key) ?? { obtained: 0, max: 0 };
      row.max += t.max;
      row.obtained += t.obtained;
      topics.set(key, row);
    }
    const ranked = [...topics].filter(([, t]) => t.max).map(([label, t]) => ({ label, score: Math.max(0, Math.round(t.obtained * 1000 / t.max) / 10) })).sort((x, y) => x.score - y.score);
    return answer("test_results", { ...a, batch: batchId }, {
      type: "report", asOf: ctx.now.toISOString(), title: "Recent test results",
      stats: [{ label: "Tests", value: String(results.length) }, { label: "Attempts", value: String(results.reduce((n, r) => n + r.rows.length, 0)) }],
      sections: [{ heading: "Topics to review first", chart: chart(ctx, "Marks earned by topic", ranked.map(t => t.label), [{ name: "Score", values: ranked.map(t => t.score) }]) },
        { heading: "Batch results", columns: ["Batch", "Test", "Attempts", "Average", "Maximum marks"], rows: results.map(r => [r.batch.name, r.test.title, String(r.rows.length), String(r.average / 100), String(r.max / 100)]) }],
    });
  },
}));

export async function progressCard(ctx: ToolCtx, student: StudentContext, source: CardSource): Promise<ReportCard> {
  if (ctx.scope.role === "teacher") {
    const assigned = new Set((await workableBatches(ctx.db, ctx.scope)).map(b => b.id));
    student = { ...student, batchIds: student.batchIds.filter(id => assigned.has(id)), testBatchIds: student.testBatchIds?.filter(id => assigned.has(id)) };
    if (!student.batchIds.length) throw new AuthzError();
  }
  const p = await studentProgress(ctx.db, student, ctx.now, ctx.scope);
  const last = p.tests.at(-1);
  const result = last && await studentResult(ctx.db, student, last.testId, ctx.now);
  const months = p.attendance.filter(m => m.percent !== null);
  return {
    type: "report", title: student.name + " · Progress", asOf: ctx.now.toISOString(), source,
    stats: [{ label: "Released tests", value: String(p.tests.length) }, { label: "Latest score", value: last ? last.percent + "%" : "—" },
      { label: "Latest rank", value: last ? last.rank + " of " + last.participants : "—" }],
    sections: [
      { heading: "Results", chart: chart(ctx, "Test scores", p.tests.map(t => t.title), [{ name: "Score", values: p.tests.map(t => t.percent) }, { name: "Batch average", values: p.tests.map(t => t.averagePercent) }], "percent", "line"),
        columns: ["Test", "Date", "Batch", "Score", "Rank"], rows: p.tests.map(t => [t.title, t.date, t.batchName, t.percent + "%", t.rank + "/" + t.participants]) },
      { heading: "Latest test by topic", columns: ["Topic", "Correct", "Wrong", "Skipped", "Score"], rows: (result?.topics ?? []).map(t => [t.chapter, String(t.correct), String(t.wrong), String(t.skipped), t.percent + "%"]) },
      { heading: "Attendance", chart: chart(ctx, "Monthly attendance", months.map(m => m.month), [{ name: "Attendance", values: months.map(m => m.percent!) }]) },
    ],
  };
}

registerTool(defineTool({
  hidden: true, name: "student_progress", perm: "remarks.view", kind: "read", untrustedText: true,
  description: "One student's full progress report with released scores, ranks, topics and attendance.",
  schema: z.strictObject({ student: name }),
  async prepare(ctx, a) {
    const rows = z.uuid().safeParse(a.student).success ? [await staffStudent(ctx.db, ctx.scope, a.student)].filter(r => !!r)
      : await searchStaffStudents(ctx.db, ctx.scope, a.student);
    if (rows.length > 1) return { kind: "clarify", question: "Which student?", options: rows.slice(0, 6).map(r => r.name + " · " + r.className) };
    const student = rows[0] && await studentContextById(ctx.db, rows[0].id);
    if (!student) throw new UserError("No matching student in your classes.");
    const args = { student: student.studentId };
    const card = await progressCard(ctx, student, { tool: "student_progress", args });
    return { kind: "answer", model: { student: student.name, stats: card.stats, topics: card.sections[1].rows }, card };
  },
}));

registerTool(defineTool({
  hidden: true, name: "centre_overview", perm: "brief.manage", kind: "read", untrustedText: true,
  description: "Owner's overview of student numbers, collections, overdue fees and attendance across branches.",
  schema: z.strictObject({}),
  async prepare(ctx) {
    const rows = await branchComparison(ctx.db, ctx.scope, todayIST(ctx.now));
    return answer("centre_overview", {}, {
      type: "report", asOf: ctx.now.toISOString(), title: "Centre overview",
      stats: [{ label: "Students", value: String(rows.reduce((n, r) => n + r.students, 0)) },
        { label: "Collected this month", value: formatINR(rows.reduce((n, r) => n + r.collectedMonthPaise, 0)) },
        { label: "Overdue", value: formatINR(rows.reduce((n, r) => n + r.overduePaise, 0)) }],
      sections: [{ heading: "By branch", columns: ["Branch", "Students", "Attendance", "This month", "Overdue"],
        rows: rows.map(r => [r.name, String(r.students), r.attendancePct === null ? "—" : r.attendancePct + "%", formatINR(r.collectedMonthPaise), formatINR(r.overduePaise)]),
        chart: chart(ctx, "Collections this month", rows.map(r => r.name), [{ name: "Net fees", values: rows.map(r => r.collectedMonthPaise / 100) }], "rupees") }],
    });
  },
}));

export const refreshSource = z.strictObject({
  tool: z.enum(["collections", "dues_by_batch", "attendance_trend", "test_results", "student_progress", "centre_overview", "my_progress", "query_data", "person_report", "insights", "make_chart"]),
  args: z.record(z.string(), z.unknown()),
});

export async function refreshReport(ctx: ToolCtx, source: CardSource): Promise<LiveCard> {
  const { tool, args } = refreshSource.parse(source);
  if (tool === "my_progress") {
    const { studentId } = z.strictObject({ studentId: z.uuid() }).parse(args);
    if (!["student", "parent"].includes(ctx.scope.role)) throw new AuthzError();
    const student = await viewerContext(ctx.db, { id: ctx.scope.userId, role: ctx.scope.role }, ctx.child);
    if (!student || student.studentId !== studentId) throw new AuthzError();
    assertBranch(ctx.scope, student.branchId);
    if ((await studentTests(ctx.db, student)).some(t => t.state === "in_progress")) throw new AuthzError();
    return progressCard(ctx, student, source);
  }
  const read = toolByName(tool);
  if (!read || read.kind !== "read" || !can(ctx.scope.role, read.perm)) throw new AuthzError();
  let request = tool === "query_data" ? { ...args, show: true } : args;
  if (tool === "make_chart") {
    // Never accept rows, a caller-supplied reference, or nested chart sources from the browser.
    const { input, ...chart } = args;
    const base = refreshSource.extend({ tool: z.enum(["query_data", "person_report", "insights"]) }).parse(input);
    const { table, ...params } = base.args;
    ctx = { ...ctx, results: new WorkResults() };
    await refreshReport(ctx, { tool: base.tool, args: params });
    const data = ctx.results!.all().find(r => r.source.args.table === table);
    if (!data) throw new AuthzError();
    request = { ...chart, ref: data.ref };
  }
  const result = await read.prepare(ctx, read.schema.parse(request));
  if (result.kind !== "answer" || (result.card?.type !== "chart" && result.card?.type !== "report")) throw new UserError("This report is no longer available.");
  return result.card;
}
