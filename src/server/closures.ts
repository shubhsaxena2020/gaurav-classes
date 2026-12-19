import { and, asc, desc, eq, gte, isNull, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { DB } from "@/db";
import { batches, closures, timetableExceptions, timetableOccurrences, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { formatDate, isRealDate, todayIST } from "@/lib/money";
import { isUuid } from "./access";
import { notifyClosure } from "./notifications";
import { dayLabel, daysBetween, ensureOccurrences, LOCK, MAX_WINDOW_DAYS, snapshot, timeLabel } from "./occurrences";
import { assertLiveBranch } from "./live-branch";
import { assertBranch, branchCond, inScope, type Scope } from "./scope";
import { chunk, clashesFor, refuseWith, rowsOf, valuesRows, withAttendance, type Placed } from "./schedule-group";

/**
 * Holiday / closure calendar (ERP-STUDY 3.3 "Holiday / closure"). A closure is a date or date range, for one branch or for every branch. Publishing it
 * cancels exactly the classes of that scope and range through the phase B exception machinery (one `cancel` exception per class, all under the
 * closure's id), and classes generated LATER inside the range are born cancelled (the generator reads published closures). Undoing the closure
 * restores every class it cancelled, in one step, or refuses cleanly and changes nothing.
 */
export const CLOSURE_KINDS = { holiday: "Holiday", exam: "Exam period", weather: "Weather", event: "Event" } as const;
export type ClosureKind = keyof typeof CLOSURE_KINDS;
export const isClosureKind = (s: unknown): s is ClosureKind => typeof s === "string" && s in CLOSURE_KINDS;

/** Closures are limited to one generator window, so a closure always cancels classes that exist now. */
export const MAX_CLOSURE_DAYS = MAX_WINDOW_DAYS;
const MAX_AHEAD_DAYS = 366;

export type ClosureInput = { branchId: string | null; dateFrom: string; dateTo: string; title: string; kind: ClosureKind; note?: string };
type Clean = { branchId: string | null; dateFrom: string; dateTo: string; title: string; kind: ClosureKind; note: string };

function clean(scope: Scope, i: ClosureInput): Clean {
  if (scope.role !== "super_admin" && scope.role !== "branch_admin") throw new AuthzError("Only admins can manage closures.");
  const branchId = i.branchId && isUuid(i.branchId) ? i.branchId : null;
  if (i.branchId && !branchId) throw new UserError("Branch not found.");
  if (branchId === null && !scope.all) throw new AuthzError("Only a super admin can close every branch. Pick your branch.");
  if (branchId) assertBranch(scope, branchId);
  if (!isRealDate(i.dateFrom) || !isRealDate(i.dateTo)) throw new UserError("Pick valid dates.");
  const today = todayIST();
  if (i.dateFrom < today) throw new UserError("A closure must start today or later. Classes in the past cannot be cancelled.");
  if (i.dateTo < i.dateFrom) throw new UserError("The last day must not be before the first day.");
  if (daysBetween(i.dateFrom, i.dateTo) + 1 > MAX_CLOSURE_DAYS) throw new UserError(`A closure can cover at most ${MAX_CLOSURE_DAYS} days. Add a second closure for a longer break.`);
  if (daysBetween(today, i.dateTo) > MAX_AHEAD_DAYS) throw new UserError("That date is too far ahead.");
  const title = (i.title ?? "").trim().slice(0, 100);
  if (!title) throw new UserError("Enter a name for the closure, such as Diwali.");
  if (!isClosureKind(i.kind)) throw new UserError("Pick what kind of closure this is.");
  return { branchId, dateFrom: i.dateFrom, dateTo: i.dateTo, title, kind: i.kind, note: (i.note ?? "").trim().slice(0, 200) };
}

export type ClosureClass = { id: string; batchName: string; branchName: string; date: string; startMin: number; endMin: number; room: string; teacherName: string; status: string };
export type ClosurePreview = {
  /** Classes that would be cancelled. */
  total: number;
  /** The first 200 of them. */
  rows: ClosureClass[];
  batches: number;
  /** Families (students) who would be notified. */
  families: number;
  teachers: number;
  /** Classes in range that stay because attendance was already taken. */
  kept: ClosureClass[];
};

type Found = { o: typeof timetableOccurrences.$inferSelect; batchName: string; branchName: string; teacherName: string };

/** Every class in range and scope that is still live (scheduled, extra or completed), with whether attendance exists. Rows are locked when `lock`. */
async function inScopeClasses(tx: DB, c: Clean, lock: boolean): Promise<{ cancel: Found[]; kept: Found[] }> {
  const q = tx
    .select({ o: timetableOccurrences, batchName: batches.name, branchName: sql<string>`(select br.name from branches br where br.id = ${timetableOccurrences.branchId})`, teacherName: sql<string>`coalesce(${users.name}, '')` })
    .from(timetableOccurrences)
    .innerJoin(batches, eq(batches.id, timetableOccurrences.batchId))
    .leftJoin(users, eq(users.id, timetableOccurrences.teacherId))
    .where(
      and(
        c.branchId ? eq(timetableOccurrences.branchId, c.branchId) : undefined,
        sql`${timetableOccurrences.date} between ${c.dateFrom}::date and ${c.dateTo}::date`,
        sql`${timetableOccurrences.status} in ('scheduled', 'extra', 'completed')`,
      ),
    )
    .orderBy(asc(timetableOccurrences.date), asc(timetableOccurrences.startMin), asc(timetableOccurrences.id));
  const rows = (lock ? await q.for("update", { of: timetableOccurrences }) : await q) as Found[];
  const sheets = await withAttendance(tx, rows.map((r) => r.o.id));
  return { cancel: rows.filter((r) => r.o.status !== "completed" && !sheets.has(r.o.id)), kept: rows.filter((r) => r.o.status === "completed" || sheets.has(r.o.id)) };
}

const toRow = (f: Found): ClosureClass => ({ id: f.o.id, batchName: f.batchName, branchName: f.branchName, date: f.o.date, startMin: f.o.startMin, endMin: f.o.endMin, room: f.o.room, teacherName: f.teacherName, status: f.o.status });

/** Dry run: what a closure would cancel and who would be told. Writes nothing (apart from generating the classes of the range, which is idempotent). */
export async function previewClosure(db: DB, scope: Scope, input: ClosureInput): Promise<ClosurePreview> {
  const c = clean(scope, input);
  if (c.branchId) await assertLiveBranch(db, scope, c.branchId);
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await ensureOccurrences(tx, { from: c.dateFrom, to: c.dateTo, branchIds: c.branchId ? [c.branchId] : undefined });
    const { cancel, kept } = await inScopeClasses(tx, c, false);
    const batchIds = [...new Set(cancel.map((f) => f.o.batchId))];
    let families = 0;
    if (batchIds.length) {
      const res = await tx.execute<{ n: number }>(sql`
        select count(distinct en.student_id)::int as n from enrolments en join students s on s.id = en.student_id and s.active and s.deleted_at is null
        where en.status = 'active' and en.joined_on <= ${c.dateTo}::date and en.batch_id in (${sql.join(batchIds.map((b) => sql`${b}::uuid`), sql`, `)})`);
      families = Number(rowsOf<{ n: number }>(res)[0]?.n ?? 0);
    }
    return {
      total: cancel.length,
      rows: cancel.slice(0, 200).map(toRow),
      batches: batchIds.length,
      families,
      teachers: new Set(cancel.map((f) => f.o.teacherId).filter(Boolean)).size,
      kept: kept.slice(0, 50).map(toRow),
    };
  });
}

