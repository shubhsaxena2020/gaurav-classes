import { sheetMembers } from "./live-members";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { attendanceExceptions, attendanceSheets, batches, batchTeachers, branches, enrolments, serviceRequests, students } from "@/db/schema";
import { audit } from "@/lib/audit";
import { attendancePercent } from "@/lib/attendance-rules";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, isRealDate, todayIST } from "@/lib/money";
import type { Role } from "@/lib/permissions";
import { isUuid, viewerContext, type StudentContext } from "./access";
import { rebuildMonthly } from "./attendance";
import { listStudentFees } from "./fees";
import { notifyRequestDecided, notifyRequestNew } from "./notifications";
import { afterCursor, decodeCursor, finishPage, pageSize, type Page } from "./paging";
import { rowsOf } from "./rows";
import { branchCond, type Scope } from "./scope";

/**
 * Leave, correction, certificate and grievance requests (ERP-STUDY row H). One table, one inbox, one decision path.
 *
 * Who asks: a student for themselves, a parent for a child linked to them (the child id from the form is checked through `viewerContext`, the same
 * gate every family screen uses). Who decides: leave and correction requests go to the teachers of the student's batches (the class's batch for a
 * correction), the admins of the student's branch and the owner; certificates and grievances only to admins and the owner.
 *
 * Deciding is one conditional UPDATE (`... where status = 'pending'`) inside the transaction that applies the effect, so two people deciding at
 * once cannot both win: the second one waits for the first's row lock and then finds nothing pending. Approved leave and approved corrections
 * change attendance in that same transaction and rebuild the monthly summary for the touched batch-months, so the sheet, the summary and the
 * decision can never disagree. The rules for leave that meets a cancelled class or a class already marked present are in docs/PHASE-H.md.
 */
export type RequestKind = (typeof serviceRequests.$inferSelect)["kind"];
export type RequestStatus = (typeof serviceRequests.$inferSelect)["status"];
export type Requester = { id: string; name: string; role: Role };
export type Decision = "approve" | "reject" | "close";

export const LEAVE_CODES = ["leave", "medical"] as const;
export const CORRECTION_CODES = ["present", "absent", "late", "leave", "medical"] as const;
export const CERT_TYPES = { bonafide: "Bonafide certificate", attendance: "Attendance certificate", fee_paid: "Fee-paid certificate" } as const;
export const GRIEVANCE_CATEGORIES = { teaching: "Teaching and classes", fees: "Fees and payments", facilities: "Facilities and safety", staff: "Staff behaviour", other: "Something else" } as const;
export const KIND_LABEL: Record<RequestKind, string> = { leave: "Leave", correction: "Attendance correction", certificate: "Certificate", grievance: "Complaint" };
export const STATUS_LABEL: Record<RequestStatus, string> = { pending: "Pending", approved: "Approved", rejected: "Rejected", withdrawn: "Withdrawn", closed: "Closed" };
const CODE_LABEL: Record<string, string> = { present: "present", absent: "absent", late: "late", leave: "leave", medical: "medical leave" };

export const MAX_LEAVE_DAYS = 31;
/** How far back a leave may start and a class may be corrected, in days. */
export const REQUEST_BACK_DAYS = 30;
export const MAX_LEAVE_AHEAD_DAYS = 180;
/** A requester can have this many open requests at once (stops a form from being used to flood the inbox). */
export const MAX_PENDING_PER_USER = 20;
/** Teachers can change a marked class for the last 7 days (phase D); an approval that would change an older one needs an admin. */
const TEACHER_EDIT_DAYS = 7;

type Req = typeof serviceRequests.$inferSelect;

const text = (v: unknown, max: number, label: string, required = false): string => {
  const t = typeof v === "string" ? v.replace(/\u0000/g, "").trim() : "";
  if (required && t.length < 3) throw new UserError(`Please write ${label} (at least a few words).`);
  if (t.length > max) throw new UserError(`${label[0].toUpperCase()}${label.slice(1)} is too long (up to ${max} characters).`);
  return t;
};

const dayList = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};
const shortNo = (id: string) => id.slice(0, 8).toUpperCase();

// ---------------------------------------------------------------------------------------------
// Making a request
// ---------------------------------------------------------------------------------------------
/** The learner this request is about, through the one family gate. A student is always themselves; a parent must name a child linked to them. */
async function subjectOf(db: DB, user: Requester, childId: string | null | undefined): Promise<StudentContext> {
  if (user.role !== "student" && user.role !== "parent") throw new AuthzError("Only students and parents can send requests.");
  if (user.role === "parent" && !isUuid(childId)) throw new UserError("Choose which child this is for.");
  const ctx = await viewerContext(db, user, user.role === "parent" ? childId : undefined);
  if (!ctx) throw new AuthzError(user.role === "parent" ? "You can only send requests for your own child." : "Your student record was not found.");
  return ctx;
}

