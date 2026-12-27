import { addDays, formatDate, todayIST } from "@/lib/money";
import { AuthzError } from "@/lib/errors";
import { toolsFor, type ToolCtx } from "../tools";
import { WorkResults, type Cell } from "../work";
import type { Block, DocumentSpec, Grid } from "./spec";

// No free text, names, test titles, individual marks or pre-filtered model results can enter a shared deck.
export async function meeting(ctx: ToolCtx): Promise<DocumentSpec> {
  if (ctx.scope.role === "parent" || ctx.scope.role === "student") throw new AuthzError();
  const read = toolsFor(ctx.scope.role).find(t => t.name === "query_data");
  if (!read) throw new AuthzError();
  const today = todayIST(ctx.now);
  async function fetchRows(dataset: string, future = false) {
    const results = new WorkResults();
    const params = future ? { from: today, to: addDays(today, 60) } : { from: addDays(today, -89), to: today };
    const out = await read!.prepare({ ...ctx, results }, read!.schema.parse({ dataset, ...params }));
    return out.kind === "answer" ? results.all()[0]?.rows ?? [] : [];
  }
  const blocks: Block[] = [{ type: "heading", text: "Today’s agenda" }, { type: "list", items: [
    "Review attendance over the past three months.", "Discuss how the group is doing on tests.",
    "Mark important dates and agree on support at home.",
  ] }];
  for (const dataset of ["attendance", "test_results"]) {
    const attendance = dataset === "attendance";
    const title = attendance ? "Attendance" : "Test results";
    const data = await fetchRows(dataset);
    const rows: Cell[][] = [];
    for (const [month, group] of Map.groupBy(data, r => String(r.date).slice(0, 7))) {
      const eligible = group.filter(r => r.student_id && Number(attendance ? r.classes : r.maximum) > 0);
      if (new Set(eligible.map(r => r.student_id)).size < 3) continue;
      const max = eligible.reduce((s, r) => s + Number(attendance ? r.classes : r.maximum), 0);
      const points = eligible.reduce((s, r) => s + (attendance ? Number(r.classes) - Number(r.absent) : Number(r.score)), 0);
      if (Number.isFinite(points)) rows.push([month, Math.round(1000 * points / max) / 10]);
    }
    rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    for (const row of rows) row[0] = new Date(row[0] + "-01T00:00:00Z").toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
    const chart: Grid = { type: "chart", kind: "bar", title, basis: attendance ? "Share of recorded lessons attended, including excused leave" : "Group marks earned as a share of available marks",
      columns: [{ key: "month", label: "Month", type: "text" }, { key: "percent", label: title, type: "percent" }], rows };
    if (rows.length) blocks.push(chart);
    else blocks.push({ type: "heading", text: title }, { type: "paragraph", text: "There are too few records to show a group trend. Please discuss individual questions privately with the teacher." });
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
