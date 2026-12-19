import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import type { DB } from "@/db";
import { batches, bulkChanges, timetableExceptions, timetableOccurrences, userBranches, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, isRealDate, todayIST } from "@/lib/money";
import { isScheduleReason, SCHEDULE_REASONS } from "@/lib/schedule-reasons";
import { isUuid } from "./access";
import { notifyBulk, type BulkNotice } from "./notifications";
import { dayLabel, daysBetween, LOCK, MAX_WINDOW_DAYS, snapshot, type Occ } from "./occurrences";
import { assertLiveBranch } from "./live-branch";
import { assertBranch, branchCond, inScope, type Scope } from "./scope";
import { chunk, clashesFor, ensureRange, refuseWith, rowsOf, valuesRows, withAttendance, type Placed } from "./schedule-group";
import { formatHm } from "./timetable";

/**
 * Bulk schedule changes (ERP-STUDY 3.3 "Bulk change"): shift a batch's or a teacher's classes over a date range (days, time, room), or swap a teacher
 * for a date range. Each has a dry run (`previewBulk`) that lists every affected class and every clash and writes nothing; `applyBulk` re-plans under the
 * timetable lock and writes everything as ONE operation (one exception per class under one bulk id, set-based statements, one notice per batch);
 * `revertBulk` is the single undo. A bulk change works inside one branch.
 */
export type BulkInput = {
  branchId: string;
  mode: "shift" | "swap";
  /** Which classes: a batch, a teacher, or both (their intersection). Swap needs the teacher being replaced. */
  batchId?: string | null;
  teacherId?: string | null;
  dateFrom: string;
  dateTo: string;
  /** Shift only: move by this many days (negative = earlier), by this many minutes, and/or set the room. */
  dayOffset?: number;
  minuteOffset?: number;
  room?: string;
  /** Swap only: the teacher who takes the classes. */
  toTeacherId?: string | null;
  reasonCode: string;
  note?: string;
};

export const MAX_BULK_CLASSES = 500;
const MAX_OFFSET_DAYS = 31;
const MAX_AHEAD_DAYS = 366;

type Clean = {
  branchId: string;
  mode: "shift" | "swap";
  batchId: string | null;
  teacherId: string | null;
  dateFrom: string;
  dateTo: string;
  dayOffset: number;
  minuteOffset: number;
  room: string;
  toTeacherId: string | null;
  reasonCode: string;
  note: string;
};

const optUuid = (v: string | null | undefined, what: string) => {
  if (!v) return null;
  if (!isUuid(v)) throw new UserError(`${what} not found.`);
  return v;
};

function clean(scope: Scope, i: BulkInput): Clean {
  if (scope.role !== "super_admin" && scope.role !== "branch_admin") throw new AuthzError("Only admins can make bulk changes.");
  if (!isUuid(i.branchId)) throw new UserError("Pick a branch.");
  assertBranch(scope, i.branchId);
  if (i.mode !== "shift" && i.mode !== "swap") throw new UserError("Pick shift or teacher swap.");
  const today = todayIST();
  if (!isRealDate(i.dateFrom) || !isRealDate(i.dateTo)) throw new UserError("Pick valid dates.");
  if (i.dateFrom < today) throw new UserError("Pick today or a later first day. Classes in the past cannot be changed.");
  if (i.dateTo < i.dateFrom) throw new UserError("The last day must not be before the first day.");
  if (daysBetween(i.dateFrom, i.dateTo) + 1 > MAX_WINDOW_DAYS) throw new UserError(`Choose at most ${MAX_WINDOW_DAYS} days at a time.`);
  const code = (i.reasonCode ?? "").trim();
  if (!isScheduleReason(code)) throw new UserError("Pick a reason.");
  const batchId = optUuid(i.batchId, "Batch");
  const teacherId = optUuid(i.teacherId, "Teacher");
  const toTeacherId = optUuid(i.toTeacherId, "Teacher");
  const dayOffset = Math.trunc(Number(i.dayOffset ?? 0)) || 0;
  const minuteOffset = Math.trunc(Number(i.minuteOffset ?? 0)) || 0;
  const room = (i.room ?? "").trim().slice(0, 40);
  if (i.mode === "shift") {
    if (!batchId && !teacherId) throw new UserError("Pick a batch or a teacher whose classes to change.");
    if (Math.abs(dayOffset) > MAX_OFFSET_DAYS) throw new UserError(`Move by at most ${MAX_OFFSET_DAYS} days.`);
    if (Math.abs(minuteOffset) > 720) throw new UserError("Move the time by at most 12 hours.");
    if (!dayOffset && !minuteOffset && !room) throw new UserError("Say what to change: days, time or room.");
  } else {
    if (!teacherId) throw new UserError("Pick the teacher whose classes are being taken over.");
    if (!toTeacherId) throw new UserError("Pick the teacher who takes over.");
    if (teacherId === toTeacherId) throw new UserError("Pick two different teachers.");
  }
  return { branchId: i.branchId, mode: i.mode, batchId, teacherId, dateFrom: i.dateFrom, dateTo: i.dateTo, dayOffset: i.mode === "shift" ? dayOffset : 0, minuteOffset: i.mode === "shift" ? minuteOffset : 0, room: i.mode === "shift" ? room : "", toTeacherId: i.mode === "swap" ? toTeacherId : null, reasonCode: code, note: (i.note ?? "").trim().slice(0, 200) };
}