async function assertRoomForOne(db: DB, userId: string) {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(serviceRequests).where(and(eq(serviceRequests.requestedBy, userId), eq(serviceRequests.status, "pending")));
  if (n >= MAX_PENDING_PER_USER) throw new UserError(`You already have ${MAX_PENDING_PER_USER} requests waiting. Wait for a reply or withdraw one first.`);
}

/** Teachers who should hear about a new request: the teachers of the student's active batches (or one batch). */
async function teachersOf(db: DB, studentId: string, batchId?: string | null): Promise<string[]> {
  const rows = batchId
    ? await db.select({ t: batchTeachers.teacherId }).from(batchTeachers).where(eq(batchTeachers.batchId, batchId))
    : await db
        .select({ t: batchTeachers.teacherId })
        .from(batchTeachers)
        .innerJoin(enrolments, and(eq(enrolments.batchId, batchTeachers.batchId), eq(enrolments.studentId, studentId), eq(enrolments.status, "active")));
  return [...new Set(rows.map((r) => r.t))];
}

type NewRequest = {
  kind: RequestKind;
  ctx: StudentContext;
  user: Requester;
  subtype: string;
  fromCode?: string;
  fromDate?: string | null;
  toDate?: string | null;
  batchId?: string | null;
  sheetId?: string | null;
  reason: string;
  note?: string;
  title: string;
  summary: string;
};

async function insertRequest(db: DB, n: NewRequest, ip: string): Promise<{ id: string }> {
  const teacherIds = n.kind === "leave" || n.kind === "correction" ? await teachersOf(db, n.ctx.studentId, n.batchId) : [];
  const id = await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    const [row] = await tx
      .insert(serviceRequests)
      .values({
        kind: n.kind,
        branchId: n.ctx.branchId,
        studentId: n.ctx.studentId,
        batchId: n.batchId ?? null,
        sheetId: n.sheetId ?? null,
        requestedBy: n.user.id,
        requestedByName: n.user.name,
        subtype: n.subtype,
        fromCode: n.fromCode ?? "",
        fromDate: n.fromDate ?? null,
        toDate: n.toDate ?? null,
        reason: n.reason,
        note: n.note ?? "",
      })
      .returning({ id: serviceRequests.id });
    // Approvers hear about it in the same transaction (teachers of the class, the branch's admins and the owner).
    await notifyRequestNew(tx, { userId: n.user.id, userName: n.user.name }, { branchId: n.ctx.branchId, title: n.title, body: n.summary, teacherIds });
    return row.id;
  });
  await audit(db, { userId: n.user.id, userName: n.user.name, branchId: n.ctx.branchId, action: "service.create", entity: "service_request", entityId: id, details: { kind: n.kind, studentId: n.ctx.studentId, subtype: n.subtype, from: n.fromDate ?? null, to: n.toDate ?? null }, ip });
  return { id };
}

const fmt = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

export async function createLeaveRequest(db: DB, user: Requester, input: { childId?: string | null; from: string; to: string; kind: string; reason: string; note?: string }, ip = "") {
  const ctx = await subjectOf(db, user, input.childId);
  if (!(LEAVE_CODES as readonly string[]).includes(input.kind)) throw new UserError("Choose leave or medical.");
  if (!isRealDate(input.from) || !isRealDate(input.to)) throw new UserError("Enter real dates.");
  if (input.to < input.from) throw new UserError("The last day cannot be before the first day.");
  const today = todayIST();
  if (input.from < addDays(today, -REQUEST_BACK_DAYS)) throw new UserError(`Leave can start at most ${REQUEST_BACK_DAYS} days back. Ask the centre directly for older dates.`);
  if (input.to > addDays(today, MAX_LEAVE_AHEAD_DAYS)) throw new UserError("That is too far ahead.");
  if (dayList(input.from, input.to).length > MAX_LEAVE_DAYS) throw new UserError(`One request can cover at most ${MAX_LEAVE_DAYS} days. Send a second one for the rest.`);
  if (!ctx.batchIds.length) throw new UserError("This student is not enrolled in any batch.");
  const reason = text(input.reason, 500, "the reason", true);
  const note = text(input.note, 500, "the note");
  await assertRoomForOne(db, user.id);
  const label = input.kind === "medical" ? "Medical leave" : "Leave";
  return insertRequest(db, { kind: "leave", ctx, user, subtype: input.kind, fromDate: input.from, toDate: input.to, reason, note, title: `${label} request: ${ctx.name}`, summary: input.from === input.to ? `${fmt(input.from)}` : `${fmt(input.from)} to ${fmt(input.to)}` }, ip);
}

