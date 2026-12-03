import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, branches, syllabusUnits, timetableOccurrences } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, isRealDate, todayIST } from "@/lib/money";
import { isUuid, workableBatch } from "./access";
import { afterCursor, decodeCursor, finishPage, pageSize, type Page } from "./paging";
import { branchCond, type Scope } from "./scope";

/**
 * Syllabus plan (ERP-STUDY row J). A batch has units, each for a subject with a target date; a teacher or admin of the batch marks a unit covered
 * (optionally against the class it was taught in). Progress, in one place:
 *   percent        = covered units / all units                      (what has actually been done)
 *   plannedPercent = units whose target date is today or earlier / all units   (what the plan expects by today)
 *   behind         = at least one unit is past its target date and not covered; `overdue` counts them.
 * Removed units leave every figure. Students and parents read percent and plannedPercent only.
 */
export type Progress = { total: number; covered: number; due: number; overdue: number };
export type ProgressView = Progress & { percent: number; plannedPercent: number; behind: boolean };

const pct = (n: number, d: number) => (d > 0 ? Math.round((n * 100) / d) : 0);
export const progressOf = (p: Progress): ProgressView => ({ ...p, percent: pct(p.covered, p.total), plannedPercent: pct(p.due, p.total), behind: p.overdue > 0 });

const aggregates = (today: string) => ({
  total: sql<number>`count(${syllabusUnits.id})::int`,
  covered: sql<number>`(count(${syllabusUnits.id}) filter (where ${syllabusUnits.coveredAt} is not null))::int`,
  due: sql<number>`(count(${syllabusUnits.id}) filter (where ${syllabusUnits.targetDate} <= ${today}::date))::int`,
  overdue: sql<number>`(count(${syllabusUnits.id}) filter (where ${syllabusUnits.targetDate} <= ${today}::date - 1 and ${syllabusUnits.coveredAt} is null))::int`,
});
const liveUnit = (batchCol: typeof batches.id) => and(eq(syllabusUnits.batchId, batchCol), isNull(syllabusUnits.deletedAt));

export type BatchProgress = ProgressView & { batchId: string; batchName: string; branchName: string };

/** For the family screens: the plan of each of these batches that has one (read-only). */
export async function syllabusForBatches(db: DB, batchIds: string[], now = new Date()): Promise<(ProgressView & { batchId: string; batchName: string })[]> {
  if (!batchIds.length) return [];
  const today = todayIST(now);
  const rows = await db
    .select({ batchId: batches.id, batchName: batches.name, ...aggregates(today) })
    .from(batches)
    .innerJoin(syllabusUnits, liveUnit(batches.id))
    .where(and(inArray(batches.id, batchIds), isNull(batches.deletedAt)))
    .groupBy(batches.id)
    .orderBy(asc(batches.name));
  return rows.map((r) => ({ batchId: r.batchId, batchName: r.batchName, ...progressOf(r) }));
}

/**
 * Every batch the caller works with, with its progress against the plan, keyset-paged by batch name. Teachers: their batches; admins: their branches.
 * `behindOnly` keeps batches with an overdue unit; a batch with no units shows total 0 (so admins can see which batches have no plan yet).
 */
export async function planOverview(db: DB, scope: Scope, opts: { cursor?: string | null; size?: number; behindOnly?: boolean; now?: Date } = {}): Promise<Page<BatchProgress>> {
  if (scope.role !== "teacher" && scope.role !== "branch_admin" && scope.role !== "super_admin") return { rows: [], next: null, size: 0 };
  const size = pageSize(opts.size ?? 30);
  const cur = decodeCursor(opts.cursor, 2);
  const today = todayIST(opts.now);
  const agg = aggregates(today);
  const rows = await db
    .select({ batchId: batches.id, batchName: batches.name, branchName: branches.name, ...agg })
    .from(batches)
    .innerJoin(branches, eq(branches.id, batches.branchId))
    .leftJoin(syllabusUnits, liveUnit(batches.id))
    .where(
      and(
        isNull(batches.deletedAt),
        eq(batches.active, true),
        branchCond(scope, batches.branchId),
        scope.role === "teacher" ? sql`exists (select 1 from batch_teachers bt where bt.batch_id = ${batches.id} and bt.teacher_id = ${scope.userId}::uuid)` : undefined,
        afterCursor([sql`${batches.name}`, sql`${batches.id}`], cur, "asc", ["text", "uuid"]),
      ),
    )
    .groupBy(batches.id, branches.name)
    .having(opts.behindOnly ? sql`count(${syllabusUnits.id}) filter (where ${syllabusUnits.targetDate} <= ${today}::date - 1 and ${syllabusUnits.coveredAt} is null) > 0` : undefined)
    .orderBy(asc(batches.name), asc(batches.id))
    .limit(size + 1);
  const page = finishPage(rows, size, (r) => [r.batchName, r.batchId]);
  return { ...page, rows: page.rows.map((r) => ({ batchId: r.batchId, batchName: r.batchName, branchName: r.branchName, ...progressOf(r) })) };
}

