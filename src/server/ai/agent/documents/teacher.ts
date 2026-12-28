import { and, countDistinct, eq, isNull } from "drizzle-orm";
import { batchTeachers, enrolments, students } from "@/db/schema";
import { addDays, todayIST } from "@/lib/money";
import { branchCond } from "@/server/scope";
import type { ToolCtx } from "../tools";
import type { WorkResult } from "../work";
import { grid, readableMonths, type Block, type Grid } from "./spec";

type Rows = WorkResult["rows"];
function attendance(rows: Rows) {
  let places = 0, absent = 0;
  for (const r of rows) if (r.students != null && r.absent != null) {
    places += Number(r.students);
    absent += Number(r.absent);
  }
  return places ? Math.round(1000 * (places - absent) / places) / 10 : null;
}

export async function teacherSummary(ctx: ToolCtx, tables: WorkResult[], teacher: string, full: boolean) {
  const find = (title: string) => tables.find(t => t.source.args.table === title);
  const history = find("Classes and attendance");
  if (!history?.rows.length) return;
  const [roster] = await ctx.db.select({ total: countDistinct(enrolments.studentId) }).from(enrolments)
    .innerJoin(batchTeachers, eq(batchTeachers.batchId, enrolments.batchId))
    .innerJoin(students, eq(students.id, enrolments.studentId))
    .where(and(branchCond(ctx.scope, enrolments.branchId), eq(batchTeachers.teacherId, teacher),
      eq(enrolments.status, "active"), eq(students.active, true), isNull(students.deletedAt)));
  const today = todayIST(ctx.now), month = today.slice(0, 7), prev = addDays(month + "-01", -1).slice(0, 7);
  const rows = history.rows.toSorted((a, b) => String(b.date).localeCompare(String(a.date)));
  const completed = rows.filter(r => r.status === "completed");
  const profile = find("Profile")?.rows[0];
  const intro: Block[] = [{ type: "stats", items: [
    { label: "Classes taken", value: completed.length, unit: "number" },
    { label: "Covered", value: completed.filter(r => r.covered === "yes").length, unit: "number" },
    { label: "Attendance", value: attendance(rows), unit: "percent" },
    { label: "Students taught", value: roster.total, unit: "number" },
    { label: "Classes a week", value: profile?.classes_per_week ?? null, unit: "number" },
  ] }];
  const byBatch = Map.groupBy(rows, r => String(r.batch));
  const names = new Set([...(find("Batches")?.rows ?? []).map(b => String(b.batch)), ...byBatch.keys()]);
  const rate = (group: Rows, m: string) => attendance(group.filter(r => String(r.date).startsWith(m)));
  const batches: Grid = { type: "table", title: "Classes by batch", basis: "Attendance change in percentage points, " + readableMonths(month + " vs " + prev) + ".",
    columns: [{ key: "batch", label: "Batch", type: "text" }, { key: "classes", label: "Classes", type: "number" },
      { key: "attendance", label: "Attendance", type: "percent" }, { key: "change", label: "Change (pp)", type: "text" }],
    rows: [...names].sort().map(name => {
      const group = byBatch.get(name) ?? [], a = rate(group, month), b = rate(group, prev);
      return [name, group.filter(r => r.status === "completed").length, attendance(group),
        a == null || b == null ? null : (a > b ? "+" : "") + (a - b).toFixed(1)];
    }) };
  intro.push(batches);
  const months = Array.from(Map.groupBy(rows, r => String(r.date).slice(0, 7)), ([m, items]) => [readableMonths(m), attendance(items)])
    .filter(r => r[1] != null).slice(0, 6).reverse();
  if (months.length) intro.push({ type: "chart", title: "Monthly attendance", basis: "", kind: "bar",
    columns: [{ key: "month", label: "Month", type: "text" }, batches.columns[2]], rows: months });
  const a = rate(rows, month), b = rate(rows, prev);
  const trend = a != null && b != null ? " Attendance was " + a + "% in " + readableMonths(month) + " and " + b + "% in " + readableMonths(prev) + "." : "";
  intro.push({ type: "paragraph", text: completed.length + " classes were completed across " + new Set(completed.map(r => r.batch)).size +
    " batches. The current roster includes " + roster.total + " distinct students." + trend }, { type: "page_break" });
  const recent = full ? rows : rows.filter(r => String(r.date) >= addDays(today, -59));
  const basis = full ? "All recorded classes." : "Last 60 days. " + (rows.length - recent.length) + " earlier classes. Ask for the full list in Excel.";
  return { intro, subtitle: ["Teacher", profile?.subjects, profile?.branch].filter(Boolean).join("  ·  "),
    detail: grid({ ...history, rows: recent, basis }, history.columns, "Class by class") };
}