/** What the change does to each class: moved (new class), room only, or teacher only. All classes of one bulk change are of the same sort. */
type Sort = "move" | "room" | "teacher";
const sortOf = (c: Clean): Sort => (c.mode === "swap" ? "teacher" : c.dayOffset || c.minuteOffset ? "move" : "room");

export type BulkItem = {
  id: string;
  batchId: string;
  batchName: string;
  from: { date: string; startMin: number; endMin: number; room: string; teacherName: string };
  to: { date: string; startMin: number; endMin: number; room: string; teacherId: string | null; teacherName: string };
  /** Why this class cannot be changed as asked: a clash, a time outside the day, a closure. Empty = clean. */
  problems: string[];
};

type Candidate = BulkItem & { o: Occ; branchId: string; /** Problems that do not depend on the other classes (time outside the day, date in the past). */ hard: string[] };

export type BulkPreview = {
  sort: Sort;
  /** Classes that would change (the first 300 are listed). */
  total: number;
  items: BulkItem[];
  /** How many of them have a problem. */
  clashing: number;
  /** Classes in range left alone because attendance was already taken, or because they already are as asked. */
  kept: number;
  unchanged: number;
  batches: number;
  families: number;
  /** Fingerprint of exactly these classes (ids and versions). Pass it to applyBulk: it refuses if the classes are not the ones previewed, which also stops one preview being applied twice. */
  digest: string;
};

const digestOf = (list: Candidate[]) => createHash("sha1").update(list.map((i) => `${i.id}:${i.o.version}`).join(",")).digest("hex").slice(0, 16);

async function loadTeacher(tx: DB, id: string, branchId: string) {
  const [t] = await tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .innerJoin(userBranches, eq(userBranches.userId, users.id))
    .where(and(eq(users.id, id), eq(users.role, "teacher"), eq(users.active, true), isNull(users.deletedAt), eq(userBranches.branchId, branchId)));
  return t ?? null;
}

