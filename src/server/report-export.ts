import { createGzip } from "node:zlib";
import { Readable } from "node:stream";
import { and, desc, eq, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { reportExports } from "@/db/schema";
import { audit } from "@/lib/audit";
import { csvCell, csvRows, rupeesCsv } from "@/lib/csv";
import { UserError } from "@/lib/errors";
import { isRealDate, addDays, todayIST } from "@/lib/money";
import { workableBatches } from "./access";
import { loadAuthedUser } from "./auth-core";
import { duesPage, duesSummary } from "./fees";
import { enqueue, registerJob } from "./jobs";
import { afterCursor, type CursorValue } from "./paging";
import { assertLiveBranch } from "./live-branch";
import { rowsOf } from "./rows";
import { makeScope, type Scope } from "./scope";
import { can } from "@/lib/permissions";
import { attendancePercent, LOW_ATTENDANCE_PERCENT } from "./attendance";
import type { ReportKind } from "./reports";

/**
 * Report exports (phase I, ERP-STUDY 4.6). An export is a PLAN: a header, a row count, and a generator that yields rows in chunks of CHUNK read with a
 * keyset cursor, so memory holds one chunk however big the report is. Two ways to deliver the same plan:
 *   - streamed straight to the browser (a ReadableStream that pulls one chunk at a time) when it has at most EXPORT_INLINE_MAX_ROWS rows;
 *   - bigger ones are built by the jobs queue (kind "report_export"), gzipped into report_exports, and downloaded from there until retention purges them.
 * Past EXPORT_MAX_ROWS an export is refused (narrow the dates).
 */
export type ExportParams = { kind: ReportKind; from?: string; to?: string; month?: string; branchId?: string; testId?: string };
type Cell = string | number | null;
export type ExportPlan = { filename: string; header: string[]; rows: number; chunks: () => AsyncGenerator<Cell[][]>; footer?: () => Cell[][] };

export const CHUNK = 1000;
export const EXPORT_INLINE_MAX_ROWS = 100_000;
export const EXPORT_MAX_ROWS = 2_000_000;
export const EXPORT_KEEP_DAYS = 3;
/** One person can have this many exports waiting in the queue at once. */
export const MAX_WAITING_EXPORTS = 3;

const isMonth = (s: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const num = (v: unknown) => Number(v ?? 0);
const uuidList = (ids: string[]) => sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `);
/** `col` limited to the caller's branches. */
const scoped = (scope: Scope, col: string) => (scope.all ? sql`true` : scope.branchIds.length ? sql`${sql.raw(col)} in (${uuidList(scope.branchIds)})` : sql`false`);

/** Reads `fetch(cursor)` until it returns less than a full chunk, yielding each chunk. */
async function* keyset<T>(size: number, fetch: (cursor: CursorValue[] | null, limit: number) => Promise<{ rows: T[]; key: (r: T) => CursorValue[] }>): AsyncGenerator<T[]> {
  let cursor: CursorValue[] | null = null;
  for (;;) {
    const { rows, key } = await fetch(cursor, size);
    if (rows.length) yield rows;
    if (rows.length < size) return;
    cursor = key(rows[rows.length - 1]);
  }
}

async function scalar(db: DB, q: ReturnType<typeof sql>): Promise<number> {
  return num(rowsOf<{ n: string | number }>(await db.execute(q))[0]?.n);
}

// ---------------------------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------------------------
async function collectionsPlan(db: DB, scope: Scope, p: ExportParams, size: number): Promise<ExportPlan> {
  const today = todayIST();
  const from = p.from ?? `${today.slice(0, 8)}01`;
  const to = p.to ?? today;
  if (!isRealDate(from) || !isRealDate(to) || from > to) throw new UserError("Pick a valid date range.");
  const where = sql`${scoped(scope, "c.branch_id")} ${p.branchId ? sql`and c.branch_id = ${p.branchId}::uuid` : sql``} and c.day between ${from}::date and ${to}::date`;
  const rows = await scalar(db, sql`select count(*)::int as n from collections_daily c where ${where}`);
  const tot = { n: 0, rec: 0, ref: 0 };
  return {
    filename: `collections-${from}-to-${to}.csv`,
    header: ["Date", "Mode", "Receipts", "Received (INR)", "Refunded (INR)", "Net (INR)"],
    rows,
    async *chunks() {
      type R = { day: string; branch_id: string; branch: string; mode: string; receipts: number; received: string; refunded: string };
      for await (const rs of keyset<R>(size, async (cur, limit) => ({
        rows: rowsOf<R>(
          await db.execute(sql`
            select c.day::text as day, c.branch_id, b.name as branch, c.mode::text as mode, c.receipts, c.received_paise::text as received, c.refunded_paise::text as refunded
            from collections_daily c join branches b on b.id = c.branch_id
            where ${where} ${cur ? sql`and ${afterCursor([sql`c.day`, sql`b.name`, sql`c.branch_id`, sql`c.mode::text`], cur, "asc", ["date", "text", "uuid", "text"])}` : sql``}
            order by c.day, b.name, c.branch_id, c.mode::text limit ${limit}`),
        ),
        key: (r) => [r.day, r.branch, r.branch_id, r.mode],
      }))) {
        for (const r of rs) {
          tot.n += r.receipts;
          tot.rec += num(r.received);
          tot.ref += num(r.refunded);
        }
        yield rs.map((r) => [r.day, r.mode, r.receipts, rupeesCsv(num(r.received)), rupeesCsv(num(r.refunded)), rupeesCsv(num(r.received) - num(r.refunded))]);
      }
    },
    footer: () => [["Total", "", tot.n, rupeesCsv(tot.rec), rupeesCsv(tot.ref), rupeesCsv(tot.rec - tot.ref)]],
  };
}

async function duesExportPlan(db: DB, scope: Scope, p: ExportParams, size: number): Promise<ExportPlan> {
  const rows = (await duesSummary(db, scope, { branchId: p.branchId })).count;
  const tot = { fee: 0, paid: 0, bal: 0, over: 0 };
  return {
    filename: `dues-${todayIST()}.csv`,
    header: ["Student", "Batch", "Total fee (INR)", "Paid (INR)", "Balance (INR)", "Overdue (INR)", "Next due", "Days overdue"],
    rows,
    async *chunks() {
      let after: string | undefined;
      for (;;) {
        const page = await duesPage(db, scope, { branchId: p.branchId, sort: "overdue", cursor: after }, size);
        for (const r of page.rows) {
          tot.fee += r.totalFeePaise;
          tot.paid += r.netPaidPaise;
          tot.bal += r.balancePaise;
          tot.over += r.overduePaise;
        }
        if (page.rows.length) yield page.rows.map((r) => [r.studentName, r.batchName, rupeesCsv(r.totalFeePaise), rupeesCsv(r.netPaidPaise), rupeesCsv(r.balancePaise), rupeesCsv(r.overduePaise), r.nextDueOn ?? "", r.daysOverdue]);
        if (!page.next) return;
        after = page.next;
      }
    },
    footer: () => [["Total", "", rupeesCsv(tot.fee), rupeesCsv(tot.paid), rupeesCsv(tot.bal), rupeesCsv(tot.over), "", ""]],
  };
}

async function attendancePlan(db: DB, scope: Scope, p: ExportParams, size: number): Promise<ExportPlan> {
  const month = p.month ?? todayIST().slice(0, 7);
  if (!isMonth(month)) throw new UserError("Pick a valid month.");
  const list = (await workableBatches(db, scope)).filter((b) => !p.branchId || b.branchId === p.branchId);
  const header = ["Month", "Batch", "Student", "Classes", "Present", "Late", "Absent", "Leave", "Medical", "Attendance %", "Below 75%"];
  if (!list.length) return { filename: `attendance-${month}.csv`, header, rows: 0, chunks: async function* () {} };
  const ids = uuidList(list.map((b) => b.id));
  const where = sql`m.month = ${month} and m.batch_id in (${ids})`;
  const rows = await scalar(db, sql`select count(*)::int as n from attendance_monthly m join students st on st.id = m.student_id and st.active and st.deleted_at is null where ${where}`);
  return {
    filename: `attendance-${month}.csv`,
    header,
    rows,
    async *chunks() {
      type R = { batch_id: string; batch: string; branch: string; student_id: string; student: string; classes: number; present: number; late: number; absent: number; leave: number; medical: number };
      for await (const rs of keyset<R>(size, async (cur, limit) => ({
        rows: rowsOf<R>(
          await db.execute(sql`
            select m.batch_id, b.name as batch, br.name as branch, m.student_id, st.name as student, m.classes, m.present, m.late, m.absent, m.leave, m.medical
            from attendance_monthly m join students st on st.id = m.student_id and st.active and st.deleted_at is null
            join batches b on b.id = m.batch_id join branches br on br.id = b.branch_id
            where ${where} ${cur ? sql`and ${afterCursor([sql`b.name`, sql`m.batch_id`, sql`st.name`, sql`m.student_id`], cur, "asc", ["text", "uuid", "text", "uuid"])}` : sql``}
            order by b.name, m.batch_id, st.name, m.student_id limit ${limit}`),
        ),
        key: (r) => [r.batch, r.batch_id, r.student, r.student_id],
      }))) {
        yield rs.map((r) => {
          const percent = attendancePercent(r.present, r.late, r.absent, r.leave, r.medical);
          return [month, r.batch, r.student, r.classes, r.present, r.late, r.absent, r.leave, r.medical, percent ?? "", percent !== null && percent < LOW_ATTENDANCE_PERCENT ? "yes" : ""];
        });
      }
    },
  };
}

/** One row per submitted attempt: tests that closed in [from, to] (default the last 90 days), or one test (`testId`). */
async function testsPlan(db: DB, scope: Scope, p: ExportParams, size: number): Promise<ExportPlan> {
  const today = todayIST();
  const from = p.from ?? addDays(today, -89);
  const to = p.to ?? today;
  if (!isRealDate(from) || !isRealDate(to) || from > to) throw new UserError("Pick a valid date range.");
  const which = p.testId ? sql`a.test_id = ${p.testId}::uuid` : sql`t.ends_at >= ${from}::date and t.ends_at < (${to}::date + 1)`;
  const where = sql`a.submitted_at is not null and t.deleted_at is null and ${which} and ${scoped(scope, "a.branch_id")} ${p.branchId ? sql`and a.branch_id = ${p.branchId}::uuid` : sql``}`;
  const rows = await scalar(db, sql`select count(*)::int as n from attempts a join tests t on t.id = a.test_id where ${where}`);
  return {
    filename: p.testId ? `test-results-${p.testId.slice(0, 8)}.csv` : `test-results-${from}-to-${to}.csv`,
    header: ["Test", "Batch", "Student", "Score", "Out of", "Percent", "Correct", "Wrong", "Skipped", "Submitted at (IST)", "Auto-submitted"],
    rows,
    async *chunks() {
      type R = { test_id: string; student_id: string; title: string; batch: string; branch: string; student: string; score: number; max: number | null; correct: number | null; wrong: number | null; skipped: number | null; submitted: string; auto: boolean };
      const marks = (h: number) => String(Number((h / 100).toFixed(2)));
      for await (const rs of keyset<R>(size, async (cur, limit) => ({
        rows: rowsOf<R>(
          await db.execute(sql`
            select a.test_id, a.student_id, t.title, b.name as batch, br.name as branch, st.name as student, a.score_hundredths as score, ts.max_marks as max, a.correct, a.wrong, a.skipped,
                   to_char(a.submitted_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') as submitted, a.auto_submitted as auto
            from attempts a join tests t on t.id = a.test_id join students st on st.id = a.student_id join batches b on b.id = a.batch_id join branches br on br.id = a.branch_id
            left join test_stats ts on ts.test_id = a.test_id
            where ${where} ${cur ? sql`and ${afterCursor([sql`a.test_id`, sql`a.student_id`], cur, "asc", ["uuid", "uuid"])}` : sql``}
            order by a.test_id, a.student_id limit ${limit}`),
        ),
        key: (r) => [r.test_id, r.student_id],
      }))) {
        yield rs.map((r) => [r.title, r.batch, r.student, marks(r.score ?? 0), r.max ? marks(r.max) : "", r.max ? Math.round(((r.score ?? 0) * 1000) / r.max) / 10 : "", r.correct ?? 0, r.wrong ?? 0, r.skipped ?? 0, r.submitted, r.auto ? "yes" : ""]);
      }
    },
  };
}

export async function planExport(db: DB, scope: Scope, p: ExportParams, size = CHUNK): Promise<ExportPlan> {
  if (p.testId && !/^[0-9a-f-]{36}$/i.test(p.testId)) throw new UserError("Unknown test.");
  // R9: a branch filter naming a merged (archived) branch would build an empty or partial file; refuse it, queued or not.
  if (p.branchId) await assertLiveBranch(db, scope, p.branchId);
  if (p.kind === "collections") return collectionsPlan(db, scope, p, size);
  if (p.kind === "dues") return duesExportPlan(db, scope, p, size);
  if (p.kind === "attendance") return attendancePlan(db, scope, p, size);
  return testsPlan(db, scope, p, size);
}

// ---------------------------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------------------------
/** The CSV text of a plan, header first then one string per chunk (a UTF-8 BOM leads, so spreadsheets read rupee and Devanagari names correctly). */
export async function* csvText(plan: ExportPlan): AsyncGenerator<string> {
  yield "﻿" + plan.header.map(csvCell).join(",") + "\r\n";
  for await (const rows of plan.chunks()) yield csvRows(rows);
  if (plan.footer) yield csvRows(plan.footer());
}

/** A pull-based web stream: the next chunk is read from the database only when the client has taken the last one. */
export function csvStream(plan: ExportPlan): ReadableStream<Uint8Array> {
  const it = csvText(plan);
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      try {
        const n = await it.next();
        if (n.done) c.close();
        else c.enqueue(enc.encode(n.value));
      } catch (e) {
        c.error(e);
      }
    },
    cancel() {
      void it.return(undefined);
    },
  });
}

/** Every export is audited, counts only. */
export async function auditExport(db: DB, scope: Scope, p: ExportParams, rows: number, ip = "", extra: Record<string, unknown> = {}) {
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: p.branchId ?? (scope.all ? null : (scope.branchIds[0] ?? null)), action: "report.export", entity: "report", entityId: p.kind, details: { kind: p.kind, rows, ...extra }, ip });
}

/** The whole CSV as one string, for tests and tiny exports. Real downloads use csvStream. */
export async function exportCsv(db: DB, scope: Scope, p: ExportParams, ip = ""): Promise<{ filename: string; csv: string; rows: number }> {
  const plan = await planExport(db, scope, p);
  let csv = "";
  for await (const t of csvText(plan)) csv += t;
  await auditExport(db, scope, p, plan.rows, ip);
  return { filename: plan.filename, csv: csv.replace(/^﻿/, ""), rows: plan.rows };
}

// ---------------------------------------------------------------------------------------------
// The slow path: a big export is a job
// ---------------------------------------------------------------------------------------------
export type ExportRow = { id: string; kind: string; filename: string; status: string; rows: number; bytes: number; error: string; createdAt: Date; expiresAt: Date };
const EXPORT_COLS = { id: reportExports.id, kind: reportExports.kind, filename: reportExports.filename, status: reportExports.status, rows: reportExports.rows, bytes: reportExports.bytes, error: reportExports.error, createdAt: reportExports.createdAt };
const withExpiry = (r: Omit<ExportRow, "expiresAt">): ExportRow => ({ ...r, expiresAt: new Date(r.createdAt.getTime() + EXPORT_KEEP_DAYS * 86_400_000) });

/** Queue a big export. Returns the export row; the job builds it and the owner downloads it when it says "ready". */
export async function requestExport(db: DB, scope: Scope, p: ExportParams, planned: { rows: number; filename: string }, ip = ""): Promise<ExportRow> {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(reportExports).where(and(eq(reportExports.userId, scope.userId), eq(reportExports.status, "queued")));
  if (n >= MAX_WAITING_EXPORTS) throw new UserError(`You already have ${MAX_WAITING_EXPORTS} reports being prepared. Wait for one to finish.`);
  const [row] = await db.insert(reportExports).values({ userId: scope.userId, kind: p.kind, params: p, scopeSnapshot: { role: scope.role, all: scope.all, branchIds: scope.branchIds }, filename: planned.filename, rows: planned.rows }).returning(EXPORT_COLS);
  await enqueue(db, { kind: "report_export", key: `report_export:${row.id}`, payload: { exportId: row.id }, maxAttempts: 2 });
  await auditExport(db, scope, p, planned.rows, ip, { queued: true });
  return withExpiry(row);
}

export async function listMyExports(db: DB, userId: string, limit = 8): Promise<ExportRow[]> {
  const rows = await db.select(EXPORT_COLS).from(reportExports).where(eq(reportExports.userId, userId)).orderBy(desc(reportExports.createdAt)).limit(limit);
  return rows.map(withExpiry);
}

export type ExportSnapshot = { all: boolean; branchIds: string[] };
/** The scope stored when the export was requested; null when it is missing or malformed (which means: deny). */
export function readSnapshot(raw: unknown): ExportSnapshot | null {
  const r = raw as { all?: unknown; branchIds?: unknown } | null;
  if (!r || typeof r !== "object" || typeof r.all !== "boolean" || !Array.isArray(r.branchIds) || !r.branchIds.every((b) => typeof b === "string")) return null;
  return { all: r.all, branchIds: r.branchIds as string[] };
}
/** What a queued export may read: the scope stored at request time intersected with the requester's scope now. */
export function cappedScope(now: Scope, snap: ExportSnapshot): Scope {
  if (now.all && snap.all) return now;
  if (now.all) return { ...now, all: false, branchIds: [...snap.branchIds] };
  if (snap.all) return now;
  return { ...now, branchIds: now.branchIds.filter((b) => snap.branchIds.includes(b)) };
}

/**
 * The finished export, only for the person who asked, only until it expires, and only while they still have at least the access they had when they asked
 * (R9: a file built for the owner's whole-centre scope is not handed to someone who has since lost it). Pass the caller's current scope to check that.
 */
export async function getExportFile(db: DB, userId: string, id: string, scope?: Scope): Promise<{ filename: string; data: Buffer } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [r] = await db
    .select({ filename: reportExports.filename, data: reportExports.data, status: reportExports.status, createdAt: reportExports.createdAt, snap: reportExports.scopeSnapshot })
    .from(reportExports)
    .where(and(eq(reportExports.id, id), eq(reportExports.userId, userId)));
  if (!r || r.status !== "done" || !r.data) return null;
  if (r.createdAt.getTime() + EXPORT_KEEP_DAYS * 86_400_000 <= Date.now()) return null;
  // R14 (RI-04): a file with no valid stored scope is never handed out (it may have been built before the snapshot existed, or for an unknown scope).
  const snap = readSnapshot(r.snap);
  if (!snap) return null;
  if (scope && (!can(scope.role, "reports.view") || !(scope.all || (!snap.all && snap.branchIds.every((b) => scope.branchIds.includes(b)))))) return null;
  return { filename: r.filename, data: r.data };
}

/** Builds one queued export: streams the plan through gzip, so only the compressed bytes are ever held in memory. */
export async function buildExport(db: DB, exportId: string): Promise<void> {
  const [row] = await db.select({ userId: reportExports.userId, params: reportExports.params, status: reportExports.status, snap: reportExports.scopeSnapshot }).from(reportExports).where(eq(reportExports.id, exportId));
  // Only a queued export is built: a done one is finished, a failed one (including one the R9 migration invalidated across the centre merge) stays failed.
  if (!row || row.status !== "queued") return;
  const u = await loadAuthedUser(db, row.userId);
  if (!u) throw new UserError("The person who asked is no longer active.");
  // R14 (RI-04): build with the scope stored at request time, capped to what the person may see now. No stored scope, or no reports access any more: deny.
  const snap = readSnapshot(row.snap);
  const denied = !snap ? "This report has no recorded scope. Please ask for it again." : !can(u.role, "reports.view") ? "You no longer have access to reports." : "";
  if (denied) {
    await db.update(reportExports).set({ status: "failed", error: denied, finishedAt: new Date() }).where(eq(reportExports.id, exportId));
    return;
  }
  const scope = cappedScope(makeScope(u), snap!);
  const p = row.params as ExportParams;
  const plan = await planExport(db, scope, p);
  if (plan.rows > EXPORT_MAX_ROWS) throw new UserError("Too many rows. Narrow the dates or the branch.");
  const parts: Buffer[] = [];
  let bytes = 0;
  const gz = Readable.from(csvText(plan)).pipe(createGzip());
  for await (const b of gz) {
    parts.push(b as Buffer);
    bytes += (b as Buffer).length;
  }
  await db.update(reportExports).set({ status: "done", data: Buffer.concat(parts), bytes, rows: plan.rows, filename: plan.filename, error: "", finishedAt: new Date() }).where(eq(reportExports.id, exportId));
}

registerJob("report_export", async (db, job) => {
  const exportId = String(job.payload.exportId ?? "");
  try {
    await buildExport(db, exportId);
  } catch (e) {
    if (job.attempts >= job.maxAttempts) await db.update(reportExports).set({ status: "failed", error: String((e as Error)?.message ?? e).slice(0, 300), finishedAt: new Date() }).where(eq(reportExports.id, exportId));
    throw e;
  }
  return { result: { exportId } };
});

/** The row count above which a request becomes a job instead of a stream. */
export const isBig = (rows: number, inlineMax = EXPORT_INLINE_MAX_ROWS) => rows > inlineMax;