/** The classes a student could ask to have corrected: marked sheets of their batches in the last 30 days, with the mark each one holds now. */
export async function correctableClasses(db: DB, ctx: StudentContext, today = todayIST()) {
  const rows = await db
    .select({
      sheetId: attendanceSheets.id,
      batchId: attendanceSheets.batchId,
      batchName: batches.name,
      date: attendanceSheets.sheetDate,
      code: attendanceExceptions.code,
    })
    .from(attendanceSheets)
    .innerJoin(batches, eq(batches.id, attendanceSheets.batchId))
    .leftJoin(attendanceExceptions, and(eq(attendanceExceptions.sheetId, attendanceSheets.id), eq(attendanceExceptions.studentId, ctx.studentId)))
    .where(and(eq(attendanceSheets.counts, true), eq(attendanceSheets.branchId,ctx.branchId),
      sql`(${ctx.studentId}::uuid,${attendanceSheets.branchId}) in ${sheetMembers(sql`${attendanceSheets.batchId}`,sql`${attendanceSheets.sheetDate}`,sql`${attendanceSheets.occurrenceId}`)}`,
      sql`${attendanceSheets.sheetDate} between ${addDays(today, -REQUEST_BACK_DAYS)}::date and ${today}::date`))
    .orderBy(desc(attendanceSheets.sheetDate), desc(attendanceSheets.createdAt))
    .limit(60);
  return rows.map((r) => ({ ...r, current: (r.code ?? "present") as string }));
}

export async function createCorrectionRequest(db: DB, user: Requester, input: { childId?: string | null; sheetId: string; to: string; reason: string }, ip = "") {
  const ctx = await subjectOf(db, user, input.childId);
  if (!(CORRECTION_CODES as readonly string[]).includes(input.to)) throw new UserError("Choose the mark you are asking for.");
  if (!isUuid(input.sheetId)) throw new UserError("Choose a class.");
  const reason = text(input.reason, 500, "the reason", true);
  const today = todayIST();
  const klass = (await correctableClasses(db, ctx, today)).find((c) => c.sheetId === input.sheetId);
  if (!klass) throw new UserError("That class cannot be corrected: it must be a counted class of yours from the last 30 days.");
  if (klass.current === input.to) throw new UserError(`That class is already marked ${CODE_LABEL[klass.current]}.`);
  await assertRoomForOne(db, user.id);
  try {
    return await insertRequest(
      db,
      { kind: "correction", ctx, user, subtype: input.to, fromCode: klass.current, fromDate: klass.date, toDate: klass.date, batchId: klass.batchId, sheetId: klass.sheetId, reason, title: `Attendance correction: ${ctx.name}`, summary: `${klass.batchName}, ${fmt(klass.date)}: ${CODE_LABEL[klass.current]} to ${CODE_LABEL[input.to]}` },
      ip,
    );
  } catch (e) {
    // The unique index (one open correction per student and class) is what makes a double click or two parents asking at once a no-op.
    if (/service_requests_one_correction_uq|duplicate key/i.test(String((e as Error)?.message) + String((e as { cause?: Error })?.cause?.message))) throw new UserError("You already have a waiting correction for that class.");
    throw e;
  }
}

export async function createCertificateRequest(db: DB, user: Requester, input: { childId?: string | null; type: string; purpose?: string }, ip = "") {
  const ctx = await subjectOf(db, user, input.childId);
  if (!(input.type in CERT_TYPES)) throw new UserError("Choose a certificate.");
  const reason = text(input.purpose, 300, "the purpose");
  await assertRoomForOne(db, user.id);
  const label = CERT_TYPES[input.type as keyof typeof CERT_TYPES];
  return insertRequest(db, { kind: "certificate", ctx, user, subtype: input.type, reason, title: `${label} requested: ${ctx.name}`, summary: reason || label }, ip);
}

export async function createGrievance(db: DB, user: Requester, input: { childId?: string | null; category: string; text: string }, ip = "") {
  const ctx = await subjectOf(db, user, input.childId);
  if (!(input.category in GRIEVANCE_CATEGORIES)) throw new UserError("Choose a category.");
  const reason = text(input.text, 1500, "your complaint", true);
  await assertRoomForOne(db, user.id);
  // The complaint text stays out of the notification: staff open the request to read it.
  return insertRequest(db, { kind: "grievance", ctx, user, subtype: input.category, reason, title: `New complaint: ${ctx.name}`, summary: GRIEVANCE_CATEGORIES[input.category as keyof typeof GRIEVANCE_CATEGORIES] }, ip);
}

