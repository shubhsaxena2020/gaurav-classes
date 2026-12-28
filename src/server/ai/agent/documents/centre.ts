import { AuthzError, UserError } from "@/lib/errors";
import { addDays, formatDate, todayIST } from "@/lib/money";
import { attendancePercent, LOW_ATTENDANCE_PERCENT } from "@/server/attendance";
import { attendanceReport, collectionsReport, testsReport } from "@/server/reports";
import type { ToolCtx } from "../tools";
import type { Cell, CellType } from "../work";
import { and, count, eq, gte, inArray, lte } from "drizzle-orm";
import { attendanceSheets } from "@/db/schema";
import { attendance as attendanceRows } from "../datasets/learning";
import { balances } from "../datasets/records";
import { records } from "./presets";
import { display, readableMonths, type Block, type DocumentSpec, type Grid } from "./spec";

async function period(ctx: ToolCtx, to: string, partial = false) {
  const from = to.slice(0, 8) + "01", range = { from, to };
  const fees = await collectionsReport(ctx.db, ctx.scope, range);
  const attendance = await attendanceReport(ctx.db, ctx.scope, { month: to.slice(0, 7) });
  const tests = await testsReport(ctx.db, ctx.scope, range);
  const joins = (await records(ctx, "enrolments", range)).rows;
  const staff = (await records(ctx, "teacher_work", range)).rows;
  // The monthly roll-up includes days beyond the comparison window.
  const rows = partial ? (await attendanceRows(ctx, { ...range, summary: true })).map(r => ({
    ...r, studentId: r.student_id, batchName: r.batch, low: r.percent != null && r.percent < LOW_ATTENDANCE_PERCENT,
  })) : attendance.rows;
  const sessions = partial ? (await ctx.db.select({ n: count() }).from(attendanceSheets).where(and(
    eq(attendanceSheets.counts, true), inArray(attendanceSheets.batchId, attendance.batches.map(b => b.batchId)),
    gte(attendanceSheets.sheetDate, from), lte(attendanceSheets.sheetDate, to))))[0].n
    : attendance.batches.reduce((n, r) => n + r.sessions, 0);
  const sum = (key: "present" | "late" | "absent" | "leave" | "medical") =>
    rows.reduce((n, row) => n + row[key], 0);
  const rate = attendancePercent(sum("present"), sum("late"), sum("absent"), sum("leave"), sum("medical"));
  const risk = rows.filter(r => r.low).sort((a, b) => a.percent! - b.percent!);
  const people = new Set(joins.map(r => r.student_id)).size;
  const flagged = new Set(risk.map(r => r.studentId)).size;
  const lessons = staff.reduce((n, r) => n + Number(r.taken), 0);
  const figures = [fees.totals.receivedPaise / 100, fees.totals.refundedPaise / 100, fees.totals.netPaise / 100,
    sessions, rate, tests.totals.tests, tests.totals.attempts, people, flagged, lessons];
  return { fees, attendance, tests, joins, staff, figures, risk, rate, people, flagged, lessons };
}