/** The candidates, with their new places worked out (no clash check yet). */
async function candidates(tx: DB, c: Clean, lock: boolean): Promise<{ list: Candidate[]; kept: number; unchanged: number; toTeacher: { id: string; name: string } | null }> {
  if (c.batchId) {
    const [b] = await tx.select({ id: batches.id }).from(batches).where(and(eq(batches.id, c.batchId), eq(batches.branchId, c.branchId), isNull(batches.deletedAt)));
    if (!b) throw new UserError("Batch not found in this branch.");
  }
  if (c.teacherId && !(await loadTeacher(tx, c.teacherId, c.branchId))) {
    // The teacher being replaced may be inactive now; they only need to exist.
    const [t] = await tx.select({ id: users.id }).from(users).where(and(eq(users.id, c.teacherId), eq(users.role, "teacher")));
    if (!t) throw new UserError("Teacher not found.");
  }
  const toTeacher = c.toTeacherId ? await loadTeacher(tx, c.toTeacherId, c.branchId) : null;
  if (c.toTeacherId && !toTeacher) throw new UserError("Pick a teacher of this branch to take over.");
  await ensureRange(tx, c.dateFrom, c.dateTo, [c.branchId]);
  const q = tx
    .select({ o: timetableOccurrences, batchName: batches.name, teacherName: sql<string>`coalesce(${users.name}, '')` })
    .from(timetableOccurrences)
    .innerJoin(batches, eq(batches.id, timetableOccurrences.batchId))
    .leftJoin(users, eq(users.id, timetableOccurrences.teacherId))
    .where(
      and(
        eq(timetableOccurrences.branchId, c.branchId),
        sql`${timetableOccurrences.date} between ${c.dateFrom}::date and ${c.dateTo}::date`,
        inArray(timetableOccurrences.status, ["scheduled", "extra", "completed"]),
        c.batchId ? eq(timetableOccurrences.batchId, c.batchId) : undefined,
        c.teacherId ? eq(timetableOccurrences.teacherId, c.teacherId) : undefined,
      ),
    )
    .orderBy(asc(timetableOccurrences.date), asc(timetableOccurrences.startMin), asc(timetableOccurrences.id));
  const rows = lock ? await q.for("update", { of: timetableOccurrences }) : await q;
  if (rows.length > MAX_BULK_CLASSES + 2000) throw new UserError("That is too many classes at once. Choose a shorter range or a single batch.");
  const sheets = await withAttendance(tx, rows.map((r) => r.o.id));
  const sort = sortOf(c);
  const today = todayIST();
  let kept = 0;
  let unchanged = 0;
  const list: Candidate[] = [];
  for (const r of rows) {
    if (sheets.has(r.o.id) || r.o.status === "completed") {
      kept++;
      continue;
    }
    const o = r.o;
    const to = { date: o.date, startMin: o.startMin, endMin: o.endMin, room: o.room, teacherId: o.teacherId, teacherName: r.teacherName };
    if (sort === "move") {
      to.date = addDays(o.date, c.dayOffset);
      to.startMin = o.startMin + c.minuteOffset;
      to.endMin = o.endMin + c.minuteOffset;
      if (c.room) to.room = c.room;
    } else if (sort === "room") {
      to.room = c.room;
      if (o.room.trim().toLowerCase() === c.room.toLowerCase()) {
        unchanged++;
        continue;
      }
    } else {
      if (o.teacherId === c.toTeacherId) {
        unchanged++;
        continue;
      }
      to.teacherId = c.toTeacherId;
      to.teacherName = toTeacher!.name;
    }
    const problems: string[] = [];
    if (to.startMin < 0 || to.endMin > 24 * 60) problems.push(`${r.batchName} ${dayLabel(o.date)}: the new time would fall outside the day.`);
    if (to.date < today) problems.push(`${r.batchName} ${dayLabel(o.date)}: the new date is in the past.`);
    else if (daysBetween(today, to.date) > MAX_AHEAD_DAYS) problems.push(`${r.batchName} ${dayLabel(o.date)}: the new date is too far ahead.`);
    list.push({ id: o.id, o, branchId: o.branchId, batchId: o.batchId, batchName: r.batchName, from: { date: o.date, startMin: o.startMin, endMin: o.endMin, room: o.room, teacherName: r.teacherName }, to, problems: [...problems], hard: problems });
  }
  return { list, kept, unchanged, toTeacher };
}

