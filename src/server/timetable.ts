import { and, asc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, batchTeachers, branches, timetableOccurrences, timetableSlots, users } from "@/db/schema";
import { addDays, formatDate, todayIST } from "@/lib/money";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { isUuid, workableBatch } from "./access";
import { branchCond, type Scope } from "./scope";

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

/** "07:30" -> 450. Null when not a valid 24-hour time. */
export function parseHm(s: string): number | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(s.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
export const formatHm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

type Span = { startMin: number; endMin: number };
/** Touching slots (one ends when the next starts) do not overlap. */
export const overlaps = (a: Span, b: Span) => a.startMin < b.endMin && b.startMin < a.endMin;

export type SlotCore = { id?: string; branchId: string; batchId: string; weekday: number; startMin: number; endMin: number; room: string; teacherId: string | null };
export type ExistingSlot = SlotCore & { id: string; batchName: string; teacherName: string };
export type Clash = { kind: "batch" | "teacher" | "room"; slotId: string; message: string };

/** A class placed (or about to be placed) at a time: the part of a slot or an occurrence the clash rules look at. */
export type Placement = { branchId: string; batchId: string; teacherId: string | null; room: string; startMin: number; endMin: number };
export type PlacedRow = Placement & { id: string; batchName: string; teacherName: string };

const spanOf = (s: { startMin: number; endMin: number }) => `${formatHm(s.startMin)}-${formatHm(s.endMin)}`;

/**
 * THE clash rules, for one candidate against one existing class on the same day. Used unchanged for weekly slots (`when` is the weekday)
 * and for one-off changes (`when` is the date): the same batch, the same teacher (at any branch), or the same room in the same branch,
 * with overlapping times. Details of classes at another branch are never revealed.
 */
export function placementClashes(c: Placement, e: PlacedRow, when: string): Clash[] {
  if (!overlaps(c, e)) return [];
  const out: Clash[] = [];
  if (e.batchId === c.batchId) out.push({ kind: "batch", slotId: e.id, message: `This batch already has a class on ${when} ${spanOf(e)}.` });
  if (c.teacherId && e.teacherId === c.teacherId) {
    out.push({
      kind: "teacher",
      slotId: e.id,
      message: e.branchId === c.branchId ? `${e.teacherName} already teaches ${e.batchName} on ${when} ${spanOf(e)}.` : "That teacher already has a class at another branch at this time.",
    });
  }
  if (c.room.trim() && e.branchId === c.branchId && e.room.trim().toLowerCase() === c.room.trim().toLowerCase()) {
    out.push({ kind: "room", slotId: e.id, message: `Room "${e.room}" is already used by ${e.batchName} on ${when} ${spanOf(e)}.` });
  }
  return out;
}

/** Clash rules for one candidate weekly slot against existing slots (same weekday only). */
export function findClashes(c: SlotCore, existing: ExistingSlot[]): Clash[] {
  return existing.flatMap((e) => (e.id === c.id || e.weekday !== c.weekday ? [] : placementClashes(c, e, WEEKDAYS[e.weekday - 1])));
}

export type SlotRow = SlotCore & { id: string; branchName: string; batchName: string; teacherName: string; subject: string };

function slotQuery(db: DB) {
  return db
    .select({
      id: timetableSlots.id,
      branchId: timetableSlots.branchId,
      branchName: branches.name,
      batchId: timetableSlots.batchId,
      batchName: batches.name,
      weekday: timetableSlots.weekday,
      startMin: timetableSlots.startMin,
      endMin: timetableSlots.endMin,
      room: timetableSlots.room,
      teacherId: timetableSlots.teacherId,
      teacherName: sql<string>`coalesce(${users.name}, '')`,
      subject: timetableSlots.subject,
    })
    .from(timetableSlots)
    .innerJoin(batches, eq(batches.id, timetableSlots.batchId))
    .innerJoin(branches, eq(branches.id, timetableSlots.branchId))
    .leftJoin(users, eq(users.id, timetableSlots.teacherId));
}

/** Slots the caller may see: admins by branch, teachers only the batches they teach, students only their own batches. */
export async function listSlots(db: DB, scope: Scope, opts: { branchId?: string; batchId?: string } = {}): Promise<SlotRow[]> {
  const rows = await slotQuery(db)
    .where(
      and(
        isNull(timetableSlots.deletedAt),
        branchCond(scope, timetableSlots.branchId),
        opts.branchId ? eq(timetableSlots.branchId, opts.branchId) : undefined,
        opts.batchId ? eq(timetableSlots.batchId, opts.batchId) : undefined,
        scope.role === "teacher" ? sql`exists (select 1 from ${batchTeachers} bt where bt.batch_id = ${timetableSlots.batchId} and bt.teacher_id = ${scope.userId})` : undefined,
      ),
    )
    .orderBy(asc(timetableSlots.weekday), asc(timetableSlots.startMin));
  return rows;
}

export async function listSlotsForBatches(db: DB, batchIds: string[]): Promise<SlotRow[]> {
  if (!batchIds.length) return [];
  const rows = await slotQuery(db)
    .where(and(isNull(timetableSlots.deletedAt), sql`${timetableSlots.batchId} in (${sql.join(batchIds.map((b) => sql`${b}::uuid`), sql`, `)})`))
    .orderBy(asc(timetableSlots.weekday), asc(timetableSlots.startMin));
  return rows;
}

export type SlotInput = { batchId: string; weekday: number; start: string; end: string; room: string; teacherId: string | null; subject: string };

async function checkClashes(tx: DB, c: SlotCore): Promise<Clash[]> {
  // Deliberately not branch-scoped: a teacher can be double-booked across branches. Only generic text leaves this function for other branches.
  const rows = await slotQuery(tx).where(
    and(
      isNull(timetableSlots.deletedAt),
      eq(timetableSlots.weekday, c.weekday),
      sql`(${timetableSlots.batchId} = ${c.batchId} or ${c.teacherId ? sql`${timetableSlots.teacherId} = ${c.teacherId}` : sql`false`} or (${timetableSlots.branchId} = ${c.branchId} and lower(${timetableSlots.room}) = ${c.room.trim().toLowerCase()} and ${timetableSlots.room} <> ''))`,
    ),
  );
  const clashes = findClashes(c, rows);
  // One-off classes in the next four weeks (extra classes, the new half of a reschedule) also occupy the time a weekly slot would take.
  const today = todayIST();
  const oneOffs = await tx
    .select({
      id: timetableOccurrences.id,
      branchId: timetableOccurrences.branchId,
      batchId: timetableOccurrences.batchId,
      teacherId: timetableOccurrences.teacherId,
      room: timetableOccurrences.room,
      startMin: timetableOccurrences.startMin,
      endMin: timetableOccurrences.endMin,
      date: timetableOccurrences.date,
      batchName: batches.name,
      teacherName: sql<string>`coalesce(${users.name}, '')`,
    })
    .from(timetableOccurrences)
    .innerJoin(batches, eq(batches.id, timetableOccurrences.batchId))
    .leftJoin(users, eq(users.id, timetableOccurrences.teacherId))
    .where(
      and(
        eq(timetableOccurrences.source, "exception"),
        inArray(timetableOccurrences.status, ["scheduled", "extra", "completed"]),
        gte(timetableOccurrences.date, today),
        lte(timetableOccurrences.date, addDays(today, 28)),
        sql`extract(isodow from ${timetableOccurrences.date}) = ${c.weekday}`,
      ),
    );
  for (const o of oneOffs) clashes.push(...placementClashes(c, o, `${WEEKDAYS[c.weekday - 1]} ${formatDate(o.date)}`));
  return clashes;
}

/** Adds a slot, refusing when it clashes (batch, teacher or room). Clash check and insert share one lock, so two admins cannot both book the same slot. */
export async function addSlot(db: DB, scope: Scope, input: SlotInput, ip = "", effectiveFrom?: string) {
  if (scope.role !== "super_admin" && scope.role !== "branch_admin") throw new AuthzError("Only admins can change the timetable.");
  const batch = await workableBatch(db, scope, input.batchId);
  if (!batch) throw new UserError("Batch not found.");
  if (!Number.isInteger(input.weekday) || input.weekday < 1 || input.weekday > 7) throw new UserError("Pick a day of the week.");
  const startMin = parseHm(input.start);
  const endMin = parseHm(input.end);
  if (startMin === null || endMin === null) throw new UserError("Enter times like 07:30.");
  if (endMin <= startMin) throw new UserError("The class must end after it starts.");
  if (input.teacherId) {
    const [t] = await db.select({ id: batchTeachers.teacherId }).from(batchTeachers).where(and(eq(batchTeachers.batchId, batch.id), eq(batchTeachers.teacherId, input.teacherId)));
    if (!t) throw new UserError("That teacher is not assigned to this batch.");
  }
  const cand: SlotCore = { branchId: batch.branchId, batchId: batch.id, weekday: input.weekday, startMin, endMin, room: input.room.trim(), teacherId: input.teacherId };
  const row = await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gc-timetable'))`);
    const clashes = await checkClashes(tx, cand);
    if (clashes.length) throw new UserError(`Clash: ${[...new Set(clashes.map((c) => c.message))].join(" ")}`);
    const [r] = await tx
      .insert(timetableSlots)
      .values({ branchId: batch.branchId, batchId: batch.id, effectiveFrom, weekday: input.weekday, startMin, endMin, room: cand.room, teacherId: input.teacherId, subject: input.subject.trim().slice(0, 60) })
      .returning();
    return r;
  });
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: "timetable.add", entity: "timetable_slot", entityId: row.id, details: { batchId: batch.id, weekday: input.weekday }, ip });
  return row;
}

