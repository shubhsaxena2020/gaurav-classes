import { and, eq, gte, lte, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { branches, payments, refunds } from "@/db/schema";
import { audit } from "@/lib/audit";
import { rupeesCsv, toCsv } from "@/lib/csv";
import { UserError } from "@/lib/errors";
import { todayIST, isRealDate } from "@/lib/money";
import { workableBatches } from "./access";
import { attendancePercent, execRows, LOW_ATTENDANCE_PERCENT, LOW_SQL, monthRange } from "./attendance";
import { listDues } from "./fees";
import { branchCond, type Scope } from "./scope";

export type ReportKind = "collections" | "dues" | "attendance";
export const isReportKind = (k: unknown): k is ReportKind => k === "collections" || k === "dues" || k === "attendance";

const isDate = isRealDate;
const isMonth = (s: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

// ---------------------------------------------------------------------------------------------
// Collections: money received minus money refunded, by day, branch and payment mode.
// ---------------------------------------------------------------------------------------------
export type CollectionRow = { date: string; branchId: string; branchName: string; mode: string; payments: number; receivedPaise: number; refundedPaise: number; netPaise: number };
export type CollectionsReport = {
  from: string;
  to: string;
  rows: CollectionRow[];
  byMode: { mode: string; netPaise: number }[];
  byBranch: { branchId: string; branchName: string; netPaise: number }[];
  totals: { payments: number; receivedPaise: number; refundedPaise: number; netPaise: number };
};

export async function collectionsReport(db: DB, scope: Scope, opts: { from: string; to: string; branchId?: string }): Promise<CollectionsReport> {
  if (!isDate(opts.from) || !isDate(opts.to) || opts.from > opts.to) throw new UserError("Pick a valid date range.");
  const pay = await db
    .select({ date: payments.receivedOn, branchId: payments.branchId, mode: payments.mode, n: sql<number>`count(*)::int`, amt: sql<number>`coalesce(sum(${payments.amountPaise}), 0)::int` })
    .from(payments)
    .where(and(branchCond(scope, payments.branchId), opts.branchId ? eq(payments.branchId, opts.branchId) : undefined, gte(payments.receivedOn, opts.from), lte(payments.receivedOn, opts.to)))
    .groupBy(payments.receivedOn, payments.branchId, payments.mode);
  const ref = await db
    .select({ date: refunds.refundedOn, branchId: refunds.branchId, mode: refunds.mode, amt: sql<number>`coalesce(sum(${refunds.amountPaise}), 0)::int` })
    .from(refunds)
    .where(and(branchCond(scope, refunds.branchId), opts.branchId ? eq(refunds.branchId, opts.branchId) : undefined, gte(refunds.refundedOn, opts.from), lte(refunds.refundedOn, opts.to)))
    .groupBy(refunds.refundedOn, refunds.branchId, refunds.mode);
  const names = new Map((await db.select({ id: branches.id, name: branches.name }).from(branches).where(branchCond(scope, branches.id))).map((b) => [b.id, b.name]));
  const map = new Map<string, CollectionRow>();
  const at = (date: string, branchId: string, mode: string) => {
    const k = `${date}|${branchId}|${mode}`;
    let r = map.get(k);
    if (!r) map.set(k, (r = { date, branchId, branchName: names.get(branchId) ?? "", mode, payments: 0, receivedPaise: 0, refundedPaise: 0, netPaise: 0 }));
    return r;
  };
  for (const p of pay) {
    const r = at(p.date, p.branchId, p.mode);
    r.payments += p.n;
    r.receivedPaise += p.amt;
  }
  for (const f of ref) at(f.date, f.branchId, f.mode).refundedPaise += f.amt;
  const rows = [...map.values()].map((r) => ({ ...r, netPaise: r.receivedPaise - r.refundedPaise })).sort((a, b) => a.date.localeCompare(b.date) || a.branchName.localeCompare(b.branchName) || a.mode.localeCompare(b.mode));
  const sum = <K extends keyof CollectionRow>(k: K) => rows.reduce((s, r) => s + (r[k] as number), 0);
  const group = <T>(key: (r: CollectionRow) => string, make: (r: CollectionRow) => T) => {
    const m = new Map<string, T & { netPaise: number }>();
    for (const r of rows) {
      const g = m.get(key(r)) ?? ({ ...make(r), netPaise: 0 } as T & { netPaise: number });
      g.netPaise += r.netPaise;
      m.set(key(r), g);
    }
    return [...m.values()];
  };
  return {
    from: opts.from,
    to: opts.to,
    rows,
    byMode: group((r) => r.mode, (r) => ({ mode: r.mode })),
    byBranch: group((r) => r.branchId, (r) => ({ branchId: r.branchId, branchName: r.branchName })),
    totals: { payments: sum("payments"), receivedPaise: sum("receivedPaise"), refundedPaise: sum("refundedPaise"), netPaise: sum("netPaise") },
  };
}

// ---------------------------------------------------------------------------------------------
// Attendance by batch for a month.
// ---------------------------------------------------------------------------------------------
export type AttendanceReportRow = { batchId: string; batchName: string; branchName: string; studentId: string; student: string; present: number; late: number; absent: number; leave: number; medical: number; classes: number; percent: number | null; low: boolean };
export type AttendanceReport = {
  month: string;
  batches: { batchId: string; batchName: string; branchName: string; sessions: number; students: number; percent: number | null; lowCount: number }[];
  rows: AttendanceReportRow[];
  /** True when `limit` cut the student rows short. */
  truncated: boolean;
};

/**
 * Attendance by batch for a month, straight from the summary table: one query for the per-batch totals, one for the class counts and one for the
 * student rows, however many batches there are. `lowOnly` keeps just the students below the line (what the report page lists); `limit` caps the rows.
 */
export async function attendanceReport(db: DB, scope: Scope, opts: { month: string; branchId?: string; lowOnly?: boolean; limit?: number }): Promise<AttendanceReport> {
  if (!isMonth(opts.month)) throw new UserError("Pick a valid month.");
  const list = (await workableBatches(db, scope)).filter((b) => !opts.branchId || b.branchId === opts.branchId);
  if (!list.length) return { month: opts.month, batches: [], rows: [], truncated: false };
  const ids = sql.join(list.map((b) => sql`${b.id}::uuid`), sql`, `);
  const { from, to } = monthRange(opts.month);
  const limit = opts.limit ? opts.limit + 1 : null;
  const [totals, sessions, studentRows] = await Promise.all([
    db.execute(sql`
      select m.batch_id, count(*)::int as students, sum(m.present)::int as present, sum(m.late)::int as late, sum(m.absent)::int as absent, sum(m.leave)::int as leave, sum(m.medical)::int as medical,
             (count(*) filter (where ${LOW_SQL}))::int as low
      from attendance_monthly m join students st on st.id = m.student_id and st.active and st.deleted_at is null
      where m.month = ${opts.month} and m.batch_id in (${ids}) group by m.batch_id`),
    db.execute(sql`select batch_id, count(*)::int as n from attendance_sheets where counts and sheet_date between ${from}::date and ${to}::date and batch_id in (${ids}) group by batch_id`),
    db.execute(sql`
      select m.batch_id, m.student_id, st.name as student, m.classes, m.present, m.late, m.absent, m.leave, m.medical
      from attendance_monthly m join students st on st.id = m.student_id and st.active and st.deleted_at is null
      join batches b on b.id = m.batch_id
      where m.month = ${opts.month} and m.batch_id in (${ids}) ${opts.lowOnly ? sql`and ${LOW_SQL}` : sql``}
      order by b.name, st.name, m.student_id ${limit ? sql`limit ${limit}` : sql``}`),
  ]);
  type T = { batch_id: string; students: number; present: number; late: number; absent: number; leave: number; medical: number; low: number };
  const totalBy = new Map(execRows<T>(totals).map((r) => [r.batch_id, r]));
  const sessionBy = new Map(execRows<{ batch_id: string; n: number }>(sessions).map((r) => [r.batch_id, Number(r.n)]));
  const byId = new Map(list.map((b) => [b.id, b]));
  const batchesOut = list.map((b) => {
    const t = totalBy.get(b.id);
    return { batchId: b.id, batchName: b.name, branchName: b.branchName, sessions: sessionBy.get(b.id) ?? 0, students: Number(t?.students ?? 0), percent: t ? attendancePercent(Number(t.present), Number(t.late), Number(t.absent), Number(t.leave), Number(t.medical)) : null, lowCount: Number(t?.low ?? 0) };
  });
  let raw = execRows<{ batch_id: string; student_id: string; student: string; classes: number; present: number; late: number; absent: number; leave: number; medical: number }>(studentRows);
  const truncated = !!opts.limit && raw.length > opts.limit;
  if (truncated) raw = raw.slice(0, opts.limit);
  const rows: AttendanceReportRow[] = raw.map((r) => {
    const b = byId.get(r.batch_id)!;
    const percent = attendancePercent(r.present, r.late, r.absent, r.leave, r.medical);
    return { batchId: b.id, batchName: b.name, branchName: b.branchName, studentId: r.student_id, student: r.student, present: r.present, late: r.late, absent: r.absent, leave: r.leave, medical: r.medical, classes: r.classes, percent, low: percent !== null && percent < LOW_ATTENDANCE_PERCENT };
  });
  return { month: opts.month, batches: batchesOut, rows, truncated };
}

// ---------------------------------------------------------------------------------------------
// CSV export (one entry point for the route handler and the tests). Every export is audited with counts only.
// ---------------------------------------------------------------------------------------------
export type ExportParams = { kind: ReportKind; from?: string; to?: string; month?: string; branchId?: string };

export async function exportCsv(db: DB, scope: Scope, p: ExportParams, ip = ""): Promise<{ filename: string; csv: string; rows: number }> {
  let header: string[];
  let body: (string | number | null)[][];
  let filename: string;
  if (p.kind === "collections") {
    const today = todayIST();
    const rep = await collectionsReport(db, scope, { from: p.from ?? `${today.slice(0, 8)}01`, to: p.to ?? today, branchId: p.branchId });
    header = ["Date", "Branch", "Mode", "Receipts", "Received (INR)", "Refunded (INR)", "Net (INR)"];
    body = rep.rows.map((r) => [r.date, r.branchName, r.mode, r.payments, rupeesCsv(r.receivedPaise), rupeesCsv(r.refundedPaise), rupeesCsv(r.netPaise)]);
    body.push(["Total", "", "", rep.totals.payments, rupeesCsv(rep.totals.receivedPaise), rupeesCsv(rep.totals.refundedPaise), rupeesCsv(rep.totals.netPaise)]);
    filename = `collections-${rep.from}-to-${rep.to}.csv`;
  } else if (p.kind === "dues") {
    const rows = await listDues(db, scope, { branchId: p.branchId });
    header = ["Student", "Batch", "Branch", "Total fee (INR)", "Paid (INR)", "Balance (INR)", "Overdue (INR)", "Next due", "Days overdue"];
    body = rows.map((r) => [r.studentName, r.batchName, r.branchName, rupeesCsv(r.totalFeePaise), rupeesCsv(r.netPaidPaise), rupeesCsv(r.balancePaise), rupeesCsv(r.overduePaise), r.nextDueOn ?? "", r.daysOverdue]);
    body.push(["Total", "", "", rupeesCsv(rows.reduce((s, r) => s + r.totalFeePaise, 0)), rupeesCsv(rows.reduce((s, r) => s + r.netPaidPaise, 0)), rupeesCsv(rows.reduce((s, r) => s + r.balancePaise, 0)), rupeesCsv(rows.reduce((s, r) => s + r.overduePaise, 0)), "", ""]);
    filename = `dues-${todayIST()}.csv`;
  } else {
    const month = p.month ?? todayIST().slice(0, 7);
    const rep = await attendanceReport(db, scope, { month, branchId: p.branchId });
    header = ["Month", "Branch", "Batch", "Student", "Classes", "Present", "Late", "Absent", "Leave", "Medical", "Attendance %", "Below 75%"];
    body = rep.rows.map((r) => [rep.month, r.branchName, r.batchName, r.student, r.classes, r.present, r.late, r.absent, r.leave, r.medical, r.percent ?? "", r.low ? "yes" : ""]);
    filename = `attendance-${month}.csv`;
  }
  const dataRows = p.kind === "attendance" ? body.length : Math.max(0, body.length - 1);
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: p.branchId ?? (scope.all ? null : (scope.branchIds[0] ?? null)), action: "report.export", entity: "report", entityId: p.kind, details: { kind: p.kind, rows: dataRows }, ip });
  return { filename, csv: toCsv(header, body), rows: dataRows };
}