/** The requester takes a request back while it is still pending. One conditional UPDATE, so it cannot race a decision. */
export async function withdrawRequest(db: DB, user: Requester, id: string, ip = "") {
  if (!isUuid(id)) throw new UserError("Request not found.");
  const [row] = await db
    .update(serviceRequests)
    .set({ status: "withdrawn", updatedAt: new Date() })
    .where(and(eq(serviceRequests.id, id), eq(serviceRequests.requestedBy, user.id), eq(serviceRequests.status, "pending")))
    .returning({ id: serviceRequests.id, kind: serviceRequests.kind, branchId: serviceRequests.branchId, studentId: serviceRequests.studentId });
  if (!row) throw new UserError("Only your own request that is still waiting can be withdrawn.");
  await audit(db, { userId: user.id, userName: user.name, branchId: row.branchId, action: "service.withdraw", entity: "service_request", entityId: id, details: { kind: row.kind, studentId: row.studentId }, ip });
}

// ---------------------------------------------------------------------------------------------
// The requester's list
// ---------------------------------------------------------------------------------------------
export type RequestRow = {
  id: string;
  kind: RequestKind;
  status: RequestStatus;
  subtype: string;
  studentName: string;
  fromDate: string | null;
  toDate: string | null;
  fromCode: string;
  reason: string;
  note: string;
  decisionNote: string;
  decidedByName: string;
  decidedAt: Date | null;
  createdAt: Date;
  result: Record<string, unknown>;
  requestedByName: string;
};

const rowOf = (r: Req, studentName: string): RequestRow => ({
  id: r.id,
  kind: r.kind,
  status: r.status,
  subtype: r.subtype,
  studentName,
  fromDate: r.fromDate,
  toDate: r.toDate,
  fromCode: r.fromCode,
  reason: r.reason,
  note: r.note,
  decisionNote: r.decisionNote,
  decidedByName: r.decidedByName,
  decidedAt: r.decidedAt,
  createdAt: r.createdAt,
  result: (r.result ?? {}) as Record<string, unknown>,
  requestedByName: r.requestedByName,
});

/** The requests this login made, newest first. Only this login's rows ever match (the id is the session's, never the form's). */
export async function listMyRequests(db: DB, userId: string, opts: { cursor?: string | null; size?: number } = {}): Promise<Page<RequestRow>> {
  const size = pageSize(opts.size ?? 15);
  const cur = decodeCursor(opts.cursor, 2);
  const r = serviceRequests;
  const rows = await db
    .select({ r, studentName: students.name, createdText: sql<string>`${r.createdAt}::text` })
    .from(r)
    .innerJoin(students, eq(students.id, r.studentId))
    .where(and(eq(r.requestedBy, userId), afterCursor([sql`${r.createdAt}`, sql`${r.id}`], cur, "desc", ["timestamptz", "uuid"])))
    .orderBy(desc(r.createdAt), desc(r.id))
    .limit(size + 1);
  const page = finishPage(rows, size, (x) => [x.createdText, x.r.id]);
  return { ...page, rows: page.rows.map((x) => rowOf(x.r, x.studentName)) };
}

// ---------------------------------------------------------------------------------------------
// Staff: who sees what
// ---------------------------------------------------------------------------------------------
const STAFF: Role[] = ["super_admin", "branch_admin", "teacher"];
const r_ = serviceRequests;

/**
 * Requests the caller may see. Admins: their branches (the owner: all). A teacher: leave requests of students actively enrolled in a batch they
 * teach, and correction requests for a class of a batch they teach; never certificates or complaints.
 */
function visible(scope: Scope) {
  if (!STAFF.includes(scope.role)) return sql`false`;
  const branch = branchCond(scope, r_.branchId);
  if (scope.role !== "teacher") return branch ?? sql`true`;
  return and(
    branch,
    sql`(
      (${r_.kind} = 'leave' and exists (select 1 from enrolments en join batch_teachers bt on bt.batch_id = en.batch_id where en.student_id = ${r_.studentId} and en.status = 'active' and bt.teacher_id = ${scope.userId}::uuid))
      or (${r_.kind} = 'correction' and ${r_.batchId} in (select bt2.batch_id from batch_teachers bt2 where bt2.teacher_id = ${scope.userId}::uuid))
    )`,
  );
}

export type QueueFilter = { status?: "pending" | "decided" | "all"; kind?: RequestKind | null; cursor?: string | null; size?: number };