export type UnitRow = { id: string; subject: string; title: string; targetDate: string; covered: boolean; coveredAt: Date | null; coveredByName: string; occurrenceId: string | null; overdue: boolean };
export type SubjectPlan = ProgressView & { subject: string; units: UnitRow[] };

/** One batch's plan grouped by subject, with progress per subject and overall. Null when the batch is outside the caller's reach. */
export async function getPlan(db: DB, scope: Scope, batchId: string, now = new Date()) {
  const batch = await workableBatch(db, scope, batchId);
  if (!batch) return null;
  const today = todayIST(now);
  const units = await db
    .select()
    .from(syllabusUnits)
    .where(and(eq(syllabusUnits.batchId, batchId), isNull(syllabusUnits.deletedAt)))
    .orderBy(asc(syllabusUnits.subject), asc(syllabusUnits.position), asc(syllabusUnits.targetDate), asc(syllabusUnits.id));
  const bySubject = new Map<string, UnitRow[]>();
  for (const u of units) {
    const row: UnitRow = { id: u.id, subject: u.subject, title: u.title, targetDate: u.targetDate, covered: !!u.coveredAt, coveredAt: u.coveredAt, coveredByName: u.coveredByName, occurrenceId: u.coveredOccurrenceId, overdue: !u.coveredAt && u.targetDate < today };
    bySubject.set(u.subject, [...(bySubject.get(u.subject) ?? []), row]);
  }
  const prog = (list: UnitRow[]) => progressOf({ total: list.length, covered: list.filter((u) => u.covered).length, due: list.filter((u) => u.targetDate <= today).length, overdue: list.filter((u) => u.overdue).length });
  const subjects: SubjectPlan[] = [...bySubject].map(([subject, list]) => ({ subject, units: list, ...prog(list) }));
  return { batch, overall: prog(subjectsFlat(subjects)), subjects };
}
const subjectsFlat = (s: SubjectPlan[]) => s.flatMap((x) => x.units);

/** The classes a unit can be linked to: this batch's classes of the last 14 days that took place (or were scheduled), newest first. */
export async function linkableClasses(db: DB, scope: Scope, batchId: string, now = new Date()) {
  if (!(await workableBatch(db, scope, batchId))) return [];
  const today = todayIST(now);
  return db
    .select({ id: timetableOccurrences.id, date: timetableOccurrences.date, startMin: timetableOccurrences.startMin, subject: timetableOccurrences.subject })
    .from(timetableOccurrences)
    .where(and(eq(timetableOccurrences.batchId, batchId), sql`${timetableOccurrences.date} between ${addDays(today, -14)}::date and ${today}::date`, sql`${timetableOccurrences.status} not in ('cancelled', 'rescheduled')`))
    .orderBy(sql`${timetableOccurrences.date} desc`, sql`${timetableOccurrences.startMin} desc`)
    .limit(40);
}

async function unitFor(db: DB, scope: Scope, unitId: string) {
  if (!isUuid(unitId)) throw new UserError("Unit not found.");
  const [u] = await db.select().from(syllabusUnits).where(and(eq(syllabusUnits.id, unitId), isNull(syllabusUnits.deletedAt)));
  if (!u) throw new UserError("Unit not found.");
  const batch = await workableBatch(db, scope, u.batchId);
  if (!batch) throw new AuthzError("You can only work on the syllabus of batches you teach or manage.");
  return { u, batch };
}

export type UnitInput = { batchId: string; subject: string; title: string; targetDate: string };