/** Adds the clash messages (and closure conflicts) to each candidate. `list` is the set that WOULD change; anything not in it stays where it is. */
async function evaluate(tx: DB, c: Clean, list: Candidate[], ensure = true): Promise<void> {
  const sort = sortOf(c);
  for (const i of list) i.problems = [...i.hard];
  const placeable = list.filter((i) => i.to.startMin >= 0 && i.to.endMin <= 24 * 60 && i.to.date >= todayIST());
  if (sort === "move") {
    // A class moved onto a closed day would be live on a holiday: flag it.
    const dates = placeable.map((i) => i.to.date).sort();
    if (dates.length) {
      const res = await tx.execute<{ title: string; date_from: string; date_to: string }>(sql`
        select title, date_from::text, date_to::text from closures
        where status = 'published' and (branch_id is null or branch_id = ${c.branchId}::uuid) and date_from <= ${dates[dates.length - 1]}::date and date_to >= ${dates[0]}::date`);
      const cl = rowsOf<{ title: string; date_from: string; date_to: string }>(res);
      for (const i of placeable) {
        const hit = cl.find((x) => i.to.date >= x.date_from && i.to.date <= x.date_to);
        if (hit) i.problems.push(`${i.batchName}: ${dayLabel(i.to.date)} is closed (${hit.title}).`);
      }
    }
  }
  const placed: Placed[] = placeable.map((i) => ({ key: i.id, date: i.to.date, branchId: i.branchId, batchId: i.batchId, batchName: i.batchName, teacherId: i.to.teacherId, teacherName: i.to.teacherName, room: i.to.room, startMin: i.to.startMin, endMin: i.to.endMin }));
  // `ensure` (generating the classes of the dates involved) only needs to happen once per request, not once per re-check.
  const clashes = await clashesFor(tx, placed, list.map((i) => i.id), { ensure });
  for (const i of list) for (const m of clashes.get(i.id) ?? []) i.problems.push(`Clash: ${m}`);
}

const toItem = ({ o: _o, branchId: _b, ...item }: Candidate): BulkItem => item;

/** Dry run: every class the change would touch, every problem it would meet, how many families would be told. Writes nothing but the (idempotent) generated classes. */
export async function previewBulk(db: DB, scope: Scope, input: BulkInput): Promise<BulkPreview> {
  const c = clean(scope, input);
  await assertLiveBranch(db, scope, c.branchId);
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    const { list, kept, unchanged } = await candidates(tx, c, false);
    if (list.length > MAX_BULK_CLASSES) throw new UserError(`That would change ${list.length} classes. Choose a shorter range or a single batch (the limit is ${MAX_BULK_CLASSES}).`);
    await evaluate(tx, c, list);
    const batchIds = [...new Set(list.map((i) => i.batchId))];
    let families = 0;
    if (batchIds.length) {
      const res = await tx.execute<{ n: number }>(sql`
        select count(distinct en.student_id)::int as n from enrolments en join students s on s.id = en.student_id and s.active and s.deleted_at is null
        where en.status = 'active' and en.batch_id in (${sql.join(batchIds.map((b) => sql`${b}::uuid`), sql`, `)})`);
      families = Number(rowsOf<{ n: number }>(res)[0]?.n ?? 0);
    }
    return { sort: sortOf(c), total: list.length, items: list.slice(0, 300).map(toItem), clashing: list.filter((i) => i.problems.length).length, kept, unchanged, batches: batchIds.length, families, digest: digestOf(list) };
  });
}

const reasonText = (code: string, note: string) => {
  const label = isScheduleReason(code) ? SCHEDULE_REASONS[code] : "";
  return label || note ? ` Reason: ${[label, note].filter(Boolean).join(" - ")}.` : "";
};
const spanOf = (a: number, b: number) => `${formatHm(a)}-${formatHm(b)}`;

/** One short line per class for the notice of a batch. */
function lineOf(sort: Sort, i: Candidate): string {
  const was = `${dayLabel(i.from.date)} ${spanOf(i.from.startMin, i.from.endMin)}`;
  if (sort === "move") return `${was} -> ${dayLabel(i.to.date)} ${spanOf(i.to.startMin, i.to.endMin)}${i.to.room ? `, room ${i.to.room}` : ""}`;
  if (sort === "room") return `${was}: now in ${i.to.room}${i.from.room ? ` (was ${i.from.room})` : ""}`;
  return `${was}: ${i.to.teacherName}${i.from.teacherName ? ` instead of ${i.from.teacherName}` : ""}`;
}

