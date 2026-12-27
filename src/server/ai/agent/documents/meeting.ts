import { addDays, formatDate, todayIST } from "@/lib/money";
import { AuthzError } from "@/lib/errors";
import { and, eq, inArray, lte } from "drizzle-orm";
import { tests } from "@/db/schema";
import { toolsFor, type ToolCtx } from "../tools";
import { WorkResults, type Cell } from "../work";
import { readableMonths, type Block, type DocumentSpec, type Grid } from "./spec";

// No free text, names, test titles, individual marks or pre-filtered model results can enter a shared deck.
export async function meeting(ctx: ToolCtx): Promise<DocumentSpec> {
  if (ctx.scope.role === "parent" || ctx.scope.role === "student") throw new AuthzError();
  const read = toolsFor(ctx.scope.role).find(t => t.name === "query_data");
  if (!read) throw new AuthzError();
  const today = todayIST(ctx.now);
  async function fetchRows(dataset: string, future = false) {
    const results = new WorkResults();
    const params = future ? { from: today, to: addDays(today, 60) } : { from: addDays(today, -89), to: today };
    // Long ungrouped reads omit the day or aggregate the whole test. Keep the
    // student IDs inside this function for the minimum group-size check.
    const fields = dataset === "attendance" ? {
      group_by: ["student_id", { column: "date", period: "month" }],
      measures: [{ fn: "sum", column: "classes" }, { fn: "sum", column: "absent" }],
    } : dataset === "test_results" ? { columns: ["student_id", "test_id", "date", "score", "maximum"] } : {};
    const out = await read!.prepare({ ...ctx, results }, read!.schema.parse({ dataset, ...params, ...fields }));
    return out.kind === "answer" ? results.all()[0]?.rows ?? [] : [];
  }
  const blocks: Block[] = [{ type: "heading", text: "Today’s agenda" }, { type: "list", items: [
    "Review attendance over the past three months.", "Discuss how the group is doing on tests.",
    "Mark important dates and agree on support at home.",
  ] }];
  for (const dataset of ["attendance", "test_results"]) {
    const attendance = dataset === "attendance";
    const title = attendance ? "Attendance" : "Test results";
    let data = await fetchRows(dataset);
    if (attendance) data = data.map(r => ({ ...r, classes: r.sum_classes, absent: r.sum_absent }));
    if (!attendance && data.length) {
      // The staff dataset includes marks before publication. Apply the family release gates as well.
      const ids = [...new Set(data.map(r => String(r.test_id)))];
      const released = await ctx.db.select({ id: tests.id }).from(tests).where(and(inArray(tests.id, ids),
        eq(tests.status, "published"), lte(tests.endsAt, ctx.now), lte(tests.resultsPublishedAt, ctx.now)));
      const visible = new Set(released.map(t => t.id));
      data = data.filter(r => visible.has(String(r.test_id)));
    }
    const rows: Cell[][] = [];
    for (const [month, group] of Map.groupBy(data.filter(r => r.date), r => String(r.date).slice(0, 7))) {
      const eligible = group.filter(r => r.student_id && Number(attendance ? r.classes : r.maximum) > 0);
      if (new Set(eligible.map(r => r.student_id)).size < 5) continue;
      const max = eligible.reduce((s, r) => s + Number(attendance ? r.classes : r.maximum), 0);
      const points = eligible.reduce((s, r) => s + (attendance ? Number(r.classes) - Number(r.absent) : Number(r.score)), 0);
      if (Number.isFinite(points)) rows.push([month, Math.round(1000 * points / max) / 10]);
    }
    rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    for (const row of rows) row[0] = readableMonths(String(row[0]));
    const chart: Grid = { type: rows.length < 3 ? "table" : "chart", kind: "bar", title, basis: attendance ? "Share of recorded lessons attended, including excused leave" : "Group marks earned as a share of available marks",
      columns: [{ key: "month", label: "Month", type: "text" }, { key: "percent", label: title, type: "percent" }], rows };
    if (rows.length) blocks.push(chart);
    else blocks.push({ type: "heading", text: title }, { type: "list", items: [
      "Group figures are shared only when at least five students have eligible records.",
      attendance ? "Check your child’s attendance in the dashboard each week." : "Review released marks together and ask which topics need practice.",
      "Please discuss individual questions privately with the teacher.",
    ] });
  }
  const dates = [...new Set((await fetchRows("tests", true)).filter(r => r.status !== "draft" && r.date).map(r => String(r.date)))].sort();
  blocks.push({ type: "heading", text: "Dates to remember" }, { type: "list", items: [
    ...(dates.length ? dates.map(d => "Test window closes on " + formatDate(d) + ".") : ["No published test dates were found for the next 60 days."]),
    "Check the dashboard for your child’s batch and exact test time.",
  ] }, { type: "heading", text: "How families can help" }, { type: "list", items: [
    "Check the timetable together each week and tell the office about planned absences.",
    "Ask your child to explain one correction from the last test.",
    "Set aside a regular study period and bring questions to the teacher privately.",
  ] });
  return { title: "Parents’ meeting", subtitle: "Attendance, learning and next steps", date: formatDate(today), blocks };
}