/** The approval inbox. Pending ones oldest first (so nothing waits forever), decided ones newest first. Keyset-paged. */
export async function listApprovalQueue(db: DB, scope: Scope, f: QueueFilter = {}): Promise<Page<RequestRow>> {
  const size = pageSize(f.size ?? 20);
  const cur = decodeCursor(f.cursor, 2);
  const status = f.status ?? "pending";
  const asc_ = status === "pending";
  const rows = await db
    .select({ r: r_, studentName: students.name, createdText: sql<string>`${r_.createdAt}::text` })
    .from(r_)
    .innerJoin(students, eq(students.id, r_.studentId))
    .where(
      and(
        visible(scope),
        status === "pending" ? eq(r_.status, "pending") : status === "decided" ? sql`${r_.status} <> 'pending'` : undefined,
        f.kind ? eq(r_.kind, f.kind) : undefined,
        afterCursor([sql`${r_.createdAt}`, sql`${r_.id}`], cur, asc_ ? "asc" : "desc", ["timestamptz", "uuid"]),
      ),
    )
    .orderBy(asc_ ? asc(r_.createdAt) : desc(r_.createdAt), asc_ ? asc(r_.id) : desc(r_.id))
    .limit(size + 1);
  const page = finishPage(rows, size, (x) => [x.createdText, x.r.id]);
  return { ...page, rows: page.rows.map((x) => rowOf(x.r, x.studentName)) };
}

/** Pending requests the caller can decide, capped at 100 (for the sidebar badge). */
export async function pendingRequestCount(db: DB, scope: Scope): Promise<number> {
  if (!STAFF.includes(scope.role)) return 0;
  const res = await db.execute(sql`select count(*)::int as n from (select 1 from service_requests where ${and(visible(scope), eq(r_.status, "pending"))} limit 100) x`);
  return Number(rowsOf<{ n: number }>(res)[0]?.n ?? 0);
}

export type StaffRequest = RequestRow & {
  kind: RequestKind;
  studentId: string;
  className: string;
  branchId: string;
  branchName: string;
  batchName: string;
  sheetDate: string | null;
  /** Correction: the mark the class holds now. */
  currentCode: string | null;
  canDecide: boolean;
};

/** One request for staff. Null (never the row) when it is outside the caller's reach. */
export async function getStaffRequest(db: DB, scope: Scope, id: string): Promise<StaffRequest | null> {
  if (!isUuid(id)) return null;
  const [x] = await db
    .select({ r: r_, studentName: students.name, className: students.className, branchName: branches.name, batchName: sql<string>`coalesce(${batches.name}, '')` })
    .from(r_)
    .innerJoin(students, eq(students.id, r_.studentId))
    .innerJoin(branches, eq(branches.id, r_.branchId))
    .leftJoin(batches, eq(batches.id, r_.batchId))
    .where(and(eq(r_.id, id), visible(scope)));
  if (!x) return null;
  let currentCode: string | null = null;
  if (x.r.kind === "correction" && x.r.sheetId) {
    const [m] = await db.select({ code: attendanceExceptions.code }).from(attendanceExceptions).where(and(eq(attendanceExceptions.sheetId, x.r.sheetId), eq(attendanceExceptions.studentId, x.r.studentId)));
    currentCode = m?.code ?? "present";
  }
  return { ...rowOf(x.r, x.studentName), studentId: x.r.studentId, className: x.className, branchId: x.r.branchId, branchName: x.branchName, batchName: x.batchName, sheetDate: x.r.kind === "correction" ? x.r.fromDate : null, currentCode, canDecide: x.r.status === "pending" };
}

// ---------------------------------------------------------------------------------------------
// Deciding
// ---------------------------------------------------------------------------------------------
const lockKey = (batchId: string, date: string) => `gc-attendance:${batchId}:${date}`;

/** The same per-class advisory lock `saveSheet` takes, in sorted order so two decisions touching the same classes cannot deadlock. */
async function lockClasses(tx: DB, pairs: { batchId: string; date: string }[]) {
  const keys = [...new Set(pairs.map((p) => lockKey(p.batchId, p.date)))].sort();
  if (!keys.length) return;
  // One statement for all of them (a month-long leave over two batches is 62 locks, and every round trip counts on the live database). The inner
  // ORDER BY keeps a subquery from being flattened, so the locks are taken in key order.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(x.k)) from (select v.k from (values ${sql.join(keys.map((k) => sql`(${k}::text)`), sql`, `)}) v(k) order by v.k) x`);
}

function assertTeacherMayEdit(scope: Scope, dates: string[], today: string) {
  if (scope.role === "teacher" && dates.some((d) => d < addDays(today, -TEACHER_EDIT_DAYS))) {
    throw new AuthzError(`Teachers can change attendance only for the last ${TEACHER_EDIT_DAYS} days. Ask an admin to decide this request.`);
  }
}

export type LeaveResult = { changed: number; keptPresent: number; keptOther: number; notHeld: number; days: number };

/**
 * Applies an approved leave for one student, inside the deciding transaction (the caller has already won the decision):
 *  - a class in the range that already has a sheet: an `absent` mark becomes the leave code; `present` and `late` stay (the student was there), and an
 *    existing leave or medical mark stays as it is;
 *  - a class with no sheet yet (a future class, or one nobody has marked): nothing to change now, the student is pre-marked for that date
 *    (`attendance_premarks`), and the mark page starts them as leave or medical, so the teacher sees it and saves it;
 *  - a class that was cancelled or moved away never has a sheet and never counts, so the leave has nothing to do with it (reported as `notHeld`).
 * Then the monthly summary is rebuilt for every batch-month that changed.
 */
