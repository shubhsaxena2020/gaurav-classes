import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, batchTeachers, branches, timetableSlots, users } from "@/db/schema";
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

const span = (s: SlotCore) => `${formatHm(s.startMin)}-${formatHm(s.endMin)}`;

/**
 * Pure clash rules for one candidate slot against existing slots. Same weekday and overlapping time, and the
 * same batch, the same teacher (at any branch), or the same room in the same branch. Details of slots at
 * another branch are not revealed.
 */
export function findClashes(c: SlotCore, existing: ExistingSlot[]): Clash[] {
  const out: Clash[] = [];
  for (const e of existing) {
    if (e.id === c.id || e.weekday !== c.weekday || !overlaps(c, e)) continue;
    if (e.batchId === c.batchId) out.push({ kind: "batch", slotId: e.id, message: `This batch already has a class on ${WEEKDAYS[e.weekday - 1]} ${span(e)}.` });
    if (c.teacherId && e.teacherId === c.teacherId) {
      out.push({
        kind: "teacher",
        slotId: e.id,
        message: e.branchId === c.branchId ? `${e.teacherName} already teaches ${e.batchName} on ${WEEKDAYS[e.weekday - 1]} ${span(e)}.` : "That teacher already has a class at another branch at this time.",
      });
    }
    if (c.room.trim() && e.branchId === c.branchId && e.room.trim().toLowerCase() === c.room.trim().toLowerCase()) {
      out.push({ kind: "room", slotId: e.id, message: `Room "${e.room}" is already used by ${e.batchName} on ${WEEKDAYS[e.weekday - 1]} ${span(e)}.` });
    }
  }
  return out;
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
  return findClashes(c, rows);
}

/** Adds a slot, refusing when it clashes (batch, teacher or room). Clash check and insert share one lock, so two admins cannot both book the same slot. */
export async function addSlot(db: DB, scope: Scope, input: SlotInput, ip = "") {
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
      .values({ branchId: batch.branchId, batchId: batch.id, weekday: input.weekday, startMin, endMin, room: cand.room, teacherId: input.teacherId, subject: input.subject.trim().slice(0, 60) })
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
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: row.branchId, action: "timetable.remove", entity: "timetable_slot", entityId: id, ip });
}