export async function addUnit(db: DB, scope: Scope, input: UnitInput, ip = "") {
  const batch = await workableBatch(db, scope, input.batchId);
  if (!batch) throw new AuthzError("You can only plan the syllabus of batches you teach or manage.");
  const title = input.title.trim();
  const subject = input.subject.trim();
  if (title.length < 2 || title.length > 160) throw new UserError("Give the unit a name (2 to 160 characters).");
  if (subject.length > 80) throw new UserError("The subject name is too long.");
  if (!isRealDate(input.targetDate)) throw new UserError("Pick a valid target date.");
  const row = await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    // Units of one batch are numbered under a lock, so two people adding at once get different positions.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`gc-syllabus:${input.batchId}`}))`);
    const [{ next }] = await tx.select({ next: sql<number>`coalesce(max(${syllabusUnits.position}), 0) + 1` }).from(syllabusUnits).where(and(eq(syllabusUnits.batchId, input.batchId), eq(syllabusUnits.subject, subject)));
    const [r] = await tx.insert(syllabusUnits).values({ branchId: batch.branchId, batchId: input.batchId, subject, title, position: next, targetDate: input.targetDate, createdBy: scope.userId }).returning();
    return r;
  });
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: "syllabus.add", entity: "syllabus_unit", entityId: row.id, details: { batchId: input.batchId, subject, targetDate: input.targetDate }, ip });
  return row;
}

export async function setTargetDate(db: DB, scope: Scope, unitId: string, targetDate: string, ip = "") {
  const { u, batch } = await unitFor(db, scope, unitId);
  if (!isRealDate(targetDate)) throw new UserError("Pick a valid target date.");
  await db.update(syllabusUnits).set({ targetDate }).where(eq(syllabusUnits.id, u.id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: "syllabus.retarget", entity: "syllabus_unit", entityId: u.id, details: { from: u.targetDate, to: targetDate }, ip });
}

export async function removeUnit(db: DB, scope: Scope, unitId: string, ip = "") {
  const { u, batch } = await unitFor(db, scope, unitId);
  await db.update(syllabusUnits).set({ deletedAt: new Date() }).where(eq(syllabusUnits.id, u.id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: "syllabus.remove", entity: "syllabus_unit", entityId: u.id, ip });
}

/** Marks a unit covered now, optionally against a class of the same batch that has already started. Marking a covered unit again changes nothing. */
export async function markCovered(db: DB, scope: Scope, unitId: string, occurrenceId?: string | null, ip = "", now = new Date()) {
  const { u, batch } = await unitFor(db, scope, unitId);
  let occ: string | null = null;
  if (occurrenceId) {
    if (!isUuid(occurrenceId)) throw new UserError("Pick one of the batch's recent classes.");
    const [o] = await db.select({ batchId: timetableOccurrences.batchId, date: timetableOccurrences.date }).from(timetableOccurrences).where(eq(timetableOccurrences.id, occurrenceId));
    if (!o || o.batchId !== u.batchId) throw new UserError("That class is not one of this batch's classes.");
    if (o.date > todayIST(now)) throw new UserError("A unit cannot be covered in a class that has not happened yet.");
    occ = occurrenceId;
  }
  const done = await db
    .update(syllabusUnits)
    .set({ coveredAt: now, coveredBy: scope.userId, coveredByName: scope.userName, coveredOccurrenceId: occ })
    .where(and(eq(syllabusUnits.id, u.id), isNull(syllabusUnits.coveredAt)))
    .returning({ id: syllabusUnits.id });
  if (done.length) await audit(db, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: "syllabus.cover", entity: "syllabus_unit", entityId: u.id, details: { occurrenceId: occ }, ip });
  return done.length > 0;
}

export async function unmarkCovered(db: DB, scope: Scope, unitId: string, ip = "") {
  const { u, batch } = await unitFor(db, scope, unitId);
  const done = await db
    .update(syllabusUnits)
    .set({ coveredAt: null, coveredBy: null, coveredByName: "", coveredOccurrenceId: null })
    .where(and(eq(syllabusUnits.id, u.id), sql`${syllabusUnits.coveredAt} is not null`))
    .returning({ id: syllabusUnits.id });
  if (done.length) await audit(db, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: "syllabus.uncover", entity: "syllabus_unit", entityId: u.id, ip });
  return done.length > 0;
}