const reasonOf = (k: ClosureKind) => (k === "event" ? "other" : k);
const rangeText = (from: string, to: string) => (from === to ? dayLabel(from) : `${dayLabel(from)} to ${dayLabel(to)}`);

/**
 * Publishes a closure: the calendar row, one cancel exception per in-scope class, and ONE notice for the whole closure (one row per affected
 * student, parent link and teacher). Classes that already have attendance are left alone and counted as kept.
 */
export async function publishClosure(db: DB, scope: Scope, input: ClosureInput, ip = "") {
  const c = clean(scope, input);
  if (c.branchId) await assertLiveBranch(db, scope, c.branchId);
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.execute(LOCK);
    // The closure row comes first: classes generated from here on (by anyone) inside the range are born cancelled, and a reader that is generating the
    // same classes right now makes the generator below wait for it, so none can slip through as live.
    const [row] = await tx
      .insert(closures)
      .values({ branchId: c.branchId, dateFrom: c.dateFrom, dateTo: c.dateTo, title: c.title, kind: c.kind, note: c.note, createdBy: scope.userId, createdByName: scope.userName })
      .returning();
    // Born cancelled (generated now, after the row above): these already have their exception, tagged with this closure.
    await ensureOccurrences(tx, { from: c.dateFrom, to: c.dateTo, branchIds: c.branchId ? [c.branchId] : undefined });
    const { cancel, kept } = await inScopeClasses(tx, c, true);
    const reasonCode = reasonOf(c.kind);
    const exc = cancel.map((f) => ({ f, id: randomUUID() }));
    for (const part of chunk(exc, 400)) {
      await tx.insert(timetableExceptions).values(
        part.map(({ f, id }) => ({
          id,
          branchId: f.o.branchId,
          kind: "cancel" as const,
          occurrenceId: f.o.id,
          reasonCode,
          note: c.title.slice(0, 200),
          before: snapshot(f.o),
          targetVersion: f.o.version + 1,
          createdBy: scope.userId,
          createdByName: scope.userName,
          closureId: row.id,
        })),
      );
      await tx.execute(sql`
        update timetable_occurrences o set status = 'cancelled', exception_id = v.eid, version = o.version + 1, updated_at = now()
        from (values ${valuesRows(part.map(({ f, id }) => [f.o.id, id]), ["uuid", "uuid"])}) v(id, eid) where o.id = v.id`);
    }
    // Classes the generator just created already cancelled are part of the closure too.
    const generated = await tx.execute<{ n: number }>(sql`select count(*)::int as n from timetable_exceptions where closure_id = ${row.id}::uuid`);
    const cancelled = Number(rowsOf<{ n: number }>(generated)[0]?.n ?? 0);
    await audit(tx, { userId: scope.userId, userName: scope.userName, branchId: c.branchId, action: "closure.create", entity: "closure", entityId: row.id, details: { dateFrom: c.dateFrom, dateTo: c.dateTo, kind: c.kind, cancelled, kept: kept.length }, ip });
    let eventId: string | null = null;
    if (cancelled > 0) {
      const teacherIds = await closureTeachers(tx, row.id);
      eventId = await notifyClosure(tx, scope, {
        kind: "class_cancelled",
        closureId: row.id,
        branchId: c.branchId,
        title: `${CLOSURE_KINDS[c.kind]}: ${c.title}`,
        body: `No classes ${rangeText(c.dateFrom, c.dateTo)} (${c.title}).${c.note ? ` ${c.note}` : ""} Classes run as usual after that.`,
        startsOn: c.dateFrom,
        endsOn: c.dateTo,
        teacherIds,
      });
    }
    return { closureId: row.id, cancelled, kept: kept.length, eventId };
  });
}