function noticesFor(c: Clean, sort: Sort, items: Candidate[]): BulkNotice[] {
  const byBatch = new Map<string, Candidate[]>();
  for (const i of items) byBatch.set(i.batchId, [...(byBatch.get(i.batchId) ?? []), i]);
  const title = sort === "move" ? "Classes moved" : sort === "room" ? "Room changed" : "Teacher changed";
  return [...byBatch.values()].map((list) => {
    const lines = list.slice(0, 8).map((i) => `- ${lineOf(sort, i)}`);
    const more = list.length > 8 ? `\n+ ${list.length - 8} more classes` : "";
    const dates = list.flatMap((i) => [i.from.date, i.to.date]).sort();
    return {
      batchId: list[0].batchId,
      kind: sort === "move" ? "class_moved" : sort === "room" ? "class_room" : "class_substitute",
      title,
      body: `${list[0].batchName}: ${list.length} ${list.length === 1 ? "class" : "classes"} changed.${reasonText(c.reasonCode, c.note)}\n${lines.join("\n")}${more}`,
      startsOn: dates[0],
      endsOn: dates[dates.length - 1],
      teacherIds: list.flatMap((i) => [i.o.teacherId, i.to.teacherId].filter((t): t is string => !!t)),
    };
  });
}

const summaryOf = (c: Clean, rawN: number) => {
  const n = `${rawN} ${rawN === 1 ? "class" : "classes"}`;
  return c.mode === "swap" ? `Teacher swap, ${n}, ${dayLabel(c.dateFrom)} to ${dayLabel(c.dateTo)}` : `Shift${c.dayOffset ? ` ${c.dayOffset > 0 ? "+" : ""}${c.dayOffset} days` : ""}${c.minuteOffset ? ` ${c.minuteOffset > 0 ? "+" : ""}${c.minuteOffset} min` : ""}${c.room ? ` room ${c.room}` : ""}, ${n}, ${dayLabel(c.dateFrom)} to ${dayLabel(c.dateTo)}`;
};

/**
 * Applies a bulk change as ONE operation. It re-plans under the timetable lock, so what is written is what is true now. Refused (nothing written) when
 * any class has a problem, unless `skipClashes` is set, which applies it to the clean classes only and leaves the others untouched.
 * `expectedDigest` (and `expectedCount`) come from the preview: if the classes are not exactly the ones previewed, it refuses so the admin previews again.
 */