async function applyLeave(tx: DB, scope: Scope, r: Req, today: string): Promise<LeaveResult> {
  const code = r.subtype === "medical" ? "medical" : "leave";
  const from = r.fromDate!;
  const to = r.toDate!;
  const days = dayList(from, to);
  const mine = await tx
    .select({ batchId: enrolments.batchId })
    .from(enrolments)
    .innerJoin(batches, eq(batches.id, enrolments.batchId))
    .where(and(eq(enrolments.studentId, r.studentId), eq(enrolments.status, "active"), isNull(batches.deletedAt)));
  const previous = rowsOf<{id:string}>(await tx.execute(sql`select distinct batch_id id from attendance_sheets
    where branch_id=${r.branchId} and sheet_date between ${from}::date and ${to}::date and transfer_roster->>${r.studentId}::text='true'`));
  const batchIds = [...new Set([...mine.map(m=>m.batchId), ...previous.map(m=>m.id)])];
  const out: LeaveResult = { changed: 0, keptPresent: 0, keptOther: 0, notHeld: 0, days: days.length };
  if (batchIds.length) {
    await lockClasses(tx, batchIds.flatMap((b) => days.map((d) => ({ batchId: b, date: d }))));
    const ids = sql.join(batchIds.map((b) => sql`${b}::uuid`), sql`, `);
    const sheets = rowsOf<{ id: string; batch_id: string; sheet_date: string; code: string | null }>(
      await tx.execute(sql`
        select sh.id, sh.batch_id, sh.sheet_date::text as sheet_date, x.code::text as code
        from attendance_sheets sh
        join lateral ${sheetMembers(sql`sh.batch_id`,sql`sh.sheet_date`,sql`sh.occurrence_id`)} e on e.student_id=${r.studentId}::uuid and e.branch_id=sh.branch_id
        left join attendance_exceptions x on x.sheet_id = sh.id and x.student_id = ${r.studentId}::uuid
        where sh.batch_id in (${ids}) and sh.sheet_date between ${from}::date and ${to}::date`),
    );
    const change = sheets.filter((s) => s.code === "absent");
    out.keptPresent = sheets.filter((s) => s.code === null || s.code === "late").length;
    out.keptOther = sheets.filter((s) => s.code === "leave" || s.code === "medical").length;
    assertTeacherMayEdit(scope, change.map((s) => s.sheet_date), today);
    if (change.length) {
      await tx.execute(sql`
        update attendance_exceptions set code = ${code}::attendance_code
        where student_id = ${r.studentId}::uuid and code = 'absent' and sheet_id in (${sql.join(change.map((s) => sql`${s.id}::uuid`), sql`, `)})`);
      out.changed = change.length;
      const months = new Map(change.map((s) => [`${s.batch_id}:${s.sheet_date.slice(0, 7)}`, { batchId: s.batch_id, month: s.sheet_date.slice(0, 7) }]));
      for (const m of [...months.values()].sort((a, b) => (a.batchId + a.month).localeCompare(b.batchId + b.month))) await rebuildMonthly(tx, m.batchId, m.month);
    }
    const nh = rowsOf<{ n: number }>(await tx.execute(sql`select count(*)::int as n from timetable_occurrences where batch_id in (${ids}) and date between ${from}::date and ${to}::date and status in ('cancelled', 'rescheduled')`));
    out.notHeld = Number(nh[0]?.n ?? 0);
  }
  // Every day of the range is pre-marked, so a class that is added or marked later still starts the student as on leave.
  await tx.execute(sql`
    insert into attendance_premarks (student_id, date, branch_id, code, request_id)
    select ${r.studentId}::uuid, d::date, ${r.branchId}::uuid, ${code}, ${r.id}::uuid
    from generate_series(${from}::date, ${to}::date, interval '1 day') d
    on conflict (student_id, date) do update set code = excluded.code, request_id = excluded.request_id`);
  return out;
}

export type CorrectionResult = { from: string; to: string; date: string };