async function closureTeachers(tx: DB, closureId: string): Promise<string[]> {
  const res = await tx.execute<{ id: string }>(sql`
    select distinct o.teacher_id as id from timetable_exceptions x join timetable_occurrences o on o.id = x.occurrence_id
    where x.closure_id = ${closureId}::uuid and o.teacher_id is not null`);
  return rowsOf<{ id: string }>(res).map((r) => r.id);
}

/**
 * Undoes a closure: every class it cancelled comes back as it was. Refused, with nothing changed, when any of those classes is in the past, has
 * since been changed, has attendance, or would now clash (someone took its room, teacher or time meanwhile). After an undo the closure no longer
 * cancels classes generated later.
 */
export async function revertClosure(db: DB, scope: Scope, closureId: string, ip = "") {
  if (scope.role !== "super_admin" && scope.role !== "branch_admin") throw new AuthzError("Only admins can undo a closure.");
  if (!isUuid(closureId)) throw new UserError("Closure not found.");
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.execute(LOCK);
    const [c] = await tx.select().from(closures).where(eq(closures.id, closureId)).for("update");
    if (!c || (c.branchId ? !inScope(scope, c.branchId) : !scope.all)) throw new UserError("Closure not found.");
    if (c.status !== "published") throw new UserError("This closure was already undone.");
    // Stop the generator cancelling new classes first, so nothing is generated cancelled while we restore.
    await tx.update(closures).set({ status: "reverted", revertedBy: scope.userId, revertedByName: scope.userName, revertedAt: new Date() }).where(eq(closures.id, c.id));
    const items = await tx
      .select({ e: timetableExceptions, o: timetableOccurrences, batchName: batches.name, teacherName: sql<string>`coalesce(${users.name}, '')` })
      .from(timetableExceptions)
      .innerJoin(timetableOccurrences, eq(timetableOccurrences.id, timetableExceptions.occurrenceId))
      .innerJoin(batches, eq(batches.id, timetableOccurrences.batchId))
      .leftJoin(users, eq(users.id, timetableOccurrences.teacherId))
      .where(and(eq(timetableExceptions.closureId, c.id), eq(timetableExceptions.status, "published")))
      .orderBy(asc(timetableOccurrences.id))
      .for("update", { of: [timetableOccurrences, timetableExceptions] });
    const today = todayIST();
    const sheets = await withAttendance(tx, items.map((i) => i.o.id));
    const problems: string[] = [];
    const label = (i: (typeof items)[number]) => `${i.batchName} ${dayLabel(i.o.date)} ${timeLabel(i.o.startMin, i.o.endMin)}`;
    for (const i of items) {
      if (i.o.date < today) problems.push(`${label(i)} is in the past, so it cannot be restored.`);
      else if (i.o.status !== "cancelled" || i.o.exceptionId !== i.e.id) problems.push(`${label(i)} was changed after the closure.`);
      else if (sheets.has(i.o.id)) problems.push(`${label(i)} already has attendance.`);
    }
    if (problems.length) refuseWith("The closure cannot be undone.", problems);
    const placed: Placed[] = items.map((i) => ({ key: i.o.id, date: i.o.date, branchId: i.o.branchId, batchId: i.o.batchId, batchName: i.batchName, teacherId: i.o.teacherId, teacherName: i.teacherName, room: i.o.room, startMin: i.o.startMin, endMin: i.o.endMin }));
    const clashes = await clashesFor(tx, placed, items.map((i) => i.o.id), { mutual: false });
    if (clashes.size) refuseWith("The closure cannot be undone because a restored class would now clash.", [...clashes.values()].flat());
    for (const part of chunk(items, 400)) {
      await tx.execute(sql`
        update timetable_occurrences o set status = v.st::occurrence_status, exception_id = nullif(v.prev, '')::uuid, version = o.version + 1, updated_at = now()
        from (values ${valuesRows(part.map((i) => [i.o.id, (i.e.before as { status?: string }).status ?? "scheduled", (i.e.before as { exceptionId?: string | null }).exceptionId ?? ""]), ["uuid", "text", "text"])}) v(id, st, prev) where o.id = v.id`);
      await tx.execute(sql`update timetable_exceptions set status = 'reverted', reverted_by = ${scope.userId}::uuid, reverted_by_name = ${scope.userName}, reverted_at = now() where id in (${sql.join(part.map((i) => sql`${i.e.id}::uuid`), sql`, `)})`);
    }
    await audit(tx, { userId: scope.userId, userName: scope.userName, branchId: c.branchId, action: "closure.revert", entity: "closure", entityId: c.id, details: { restored: items.length }, ip });
    let eventId: string | null = null;
    if (items.length) {
      eventId = await notifyClosure(tx, scope, {
        kind: "class_restored",
        closureId: c.id,
        branchId: c.branchId,
        title: `Closure cancelled: ${c.title}`,
        body: `Classes ${rangeText(c.dateFrom, c.dateTo)} will run as scheduled (${c.title} is no longer a closure).`,
        startsOn: c.dateFrom,
        endsOn: c.dateTo,
        teacherIds: [...new Set(items.map((i) => i.o.teacherId).filter((t): t is string => !!t))],
      });
    }
    return { restored: items.length, eventId };
  });
}