export async function applyBulk(db: DB, scope: Scope, input: BulkInput & { expectedCount?: number; expectedDigest?: string; skipClashes?: boolean }, ip = "") {
  const c = clean(scope, input);
  await assertLiveBranch(db, scope, c.branchId);
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.execute(LOCK);
    const { list: all, kept } = await candidates(tx, c, true);
    if (all.length > MAX_BULK_CLASSES) throw new UserError(`That would change ${all.length} classes. Choose a shorter range or a single batch (the limit is ${MAX_BULK_CLASSES}).`);
    if (input.expectedCount !== undefined && input.expectedCount !== all.length) throw new UserError(`The classes changed since the preview (${all.length} now, ${input.expectedCount} then). Preview again.`);
    if (input.expectedDigest !== undefined && input.expectedDigest !== digestOf(all)) throw new UserError("The classes changed since the preview (or it was already applied). Preview again.");
    let items = all;
    await evaluate(tx, c, items);
    if (items.some((i) => i.problems.length)) {
      if (!input.skipClashes) refuseWith(`${items.filter((i) => i.problems.length).length} of ${items.length} ${items.length === 1 ? "class" : "classes"} cannot be changed as asked. Nothing was changed.`, items.flatMap((i) => i.problems));
      // Leave the problem classes where they are and re-check the rest (a class that stays put can block one that was meant to move onto it).
      for (let pass = 0; pass < 8 && items.some((i) => i.problems.length); pass++) {
        items = items.filter((i) => !i.problems.length);
        await evaluate(tx, c, items, false);
      }
    }
    if (!items.length) throw new UserError("Nothing to change: no class can be changed as asked.");
    const sort = sortOf(c);
    const [bulk] = await tx
      .insert(bulkChanges)
      .values({ branchId: c.branchId, kind: c.mode === "swap" ? "teacher_swap" : "shift", params: c, summary: summaryOf(c, items.length), classCount: items.length, skippedCount: all.length - items.length + kept, reasonCode: c.reasonCode, note: c.note, createdBy: scope.userId, createdByName: scope.userName })
      .returning();
    const ex = items.map((i) => ({ i, eid: randomUUID(), nid: randomUUID() }));
    for (const part of chunk(ex, 300)) {
      if (sort === "move") {
        await tx.insert(timetableOccurrences).values(
          part.map(({ i, eid, nid }) => ({ id: nid, slotId: null, batchId: i.batchId, branchId: i.branchId, date: i.to.date, startMin: i.to.startMin, endMin: i.to.endMin, room: i.to.room, teacherId: i.o.teacherId, subject: i.o.subject, status: "scheduled" as const, source: "exception" as const, exceptionId: eid, movedFromId: i.o.id, countsForAttendance: i.o.countsForAttendance })),
        );
      }
      await tx.insert(timetableExceptions).values(
        part.map(({ i, eid, nid }) => ({
          id: eid,
          branchId: i.branchId,
          kind: sort === "move" ? ("reschedule" as const) : sort === "room" ? ("room_change" as const) : ("substitute" as const),
          occurrenceId: i.o.id,
          resultOccurrenceId: sort === "move" ? nid : undefined,
          reasonCode: c.reasonCode,
          note: c.note,
          before: snapshot(i.o),
          newDate: sort === "move" ? i.to.date : undefined,
          newStartMin: sort === "move" ? i.to.startMin : undefined,
          newEndMin: sort === "move" ? i.to.endMin : undefined,
          newRoom: sort === "teacher" ? undefined : i.to.room,
          newTeacherId: i.to.teacherId ?? undefined,
          targetVersion: i.o.version + 1,
          resultVersion: sort === "move" ? 1 : undefined,
          createdBy: scope.userId,
          createdByName: scope.userName,
          bulkId: bulk.id,
        })),
      );
      const v = valuesRows(part.map(({ i, eid }) => [i.o.id, eid, sort === "room" ? i.to.room : sort === "teacher" ? i.to.teacherId : ""]), ["uuid", "uuid", "text"]);
      if (sort === "move") await tx.execute(sql`update timetable_occurrences o set status = 'rescheduled', exception_id = v.eid, version = o.version + 1, updated_at = now() from (values ${v}) v(id, eid, x) where o.id = v.id`);
      else if (sort === "room") await tx.execute(sql`update timetable_occurrences o set room = v.x, exception_id = v.eid, version = o.version + 1, updated_at = now() from (values ${v}) v(id, eid, x) where o.id = v.id`);
      else await tx.execute(sql`update timetable_occurrences o set teacher_id = v.x::uuid, exception_id = v.eid, version = o.version + 1, updated_at = now() from (values ${v}) v(id, eid, x) where o.id = v.id`);
    }
    await audit(tx, { userId: scope.userId, userName: scope.userName, branchId: c.branchId, action: "timetable.bulk", entity: "bulk_change", entityId: bulk.id, details: { mode: c.mode, classes: items.length, skipped: all.length - items.length, kept, reason: c.reasonCode }, ip });
    await notifyBulk(tx, scope, { bulkId: bulk.id, branchId: c.branchId }, noticesFor(c, sort, items));
    return { bulkId: bulk.id, changed: items.length, skipped: all.length - items.length, kept };
  });
}

/**
 * The single undo of a bulk change. Every class goes back as it was, or nothing does: refused when any class is in the past, was changed again,
 * has attendance, or would now clash.
 */