/** Applies an approved correction: exactly that student's mark on exactly that sheet, then the batch-month summary is rebuilt. */
async function applyCorrection(tx: DB, scope: Scope, r: Req, today: string): Promise<CorrectionResult> {
  const [sheet] = await tx.select().from(attendanceSheets).where(eq(attendanceSheets.id, r.sheetId!));
  if (!sheet) throw new UserError("The class sheet for this request no longer exists.");
  assertTeacherMayEdit(scope, [sheet.sheetDate], today);
  await lockClasses(tx, [{ batchId: sheet.batchId, date: sheet.sheetDate }]);
  const [on] = rowsOf<{student_id:string}>(await tx.execute(sql`select student_id from
    ${sheetMembers(sql`${sheet.batchId}::uuid`,sql`${sheet.sheetDate}::date`,sql`${sheet.occurrenceId}::uuid`)} roster
    where student_id=${r.studentId} and branch_id=${sheet.branchId}`));
  if (!on) throw new UserError("The student was not on this class's list, so the mark cannot be changed.");
  const [now] = await tx.select({ code: attendanceExceptions.code }).from(attendanceExceptions).where(and(eq(attendanceExceptions.sheetId, sheet.id), eq(attendanceExceptions.studentId, r.studentId)));
  const to = r.subtype;
  if (to === "present") await tx.delete(attendanceExceptions).where(and(eq(attendanceExceptions.sheetId, sheet.id), eq(attendanceExceptions.studentId, r.studentId)));
  else
    await tx
      .insert(attendanceExceptions)
      .values({ sheetId: sheet.id, studentId: r.studentId, code: to as "absent" | "late" | "leave" | "medical" })
      .onConflictDoUpdate({ target: [attendanceExceptions.sheetId, attendanceExceptions.studentId], set: { code: to as "absent" | "late" | "leave" | "medical" } });
  await tx.update(attendanceSheets).set({ updatedAt: new Date() }).where(eq(attendanceSheets.id, sheet.id));
  await rebuildMonthly(tx, sheet.batchId, sheet.sheetDate.slice(0, 7));
  return { from: now?.code ?? "present", to, date: sheet.sheetDate };
}

/** A certificate's content, frozen at the moment it is approved so a printout never changes afterwards. */
export type CertificateData = {
  type: keyof typeof CERT_TYPES;
  studentName: string;
  className: string;
  guardianName: string;
  branchName: string;
  branchAddress: string;
  branchPhone: string;
  batches: string[];
  issuedOn: string;
  attendance?: { classes: number; attended: number; percent: number | null };
  fees?: { totalPaise: number; paidPaise: number; balancePaise: number };
};

async function buildCertificate(tx: DB, scope: Scope, r: Req, today: string): Promise<CertificateData> {
  const [s] = await tx.select({ name: students.name, className: students.className, guardianName: students.guardianName }).from(students).where(eq(students.id, r.studentId));
  const [b] = await tx.select({ name: branches.name, address: branches.address, phone: branches.phone }).from(branches).where(eq(branches.id, r.branchId));
  const bn = await tx
    .select({ name: batches.name })
    .from(enrolments)
    .innerJoin(batches, eq(batches.id, enrolments.batchId))
    .where(and(eq(enrolments.studentId, r.studentId), eq(enrolments.status, "active"), isNull(batches.deletedAt)))
    .orderBy(asc(batches.name));
  const out: CertificateData = { type: r.subtype as CertificateData["type"], studentName: s.name, className: s.className, guardianName: s.guardianName, branchName: b.name, branchAddress: b.address, branchPhone: b.phone, batches: bn.map((x) => x.name), issuedOn: today };
  if (r.subtype === "attendance") {
    const t = rowsOf<{ classes: number; present: number; late: number; absent: number; leave: number; medical: number }>(
      await tx.execute(sql`select coalesce(sum(classes),0)::int as classes, coalesce(sum(present),0)::int as present, coalesce(sum(late),0)::int as late, coalesce(sum(absent),0)::int as absent, coalesce(sum(leave),0)::int as leave, coalesce(sum(medical),0)::int as medical from attendance_monthly where student_id = ${r.studentId}::uuid`),
    )[0];
    out.attendance = { classes: Number(t.classes), attended: Number(t.present) + Number(t.late) + Number(t.leave) + Number(t.medical), percent: attendancePercent(Number(t.present), Number(t.late), Number(t.absent), Number(t.leave), Number(t.medical)) };
  }
  if (r.subtype === "fee_paid") {
    const rows = (await listStudentFees(tx, scope, r.studentId)).filter((x) => x.status === "active");
    out.fees = { totalPaise: rows.reduce((a, x) => a + x.totalFeePaise, 0), paidPaise: rows.reduce((a, x) => a + x.netPaidPaise, 0), balancePaise: rows.reduce((a, x) => a + x.balancePaise, 0) };
  }
  return out;
}

const DECISION_STATUS: Record<Decision, RequestStatus> = { approve: "approved", reject: "rejected", close: "closed" };
const ALLOWED: Record<RequestKind, Decision[]> = { leave: ["approve", "reject"], correction: ["approve", "reject"], certificate: ["approve", "reject"], grievance: ["close"] };