export async function removeSlot(db: DB, scope: Scope, id: string, ip = "") {
  if (scope.role !== "super_admin" && scope.role !== "branch_admin") throw new AuthzError("Only admins can change the timetable.");
  if (!isUuid(id)) throw new UserError("Slot not found.");
  const [row] = await db
    .update(timetableSlots)
    .set({ deletedAt: new Date() })
    .where(and(eq(timetableSlots.id, id), isNull(timetableSlots.deletedAt), branchCond(scope, timetableSlots.branchId)))
    .returning({ id: timetableSlots.id, branchId: timetableSlots.branchId });
  if (!row) throw new UserError("Slot not found.");
  // Upcoming classes generated from this slot that nobody has touched disappear with it; changed ones (cancelled, moved...) are kept as the record.
  await db
    .delete(timetableOccurrences)
    .where(and(eq(timetableOccurrences.slotId, id), eq(timetableOccurrences.status, "scheduled"), eq(timetableOccurrences.source, "template"), gte(timetableOccurrences.date, todayIST()), sql`${timetableOccurrences.exceptionId} is null`,
      sql`not exists(select from attendance_sheets sh where sh.occurrence_id = ${timetableOccurrences.id})`));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: row.branchId, action: "timetable.remove", entity: "timetable_slot", entityId: id, ip });
}