export type ClosureRow = {
  id: string;
  branchId: string | null;
  branchName: string;
  title: string;
  kind: ClosureKind;
  dateFrom: string;
  dateTo: string;
  note: string;
  status: "published" | "reverted";
  cancelled: number;
  createdByName: string;
  canUndo: boolean;
};

/** The calendar: closures ending today or later (and recent ones with `sinceDays`), for the caller's branches plus every-branch closures. Everyone on staff can read it. */
export async function listClosures(db: DB, scope: Scope, opts: { sinceDays?: number; limit?: number } = {}): Promise<ClosureRow[]> {
  if (!["super_admin", "branch_admin", "teacher"].includes(scope.role)) return [];
  const since = new Date(Date.now() - (opts.sinceDays ?? 0) * 86_400_000).toISOString().slice(0, 10);
  const rows = await db
    .select({
      c: closures,
      branchName: sql<string>`coalesce((select br.name from branches br where br.id = closures.branch_id), 'All branches')`,
      cancelled: sql<number>`(select count(*)::int from timetable_exceptions x where x.closure_id = closures.id and x.status = 'published')`,
    })
    .from(closures)
    .where(and(scope.all ? undefined : or(isNull(closures.branchId), branchCond(scope, closures.branchId)), gte(closures.dateTo, since)))
    .orderBy(asc(closures.dateFrom), desc(closures.createdAt))
    .limit(Math.min(opts.limit ?? 60, 200));
  const admin = scope.role === "super_admin" || scope.role === "branch_admin";
  return rows.map(({ c, branchName, cancelled }) => ({
    id: c.id,
    branchId: c.branchId,
    branchName,
    title: c.title,
    kind: c.kind,
    dateFrom: c.dateFrom,
    dateTo: c.dateTo,
    note: c.note,
    status: c.status,
    cancelled: Number(cancelled),
    createdByName: c.createdByName,
    canUndo: admin && c.status === "published" && (c.branchId ? inScope(scope, c.branchId) : scope.all),
  }));
}

export const closureRange = (c: { dateFrom: string; dateTo: string }) => (c.dateFrom === c.dateTo ? formatDate(c.dateFrom) : `${formatDate(c.dateFrom)} to ${formatDate(c.dateTo)}`);