/**
 * Approves, rejects or closes a request. Visibility is checked first (a request outside the caller's reach is "not found", never "forbidden", so ids
 * cannot be probed). A reject needs a note and a complaint needs a reply to be closed. Everything else, including the audit row and the message to the
 * requester, happens in one transaction behind the conditional UPDATE that only one decider can win.
 */
export async function decideRequest(db: DB, scope: Scope, id: string, input: { action: string; note?: string }, ip = ""): Promise<{ status: RequestStatus; result: Record<string, unknown> }> {
  if (!STAFF.includes(scope.role)) throw new AuthzError();
  const cur = await getStaffRequest(db, scope, id);
  if (!cur) throw new UserError("Request not found.");
  const action = input.action as Decision;
  if (!ALLOWED[cur.kind].includes(action)) throw new UserError(cur.kind === "grievance" ? "A complaint is answered and closed." : "Choose approve or reject.");
  const note = text(input.note, 1000, "the note", action !== "approve");
  const today = todayIST();
  const decided = await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    const [won] = await tx
      .update(serviceRequests)
      .set({ status: DECISION_STATUS[action], decidedBy: scope.userId, decidedByName: scope.userName, decidedAt: new Date(), decisionNote: note, updatedAt: new Date() })
      .where(and(eq(serviceRequests.id, id), eq(serviceRequests.status, "pending")))
      .returning();
    if (!won) throw new UserError("This request was already decided or withdrawn.");
    let result: Record<string, unknown> = {};
    if (action === "approve" && won.kind === "leave") result = await applyLeave(tx, scope, won, today);
    else if (action === "approve" && won.kind === "correction") result = await applyCorrection(tx, scope, won, today);
    else if (action === "approve" && won.kind === "certificate") result = { certificate: await buildCertificate(tx, scope, won, today) };
    if (Object.keys(result).length) await tx.update(serviceRequests).set({ result }).where(eq(serviceRequests.id, id));
    await audit(tx, { userId: scope.userId, userName: scope.userName, branchId: won.branchId, action: `service.${action}`, entity: "service_request", entityId: id, details: { kind: won.kind, studentId: won.studentId, ...(won.kind === "certificate" ? {} : result) }, ip });
    const verb = action === "approve" ? "approved" : action === "reject" ? "not approved" : "answered";
    await notifyRequestDecided(tx, { userId: scope.userId, userName: scope.userName }, {
      branchId: won.branchId,
      requesterId: won.requestedBy,
      studentId: won.studentId,
      title: `${KIND_LABEL[won.kind]} request ${verb}`,
      body: [subjectLine(won), note && `Note from ${scope.userName}: ${note}`].filter(Boolean).join("\n"),
    });
    return { status: won.status, result };
  });
  return decided;
}

function subjectLine(r: Pick<Req, "kind" | "subtype" | "fromDate" | "toDate" | "fromCode">): string {
  if (r.kind === "leave") return `${r.subtype === "medical" ? "Medical leave" : "Leave"}, ${r.fromDate === r.toDate ? fmt(r.fromDate!) : `${fmt(r.fromDate!)} to ${fmt(r.toDate!)}`}`;
  if (r.kind === "correction") return `Attendance on ${fmt(r.fromDate!)}: ${CODE_LABEL[r.fromCode] ?? r.fromCode} to ${CODE_LABEL[r.subtype] ?? r.subtype}`;
  if (r.kind === "certificate") return CERT_TYPES[r.subtype as keyof typeof CERT_TYPES] ?? "Certificate";
  return GRIEVANCE_CATEGORIES[r.subtype as keyof typeof GRIEVANCE_CATEGORIES] ?? "Complaint";
}
export { subjectLine };

// ---------------------------------------------------------------------------------------------
// Certificates
// ---------------------------------------------------------------------------------------------
/**
 * The certificate of an approved request, for the person who asked or for an admin of that branch (the owner: any). Null for anyone else and for a
 * request that is not an approved certificate.
 */
export async function getCertificate(db: DB, who: { id: string; role: Role; scope?: Scope }, id: string): Promise<{ no: string; data: CertificateData; issuedBy: string } | null> {
  if (!isUuid(id)) return null;
  const [r] = await db.select().from(serviceRequests).where(and(eq(serviceRequests.id, id), eq(serviceRequests.kind, "certificate"), eq(serviceRequests.status, "approved")));
  if (!r) return null;
  const staff = who.scope && (who.role === "super_admin" || who.role === "branch_admin") && (who.scope.all || who.scope.branchIds.includes(r.branchId));
  if (r.requestedBy !== who.id && !staff) return null;
  const data = (r.result as { certificate?: CertificateData }).certificate;
  return data ? { no: shortNo(r.id), data, issuedBy: r.decidedByName } : null;
}