export async function centreReport(ctx: ToolCtx, date?: string): Promise<DocumentSpec> {
  if (ctx.scope.role !== "super_admin") throw new AuthzError();
  const today = todayIST(ctx.now);
  const month = (date ?? today).slice(0, 7);
  if (month > today.slice(0, 7)) throw new UserError("Choose this month or an earlier month.");
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);
  const end = last < today ? last : today, prior = addDays(month + "-01", -1);
  const cutoff = end === last ? prior : prior.slice(0, 8) + [end.slice(8), prior.slice(8)].sort()[0];
  const current = await period(ctx, end), full = await period(ctx, prior);
  const previous = cutoff === prior ? full : await period(ctx, cutoff, true);
  const dues = await balances(ctx);
  const debtors = Array.from(Map.groupBy(dues, row => row.fee.student_id), ([, entries]) => ({
    student: entries[0].fee.student,
    balance: entries.reduce((n, r) => n + Math.max(0, r.fee.balance), 0),
    overdue: entries.reduce((n, r) => n + r.fee.overdue, 0),
  })).filter(r => r.balance > 0).sort((a, b) => b.overdue - a.overdue);
  const late = debtors.filter(r => r.overdue > 0);
  const outstanding = debtors.reduce((n, r) => n + r.balance, 0);
  const overdue = late.reduce((n, r) => n + r.overdue, 0);
  const { fees, attendance, tests, joins, staff, risk, rate, people, flagged, lessons } = current;
  const blocks: Block[] = [];
  const table = (title: string, labels: string[], types: CellType[], rows: Cell[][], basis = ""): Grid => ({
    type: "table", title, basis, columns: labels.map((label, i) => ({ label, key: String(i), type: types[i] })), rows,
  });
  const names = ["Fees received", "Refunds", "Net collections", "Attendance sessions", "Attendance", "Tests closed",
    "Test submissions", "Students joining batches", "Students below " + LOW_ATTENDANCE_PERCENT + "%", "Classes taken"];
  const overview = names.map((name, i) => {
    const a = current.figures[i], b = previous.figures[i], unit = i < 3 ? "rupees" : i === 4 ? "percent" : "number";
    const change = a == null || b == null ? "—" : (a > b ? "+" : "") +
      display(a - b, i === 4 ? "number" : unit) + (i === 4 ? " pp" : "");
    return [name, display(a, unit), display(b, unit), change, display(full.figures[i], unit)];
  });
  const ranked = attendance.batches.filter(r => r.percent != null).sort((a,b) => b.percent! - a.percent!);
  const best = ranked[0], lowest = ranked.at(-1);
  blocks.push({ type: "paragraph", text: best ? best.batchName + " led attendance at " + best.percent + "%." : "No attendance was recorded." });
  blocks.push({ type: "paragraph", text: late.length ? "Follow up this week with " + late[0].student + " about " +
    display(late[0].overdue, "rupees") + " overdue." : lowest ? "Review attendance in " + lowest.batchName + " this week." : "No fees are overdue." });
  const short = (date: string) => "1–" + Number(date.slice(8)) + " " + formatDate(date).slice(3, 6);
  blocks.push(table("Monthly comparison", ["Measure", short(end), short(cutoff), "Change", "Full " + readableMonths(prior.slice(0, 7))],
    ["text", "text", "text", "text", "text"], overview, "Change compares the first two periods. Attendance changes are in percentage points."));
  blocks.push({ type: "paragraph", text: "As of " + formatDate(today) + ", " + debtors.length + " students owe " +
    display(outstanding, "rupees") + " in all. Of this, " + display(overdue, "rupees") + " is overdue from " + late.length + " students." });
  function section(name: string, finding: string, grid: Grid) {
    if (grid.rows.length > 8) {
      grid.basis = [grid.basis, "Showing the first 8 of " + grid.rows.length + " rows."].filter(Boolean).join(" ");
      grid.rows = grid.rows.slice(0, 8);
    }
    if (["Fees", "Tests", "Students at risk"].includes(name)) blocks.push({ type: "page_break" });
    blocks.push({ type: "heading", text: name }, { type: "paragraph", text: finding }, grid);
  }
  section("Fees", "The centre collected " + display(fees.totals.netPaise / 100, "rupees") + " after refunds across " + fees.totals.payments + " payments.",
    table("Net by payment method", ["Method", "Net"], ["text", "rupees"], fees.byMode.map(r => [r.mode.toUpperCase(), r.netPaise / 100])));
  if (late.length) blocks.push(table("Largest overdue balances today", ["Student", "Overdue"], ["text", "rupees"],
    late.slice(0, 5).map(r => [r.student, r.overdue])));
  section("Attendance", rate == null ? "No lessons counted towards attendance." : "Students attended " + rate + "% of recorded lessons, including excused leave.",
    table("Attendance by batch", ["Batch", "Sessions", "Students", "Attendance"], ["text", "number", "number", "percent"],
      attendance.batches.map(r => [r.batchName, r.sessions, r.students, r.percent])));
  section("Tests", tests.totals.attempts + " submissions were recorded across " + tests.totals.tests + " closed tests." +
    (tests.totals.attempts ? " The pass rate was " + display(Math.round(1000 * tests.totals.passed / tests.totals.attempts) / 10, "percent") + "." : ""),
    table("Results by batch", ["Batch", "Tests", "Attempts", "Passed"], ["text", "number", "number", "number"],
      tests.batches.map(r => [r.batchName, r.tests, r.attempts, r.passed])));
  section("New admissions", people + " students joined batches, accounting for " + joins.length + " enrolments.",
    table("Enrolments by batch", ["Batch", "Joined"], ["text", "number"],
      Array.from(Map.groupBy(joins, r => r.batch_id), ([, rows]) => [rows[0].batch, rows.length])));
  section("Students at risk", flagged + " students fell below " + LOW_ATTENDANCE_PERCENT + "% attendance in at least one batch.",
    table("Lowest attendance first", ["Student", "Batch", "Attendance"], ["text", "text", "percent"], risk.map(r => [r.student, r.batchName, r.percent])));
  section("Teachers’ classes", "Teachers completed " + lessons + " classes. Cover classes are included in this count.",
    table("Work by teacher", ["Teacher", "Taken", "Covered", "Cancelled"], ["text", "number", "number", "number"],
      staff.map(r => [r.teacher, r.taken, r.covered, r.cancelled])));
  return { title: "Centre report · " + readableMonths(month), date: formatDate(today), blocks };
}