export async function revertBulk(db: DB, scope: Scope, bulkId: string, ip = "") {
  if (scope.role !== "super_admin" && scope.role !== "branch_admin") throw new AuthzError("Only admins can undo a bulk change.");
  if (!isUuid(bulkId)) throw new UserError("Bulk change not found.");
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.execute(LOCK);
    const [b] = await tx.select().from(bulkChanges).where(eq(bulkChanges.id, bulkId)).for("update");
    if (!b || !inScope(scope, b.branchId)) throw new UserError("Bulk change not found.");
    if (b.status !== "published") throw new UserError("This bulk change was already undone.");
    const items = await tx
      .select({ e: timetableExceptions, o: timetableOccurrences, batchName: batches.name, teacherName: sql<string>`coalesce(${users.name}, '')` })
      .from(timetableExceptions)
      .innerJoin(timetableOccurrences, eq(timetableOccurrences.id, timetableExceptions.occurrenceId))
      .innerJoin(batches, eq(batches.id, timetableOccurrences.batchId))
      .leftJoin(users, eq(users.id, timetableOccurrences.teacherId))
      .where(and(eq(timetableExceptions.bulkId, b.id), eq(timetableExceptions.status, "published")))
      .orderBy(asc(timetableOccurrences.id))
      .for("update", { of: [timetableOccurrences, timetableExceptions] });
    const results = new Map<string, Occ>();
    const resultIds = items.map((i) => i.e.resultOccurrenceId).filter((x): x is string => !!x);
    for (const part of chunk(resultIds, 400)) for (const r of await tx.select().from(timetableOccurrences).where(inArray(timetableOccurrences.id, part)).orderBy(asc(timetableOccurrences.id)).for("update")) results.set(r.id, r);
    const sheets = await withAttendance(tx, [...items.map((i) => i.o.id), ...resultIds]);
    const today = todayIST();
    const kind = items[0]?.e.kind;
    const label = (i: (typeof items)[number]) => `${i.batchName} ${dayLabel((i.e.before as { date?: string }).date ?? i.o.date)}`;
    const problems: string[] = [];
    for (const i of items) {
      const before = i.e.before as { date?: string };
      const r = i.e.resultOccurrenceId ? results.get(i.e.resultOccurrenceId) : undefined;
      if ((before.date ?? i.o.date) < today) problems.push(`${label(i)} is in the past, so it cannot be restored.`);
      else if (i.o.exceptionId !== i.e.id || (i.e.resultOccurrenceId && (!r || r.exceptionId !== i.e.id || !["scheduled", "extra"].includes(r.status)))) problems.push(`${label(i)} was changed again after the bulk change.`);
      else if (sheets.has(i.o.id) || (r && sheets.has(r.id))) problems.push(`${label(i)} already has attendance.`);
    }
    if (problems.length) refuseWith("The bulk change cannot be undone.", problems);
    const placed: Placed[] = items.map((i) => {
      const bf = i.e.before as { date?: string; startMin?: number; endMin?: number; room?: string; teacherId?: string | null };
      return {
        key: i.o.id,
        date: bf.date ?? i.o.date,
        branchId: i.o.branchId,
        batchId: i.o.batchId,
        batchName: i.batchName,
        teacherId: bf.teacherId ?? null,
        teacherName: i.teacherName,
        room: bf.room ?? "",
        startMin: bf.startMin ?? i.o.startMin,
        endMin: bf.endMin ?? i.o.endMin,
      };
    });
    const clashes = await clashesFor(tx, placed, [...items.map((i) => i.o.id), ...resultIds], { mutual: false });
    if (clashes.size) refuseWith("The bulk change cannot be undone because a restored class would now clash.", [...clashes.values()].flat());
    for (const part of chunk(items, 300)) {
      const rows = part.map((i) => {
        const bf = i.e.before as { status?: string; room?: string; teacherId?: string | null; exceptionId?: string | null };
        return [i.o.id, bf.status ?? "scheduled", bf.exceptionId ?? "", kind === "room_change" ? (bf.room ?? "") : kind === "substitute" ? (bf.teacherId ?? "") : ""];
      });
      const v = valuesRows(rows, ["uuid", "text", "text", "text"]);
      if (kind === "reschedule") {
        await tx.delete(timetableOccurrences).where(inArray(timetableOccurrences.id, part.map((i) => i.e.resultOccurrenceId!)));
        await tx.execute(sql`update timetable_occurrences o set status = v.st::occurrence_status, exception_id = nullif(v.prev, '')::uuid, version = o.version + 1, updated_at = now() from (values ${v}) v(id, st, prev, x) where o.id = v.id`);
      } else if (kind === "room_change") {
        await tx.execute(sql`update timetable_occurrences o set room = v.x, exception_id = nullif(v.prev, '')::uuid, version = o.version + 1, updated_at = now() from (values ${v}) v(id, st, prev, x) where o.id = v.id`);
      } else {
        await tx.execute(sql`update timetable_occurrences o set teacher_id = nullif(v.x, '')::uuid, exception_id = nullif(v.prev, '')::uuid, version = o.version + 1, updated_at = now() from (values ${v}) v(id, st, prev, x) where o.id = v.id`);
      }
      await tx.execute(sql`update timetable_exceptions set status = 'reverted', reverted_by = ${scope.userId}::uuid, reverted_by_name = ${scope.userName}, reverted_at = now() where id in (${sql.join(part.map((i) => sql`${i.e.id}::uuid`), sql`, `)})`);
    }
    await tx.update(bulkChanges).set({ status: "reverted", revertedBy: scope.userId, revertedByName: scope.userName, revertedAt: new Date() }).where(eq(bulkChanges.id, b.id));
    await audit(tx, { userId: scope.userId, userName: scope.userName, branchId: b.branchId, action: "timetable.bulk_revert", entity: "bulk_change", entityId: b.id, details: { restored: items.length }, ip });
    const byBatch = new Map<string, typeof items>();
    for (const i of items) byBatch.set(i.o.batchId, [...(byBatch.get(i.o.batchId) ?? []), i]);
    const notices: BulkNotice[] = [...byBatch.values()].map((list) => {
      const dates = list.map((i) => (i.e.before as { date?: string }).date ?? i.o.date).sort();
      return {
        batchId: list[0].o.batchId,
        kind: "class_restored",
        title: "Schedule change undone",
        body: `${list[0].batchName}: ${list.length} ${list.length === 1 ? "class is" : "classes are"} back as originally scheduled (${dayLabel(dates[0])}${dates.length > 1 ? ` to ${dayLabel(dates[dates.length - 1])}` : ""}).`,
        startsOn: dates[0],
        endsOn: dates[dates.length - 1],
        teacherIds: list.flatMap((i) => [i.o.teacherId, i.e.newTeacherId, (i.e.before as { teacherId?: string | null }).teacherId ?? null].filter((t): t is string => !!t)),
      };
    });
    await notifyBulk(tx, scope, { bulkId: b.id, branchId: b.branchId }, notices);
    return { restored: items.length };
  });
}

export type BulkRow = { id: string; kind: "shift" | "teacher_swap"; summary: string; classCount: number; skippedCount: number; status: "published" | "reverted"; createdByName: string; createdAt: Date; revertedByName: string; branchName: string };

/** Recent bulk changes of the caller's branches, newest first (admins only). */
export async function listBulkChanges(db: DB, scope: Scope, opts: { limit?: number; sinceDays?: number } = {}): Promise<BulkRow[]> {
  if (scope.role !== "super_admin" && scope.role !== "branch_admin") return [];
  const since = new Date(Date.now() - (opts.sinceDays ?? 60) * 86_400_000);
  const rows = await db
    .select({ b: bulkChanges, branchName: sql<string>`(select br.name from branches br where br.id = bulk_changes.branch_id)` })
    .from(bulkChanges)
    .where(and(branchCond(scope, bulkChanges.branchId), sql`${bulkChanges.createdAt} >= ${since.toISOString()}::timestamptz`))
    .orderBy(desc(bulkChanges.createdAt), desc(bulkChanges.id))
    .limit(Math.min(opts.limit ?? 20, 100));
  return rows.map(({ b, branchName }) => ({ id: b.id, kind: b.kind, summary: b.summary, classCount: b.classCount, skippedCount: b.skippedCount, status: b.status, createdByName: b.createdByName, createdAt: b.createdAt, revertedByName: b.revertedByName, branchName }));
}

