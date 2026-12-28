import { and, asc, desc, eq, gte, inArray, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { attendanceSheets, batches, batchTeachers, branches, timetableExceptions, timetableOccurrences, timetableSlots, userBranches, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, formatDate, isRealDate, todayIST } from "@/lib/money";
import { isScheduleReason, SCHEDULE_REASONS } from "@/lib/schedule-reasons";
import { isUuid } from "./access";
import { batchLabel, notifyClassChange, type EventInput } from "./notifications";
import { branchCond, type Scope } from "./scope";
import { formatHm, parseHm, placementClashes, WEEKDAYS, type Clash } from "./timetable";

/**
 * Occurrences and exceptions (ERP-STUDY section 3). timetable_slots is the weekly template and is never edited for a one-off change:
 * a slot is materialised into one occurrence per date, and cancel / move / extra / substitute / room change act on occurrences.
 * Every reader (student home, teacher view, attendance) reads occurrences, so a change shows everywhere at once.
 */

export type Occ = typeof timetableOccurrences.$inferSelect;
type Exc = typeof timetableExceptions.$inferSelect;

/** Statuses that occupy their time (a cancelled or moved-away class frees its teacher, room and batch). */
export const OCCUPYING = ["scheduled", "extra", "completed"] as const;
export const LOCK = sql`select pg_advisory_xact_lock(hashtext('gc-timetable'))`;
export const MAX_WINDOW_DAYS = 62;
const MAX_AHEAD_DAYS = 366;

const isoWeekday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay() || 7;
const dayLabels = new Map<string, string>();
/** "Sun 06 Dec 2026". Memoized: formatDate builds an Intl formatter per call, which dominated a 265-class bulk change before this. */
export const dayLabel = (d: string) => {
  let l = dayLabels.get(d);
  if (l === undefined) {
    l = `${WEEKDAYS[isoWeekday(d) - 1].slice(0, 3)} ${formatDate(d)}`;
    if (dayLabels.size > 2000) dayLabels.clear();
    dayLabels.set(d, l);
  }
  return l;
};
export const timeLabel = (a: number, b: number) => `${formatHm(a)}-${formatHm(b)}`;
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

// ---------------------------------------------------------------------------------------------
// Generator
// ---------------------------------------------------------------------------------------------
/**
 * Turns weekly slots into occurrences for [from, to] (at most 62 days). Idempotent: (slot, date) is unique and existing rows are never touched,
 * so running it twice, concurrently, or after an exception changes nothing. Batches outside their start/end dates, closed or deleted batches
 * and removed slots produce nothing. `batchIds` / `branchIds` narrow the work to what a page needs.
 */
export async function ensureOccurrences(db: DB, o: { from: string; to: string; batchIds?: string[]; branchIds?: string[] }): Promise<void> {
  if (!isRealDate(o.from) || !isRealDate(o.to) || o.to < o.from) return;
  const to = daysBetween(o.from, o.to) > MAX_WINDOW_DAYS ? addDays(o.from, MAX_WINDOW_DAYS) : o.to;
  if (o.batchIds && !o.batchIds.length) return;
  if (o.branchIds && !o.branchIds.length) return;
  const uuids = (ids: string[]) => sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `);
  // One statement. `src` is evaluated once (materialized, so the generated ids are the same everywhere it is used). A class that falls inside a published
  // closure is born cancelled, with its own exception row under the closure, so "future generated classes" obey closures exactly like existing ones.
  await db.execute(sql`
    with src as materialized (
      select gen_random_uuid() as id, gen_random_uuid() as eid, s.id as slot_id, s.batch_id, s.branch_id, g.d::date as d, s.start_min, s.end_min, s.room, s.teacher_id, s.subject,
             (case when exists (select 1 from attendance_sheets a where a.batch_id = s.batch_id and a.sheet_date = g.d::date and a.occurrence_id is null)
                        and s.start_min = (select min(s2.start_min) from timetable_slots s2 where s2.batch_id = s.batch_id and s2.weekday = s.weekday and s2.deleted_at is null)
                   then 'completed' else 'scheduled' end) as st,
             c.id as closure_id, c.kind::text as ckind, c.title as ctitle, c.created_by as cby, c.created_by_name as cname
      from timetable_slots s
      join batches b on b.id = s.batch_id
      cross join generate_series(${o.from}::date, ${to}::date, interval '1 day') as g(d)
      left join lateral (
        select cl.id, cl.kind, cl.title, cl.created_by, cl.created_by_name from closures cl
        where cl.status = 'published' and g.d::date between cl.date_from and cl.date_to and (cl.branch_id is null or cl.branch_id = s.branch_id)
        order by cl.created_at, cl.id limit 1
      ) c on true
      where s.deleted_at is null and b.deleted_at is null and b.active
        and extract(isodow from g.d) = s.weekday
        and (s.effective_from is null or g.d::date >= s.effective_from)
        and (b.start_date is null or g.d::date >= b.start_date)
        and (b.end_date is null or g.d::date <= b.end_date)
        ${o.batchIds ? sql`and s.batch_id in (${uuids(o.batchIds)})` : sql``}
        ${o.branchIds ? sql`and s.branch_id in (${uuids(o.branchIds)})` : sql``}
      order by s.id, g.d -- one insertion order for everyone, so concurrent runs wait for each other instead of deadlocking
    ),
    ins as (
      insert into timetable_occurrences (id, slot_id, batch_id, branch_id, "date", start_min, end_min, room, teacher_id, subject, status, source, exception_id, version)
      select id, slot_id, batch_id, branch_id, d, start_min, end_min, room, teacher_id, subject,
             (case when closure_id is not null and st = 'scheduled' then 'cancelled' else st end)::occurrence_status, 'template'::occurrence_source,
             case when closure_id is not null and st = 'scheduled' then eid end, case when closure_id is not null and st = 'scheduled' then 2 else 1 end
      from src
      order by slot_id, d
      on conflict (slot_id, "date") where slot_id is not null do nothing
      returning id
    )
    insert into timetable_exceptions (id, branch_id, kind, occurrence_id, reason_code, note, before, target_version, created_by, created_by_name, closure_id)
    select src.eid, src.branch_id, 'cancel', src.id,
           case src.ckind when 'holiday' then 'holiday' when 'exam' then 'exam' when 'weather' then 'weather' else 'other' end, left(src.ctitle, 200),
           jsonb_build_object('status', 'scheduled', 'date', src.d::text, 'startMin', src.start_min, 'endMin', src.end_min, 'room', src.room, 'teacherId', src.teacher_id, 'subject', src.subject, 'exceptionId', null, 'version', 1),
           2, src.cby, src.cname, src.closure_id
    from src join ins on ins.id = src.id
    where src.closure_id is not null and src.st = 'scheduled'`);
}

// ---------------------------------------------------------------------------------------------
// canPlace: the one clash check for weekly slots (via placementClashes) and every one-off change
// ---------------------------------------------------------------------------------------------
export type PlaceCandidate = { date: string; branchId: string; batchId: string; teacherId: string | null; room: string; startMin: number; endMin: number };

/**
 * Can this class sit on this date? Same rules as adding a weekly slot (batch, teacher at any branch, room within the branch; touching times
 * do not overlap), checked against the real classes of that date. Call it inside the timetable lock. `ignoreIds` are occurrences being
 * vacated by the same change (the original of a move, the occurrence being edited).
 */
export async function canPlace(tx: DB, c: PlaceCandidate, ignoreIds: string[] = []): Promise<Clash[]> {
  await ensureOccurrences(tx, { from: c.date, to: c.date });
  const room = c.room.trim().toLowerCase();
  const rows = await tx
    .select({
      id: timetableOccurrences.id,
      branchId: timetableOccurrences.branchId,
      batchId: timetableOccurrences.batchId,
      teacherId: timetableOccurrences.teacherId,
      room: timetableOccurrences.room,
      startMin: timetableOccurrences.startMin,
      endMin: timetableOccurrences.endMin,
      batchName: batches.name,
      teacherName: sql<string>`coalesce(${users.name}, '')`,
    })
    .from(timetableOccurrences)
    .innerJoin(batches, eq(batches.id, timetableOccurrences.batchId))
    .leftJoin(users, eq(users.id, timetableOccurrences.teacherId))
    .where(
      and(
        eq(timetableOccurrences.date, c.date),
        inArray(timetableOccurrences.status, [...OCCUPYING]),
        ignoreIds.length ? notInArray(timetableOccurrences.id, ignoreIds) : undefined,
        sql`(${timetableOccurrences.batchId} = ${c.batchId} or ${c.teacherId ? sql`${timetableOccurrences.teacherId} = ${c.teacherId}` : sql`false`} or (${timetableOccurrences.branchId} = ${c.branchId} and ${room !== ""} and lower(${timetableOccurrences.room}) = ${room}))`,
      ),
    );
  return rows.flatMap((r) => placementClashes(c, r, dayLabel(c.date)));
}

function refuseOnClash(clashes: Clash[]) {
  if (clashes.length) throw new UserError(`Clash: ${[...new Set(clashes.map((c) => c.message))].join(" ")}`);
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------
export type Badge = { kind: "cancelled" | "moved_away" | "moved" | "extra" | "substitute" | "room"; text: string };
export type OccurrenceRow = {
  id: string;
  slotId: string | null;
  batchId: string;
  batchName: string;
  branchId: string;
  branchName: string;
  date: string;
  startMin: number;
  endMin: number;
  room: string;
  teacherId: string | null;
  teacherName: string;
  subject: string;
  status: Occ["status"];
  source: Occ["source"];
  version: number;
  reasonCode: string;
  /** True while students should attend this class (not cancelled, not moved away). */
  live: boolean;
  badges: Badge[];
};

type RawRow = Omit<OccurrenceRow, "live" | "badges"> & { movedFromId: string | null; slotRoom: string | null; slotTeacherId: string | null; slotTeacherName: string | null };

async function decorate(db: DB, rows: RawRow[]): Promise<OccurrenceRow[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const fromIds = rows.map((r) => r.movedFromId).filter((x): x is string => !!x);
  const [movedTo, movedFrom] = await Promise.all([
    rows.some((r) => r.status === "rescheduled")
      ? db.select({ fromId: timetableOccurrences.movedFromId, date: timetableOccurrences.date, startMin: timetableOccurrences.startMin, endMin: timetableOccurrences.endMin }).from(timetableOccurrences).where(inArray(timetableOccurrences.movedFromId, ids))
      : Promise.resolve([]),
    fromIds.length ? db.select({ id: timetableOccurrences.id, date: timetableOccurrences.date, startMin: timetableOccurrences.startMin, endMin: timetableOccurrences.endMin }).from(timetableOccurrences).where(inArray(timetableOccurrences.id, fromIds)) : Promise.resolve([]),
  ]);
  return rows.map(({ movedFromId, slotRoom, slotTeacherId, slotTeacherName, ...r }) => {
    const badges: Badge[] = [];
    const reason = r.reasonCode && isScheduleReason(r.reasonCode) ? ` (${SCHEDULE_REASONS[r.reasonCode]})` : "";
    if (r.status === "cancelled") badges.push({ kind: "cancelled", text: `Cancelled${reason}` });
    if (r.status === "rescheduled") {
      const to = movedTo.find((m) => m.fromId === r.id);
      badges.push({ kind: "moved_away", text: to ? `Moved to ${dayLabel(to.date)} ${timeLabel(to.startMin, to.endMin)}${reason}` : `Moved${reason}` });
    }
    if (movedFromId) {
      const from = movedFrom.find((m) => m.id === movedFromId);
      badges.push({ kind: "moved", text: from ? `Moved from ${dayLabel(from.date)} ${timeLabel(from.startMin, from.endMin)}` : "Moved" });
    } else if (r.source === "exception" && r.status !== "cancelled") {
      badges.push({ kind: "extra", text: "Extra class" });
    }
    if (r.slotId && r.status !== "cancelled" && r.status !== "rescheduled") {
      if (slotTeacherId && r.teacherId && r.teacherId !== slotTeacherId) badges.push({ kind: "substitute", text: `Substitute: ${r.teacherName || "another teacher"} (instead of ${slotTeacherName || "the usual teacher"})` });
      if (slotRoom !== null && r.room.trim().toLowerCase() !== slotRoom.trim().toLowerCase()) badges.push({ kind: "room", text: r.room ? `Room changed to ${r.room}${slotRoom ? ` (was ${slotRoom})` : ""}` : "Room changed" });
    }
    return { ...r, live: r.status !== "cancelled" && r.status !== "rescheduled", badges };
  });
}

const baseSelect = {
  id: timetableOccurrences.id,
  slotId: timetableOccurrences.slotId,
  batchId: timetableOccurrences.batchId,
  batchName: batches.name,
  branchId: timetableOccurrences.branchId,
  branchName: branches.name,
  date: timetableOccurrences.date,
  startMin: timetableOccurrences.startMin,
  endMin: timetableOccurrences.endMin,
  room: timetableOccurrences.room,
  teacherId: timetableOccurrences.teacherId,
  teacherName: sql<string>`coalesce(${users.name}, '')`,
  subject: timetableOccurrences.subject,
  status: timetableOccurrences.status,
  source: timetableOccurrences.source,
  version: timetableOccurrences.version,
  reasonCode: sql<string>`coalesce(${timetableExceptions.reasonCode}, '')`,
  movedFromId: timetableOccurrences.movedFromId,
  slotRoom: sql<string | null>`${timetableSlots.room}`,
  slotTeacherId: sql<string | null>`${timetableSlots.teacherId}`,
  slotTeacherName: sql<string | null>`(select u2.name from users u2 where u2.id = ${timetableSlots.teacherId})`,
};

function occurrenceQuery(db: DB) {
  return db
    .select(baseSelect)
    .from(timetableOccurrences)
    .innerJoin(batches, eq(batches.id, timetableOccurrences.batchId))
    .innerJoin(branches, eq(branches.id, timetableOccurrences.branchId))
    .leftJoin(users, eq(users.id, timetableOccurrences.teacherId))
    .leftJoin(timetableSlots, eq(timetableSlots.id, timetableOccurrences.slotId))
    .leftJoin(timetableExceptions, eq(timetableExceptions.id, timetableOccurrences.exceptionId));
}

const STAFF = ["super_admin", "branch_admin", "teacher"];

/** A teacher sees the classes of batches they teach and any class they cover; admins see their branches. */
const teacherSees = (scope: Scope) =>
  scope.role === "teacher" ? sql`(exists (select 1 from ${batchTeachers} bt where bt.batch_id = ${timetableOccurrences.batchId} and bt.teacher_id = ${scope.userId}) or ${timetableOccurrences.teacherId} = ${scope.userId})` : undefined;

/** Classes between two dates (inclusive, at most 62 days) for staff. Cancelled and moved classes are included and badged. */
export async function listOccurrences(db: DB, scope: Scope, opts: { from: string; to: string; batchId?: string; branchId?: string; limit?: number; fullWeek?: boolean }): Promise<OccurrenceRow[]> {
  if (!STAFF.includes(scope.role)) return [];
  const to = daysBetween(opts.from, opts.to) > MAX_WINDOW_DAYS ? addDays(opts.from, MAX_WINDOW_DAYS) : opts.to;
  await ensureOccurrences(db, { from: opts.from, to, branchIds: scope.all ? undefined : scope.branchIds });
  const query = occurrenceQuery(db)
    .where(
      and(
        branchCond(scope, timetableOccurrences.branchId),
        opts.branchId ? eq(timetableOccurrences.branchId, opts.branchId) : undefined,
        opts.batchId ? eq(timetableOccurrences.batchId, opts.batchId) : undefined,
        gte(timetableOccurrences.date, opts.from),
        lte(timetableOccurrences.date, to),
        teacherSees(scope),
      ),
    )
    .orderBy(asc(timetableOccurrences.date), asc(timetableOccurrences.startMin), asc(timetableOccurrences.id));
  const rows = opts.fullWeek && daysBetween(opts.from, to) === 6 ? await query : await query.limit(Math.min(opts.limit ?? 500, 500));
  return decorate(db, rows);
}

/** Classes of the given batches between two dates, for a student or parent (the caller proved access to these batches). */
export async function occurrencesForBatches(db: DB, batchIds: string[], from: string, to: string): Promise<OccurrenceRow[]> {
  if (!batchIds.length) return [];
  await ensureOccurrences(db, { from, to, batchIds });
  const rows = await occurrenceQuery(db)
    .where(and(inArray(timetableOccurrences.batchId, batchIds), gte(timetableOccurrences.date, from), lte(timetableOccurrences.date, to)))
    .orderBy(asc(timetableOccurrences.date), asc(timetableOccurrences.startMin), asc(timetableOccurrences.id));
  return decorate(db, rows);
}

export type ExceptionRow = {
  id: string;
  kind: Exc["kind"];
  status: Exc["status"];
  occurrenceId: string;
  batchName: string;
  date: string;
  startMin: number;
  reasonLabel: string;
  note: string;
  createdByName: string;
  createdById: string | null;
  createdAt: Date;
  revertedByName: string;
  /** True when this is the newest published change on its class, so reverting it is allowed now. */
  revertable: boolean;
};

/** Recent changes (newest first), for the Changes list with its Revert buttons. Teachers see their own. */
export async function listExceptions(db: DB, scope: Scope, opts: { limit?: number; sinceDays?: number } = {}): Promise<ExceptionRow[]> {
  if (!STAFF.includes(scope.role)) return [];
  const since = new Date(Date.now() - (opts.sinceDays ?? 30) * 86_400_000);
  const rows = await db
    .select({ e: timetableExceptions, batchName: batches.name, date: timetableOccurrences.date, startMin: timetableOccurrences.startMin })
    .from(timetableExceptions)
    .innerJoin(timetableOccurrences, eq(timetableOccurrences.id, timetableExceptions.occurrenceId))
    .innerJoin(batches, eq(batches.id, timetableOccurrences.batchId))
    .where(and(branchCond(scope, timetableExceptions.branchId), isNull(timetableExceptions.closureId), isNull(timetableExceptions.bulkId), gte(timetableExceptions.createdAt, since), scope.role === "teacher" ? eq(timetableExceptions.createdBy, scope.userId) : undefined))
    .orderBy(desc(timetableExceptions.createdAt), desc(timetableExceptions.id))
    .limit(Math.min(opts.limit ?? 30, 100));
  const out: ExceptionRow[] = [];
  for (const r of rows) {
    const ids = [r.e.occurrenceId, r.e.resultOccurrenceId].filter((x): x is string => !!x);
    const newer = r.e.status === "published" ? await laterPublished(db, r.e, ids) : false;
    out.push({
      id: r.e.id,
      kind: r.e.kind,
      status: r.e.status,
      occurrenceId: r.e.occurrenceId,
      batchName: r.batchName,
      date: r.date,
      startMin: r.startMin,
      reasonLabel: isScheduleReason(r.e.reasonCode) ? SCHEDULE_REASONS[r.e.reasonCode] : "",
      note: r.e.note,
      createdByName: r.e.createdByName,
      createdById: r.e.createdBy,
      createdAt: r.e.createdAt,
      revertedByName: r.e.revertedByName,
      revertable: r.e.status === "published" && !newer,
    });
  }
  return out;
}

async function laterPublished(db: DB, e: Exc, occurrenceIds: string[]): Promise<boolean> {
  const [x] = await db
    .select({ id: timetableExceptions.id })
    .from(timetableExceptions)
    .where(
      and(
        eq(timetableExceptions.status, "published"),
        sql`${timetableExceptions.id} <> ${e.id}`,
        // Compared inside the database so microsecond precision is not lost in a JS Date.
        sql`${timetableExceptions.createdAt} > (select x.created_at from timetable_exceptions x where x.id = ${e.id})`,
        or(inArray(timetableExceptions.occurrenceId, occurrenceIds), inArray(timetableExceptions.resultOccurrenceId, occurrenceIds)),
      ),
    )
    .limit(1);
  return !!x;
}

// ---------------------------------------------------------------------------------------------
// Attendance hooks
// ---------------------------------------------------------------------------------------------
/** Why a batch has no attendance sheet on this date, or null when it does. A date with no generated classes (older data) is left open. */
export async function attendanceBlock(db: DB, batchId: string, date: string): Promise<string | null> {
  const rows = await db.select({ status: timetableOccurrences.status }).from(timetableOccurrences).where(and(eq(timetableOccurrences.batchId, batchId), eq(timetableOccurrences.date, date)));
  if (!rows.length || rows.some((r) => (LIVE_STATUSES as readonly string[]).includes(r.status))) return null;
  return notLiveMessage(rows.map((r) => r.status));
}

/** Statuses of a class that takes a sheet; a cancelled or moved-away class has none. */
export const LIVE_STATUSES = ["scheduled", "extra", "completed"] as const;
/** Why classes with these statuses (none of them live) have no sheet. */
export const notLiveMessage = (statuses: string[]) =>
  statuses.every((s) => s === "cancelled") ? "This class was cancelled, so there is no attendance sheet for it." : "This class was moved to another time. Mark attendance on the new date.";

/** Called when a sheet is saved: that class becomes completed. */
export async function completeOccurrence(tx: DB, occurrenceId: string) {
  await tx
    .update(timetableOccurrences)
    .set({ status: "completed", version: sql`${timetableOccurrences.version} + 1`, updatedAt: new Date() })
    .where(and(eq(timetableOccurrences.id, occurrenceId), inArray(timetableOccurrences.status, ["scheduled", "extra"])));
}

// ---------------------------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------------------------
type Reason = { reasonCode: string; note?: string };
const cleanReason = (r: Reason, required: boolean) => {
  const code = (r.reasonCode ?? "").trim();
  if (!isScheduleReason(code) && (required || code)) throw new UserError("Pick a reason.");
  return { reasonCode: code, note: (r.note ?? "").trim().slice(0, 200) };
};

async function loadForChange(tx: DB, scope: Scope, id: string): Promise<Occ> {
  if (!isUuid(id)) throw new UserError("Class not found.");
  const [o] = await tx.select().from(timetableOccurrences).where(and(eq(timetableOccurrences.id, id), branchCond(scope, timetableOccurrences.branchId))).for("update");
  if (!o) throw new UserError("Class not found.");
  await assertMayChange(tx, scope, o.batchId, o.teacherId);
  return o;
}

/** Admins: any class in their branches. Teachers: classes of batches they teach, or ones they cover. Everyone else: no. */
async function assertMayChange(tx: DB, scope: Scope, batchId: string, teacherId: string | null) {
  if (scope.role === "super_admin" || scope.role === "branch_admin") return;
  if (scope.role === "teacher") {
    if (teacherId === scope.userId) return;
    const [bt] = await tx.select({ t: batchTeachers.teacherId }).from(batchTeachers).where(and(eq(batchTeachers.batchId, batchId), eq(batchTeachers.teacherId, scope.userId)));
    if (bt) return;
  }
  throw new AuthzError("You can only change your own classes.");
}

function assertChangeable(o: Occ) {
  if (o.status === "cancelled") throw new UserError("This class is already cancelled.");
  if (o.status === "rescheduled") throw new UserError("This class was already moved.");
  if (o.status === "completed") throw new UserError("Attendance was already marked for this class, so it can no longer be changed.");
  if (o.date < todayIST()) throw new UserError("That class is in the past and can no longer be changed.");
}

/** A class has a sheet when one is attached to it, or when an older unattached sheet of that batch and date exists. */
async function assertNoAttendance(tx: DB, occurrenceId: string, batchId: string, date: string) {
  const [a] = await tx
    .select({ id: attendanceSheets.id })
    .from(attendanceSheets)
    .where(or(eq(attendanceSheets.occurrenceId, occurrenceId), and(isNull(attendanceSheets.occurrenceId), eq(attendanceSheets.batchId, batchId), eq(attendanceSheets.sheetDate, date))))
    .limit(1);
  if (a) throw new UserError("Attendance has already been marked for this class, so it can no longer be changed.");
}

export const snapshot = (o: Occ) => ({ status: o.status, date: o.date, startMin: o.startMin, endMin: o.endMin, room: o.room, teacherId: o.teacherId, subject: o.subject, exceptionId: o.exceptionId, version: o.version });
export type Snapshot = ReturnType<typeof snapshot>;

function parseTimes(startRaw: string, endRaw: string) {
  const startMin = parseHm(startRaw);
  const endMin = parseHm(endRaw);
  if (startMin === null || endMin === null) throw new UserError("Enter times like 17:00.");
  if (endMin <= startMin) throw new UserError("The class must end after it starts.");
  return { startMin, endMin };
}

function assertFutureDate(date: string) {
  if (!isRealDate(date)) throw new UserError("Pick a valid date.");
  const today = todayIST();
  if (date < today) throw new UserError("Pick today or a later date.");
  if (daysBetween(today, date) > MAX_AHEAD_DAYS) throw new UserError("That date is too far ahead.");
}

type Ctx = { scope: Scope; ip: string };
type RecordInput = {
  branchId: string;
  kind: Exc["kind"];
  occurrenceId: string;
  resultOccurrenceId?: string;
  reason: { reasonCode: string; note: string };
  before: Snapshot | Record<string, never>;
  newDate?: string;
  newStartMin?: number;
  newEndMin?: number;
  newRoom?: string;
  newTeacherId?: string | null;
  targetVersion: number;
  resultVersion?: number;
};

async function record(tx: DB, ctx: Ctx, o: RecordInput) {
  const [e] = await tx
    .insert(timetableExceptions)
    .values({
      branchId: o.branchId,
      kind: o.kind,
      occurrenceId: o.occurrenceId,
      resultOccurrenceId: o.resultOccurrenceId,
      reasonCode: o.reason.reasonCode,
      note: o.reason.note,
      before: o.before,
      newDate: o.newDate,
      newStartMin: o.newStartMin,
      newEndMin: o.newEndMin,
      newRoom: o.newRoom,
      newTeacherId: o.newTeacherId ?? undefined,
      targetVersion: o.targetVersion,
      resultVersion: o.resultVersion,
      createdBy: ctx.scope.userId,
      createdByName: ctx.scope.userName,
    })
    .returning();
  return e;
}

const auditChange = (tx: DB, ctx: Ctx, action: string, e: { id: string; branchId: string }, details: Record<string, unknown>) =>
  audit(tx, { userId: ctx.scope.userId, userName: ctx.scope.userName, branchId: e.branchId, action, entity: "timetable_exception", entityId: e.id, details, ip: ctx.ip });

/** Reason as a short sentence for a notification ("Reason: Teacher unwell."). */
const reasonText = (r: { reasonCode: string; note?: string }) => {
  const label = isScheduleReason(r.reasonCode) ? SCHEDULE_REASONS[r.reasonCode] : "";
  const note = (r.note ?? "").trim();
  return label || note ? ` Reason: ${[label, note].filter(Boolean).join(" - ")}.` : "";
};

/**
 * Tells everyone affected, inside the transaction of the change: one event, a row per student on the batch, each parent and the teachers.
 * `o` is the class as it stands after the change; `teacherIds` are the teachers who need to know.
 */
async function notify(tx: DB, ctx: Ctx, input: { kind: EventInput["kind"]; title: string; text: (what: string) => string; o: Occ; exceptionId: string; resultOccurrenceId?: string; version: number; teacherIds: (string | null)[]; startsOn?: string }) {
  const name = await batchLabel(tx, input.o.batchId);
  const what = `${input.o.subject ? `${input.o.subject}, ` : ""}${name}, ${dayLabel(input.o.date)} ${timeLabel(input.o.startMin, input.o.endMin)}`;
  await notifyClassChange(
    tx,
    ctx.scope,
    { kind: input.kind, branchId: input.o.branchId, batchId: input.o.batchId, exceptionId: input.exceptionId, occurrenceId: input.o.id, resultOccurrenceId: input.resultOccurrenceId, startsOn: input.startsOn ?? input.o.date, version: input.version, title: input.title, body: input.text(what) },
    input.teacherIds.filter((t): t is string => !!t),
  );
}

/** Cancels one class. A reason is required. The class stays on the timetable struck through; it gets no attendance sheet. */
export async function cancelOccurrence(db: DB, scope: Scope, input: { occurrenceId: string } & Reason, ip = "") {
  const reason = cleanReason(input, true);
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.execute(LOCK);
    const o = await loadForChange(tx, scope, input.occurrenceId);
    assertChangeable(o);
    await assertNoAttendance(tx, o.id, o.batchId, o.date);
    const e = await record(tx, { scope, ip }, { branchId: o.branchId, kind: "cancel", occurrenceId: o.id, reason, before: snapshot(o), targetVersion: o.version + 1 });
    await tx.update(timetableOccurrences).set({ status: "cancelled", exceptionId: e.id, version: o.version + 1, updatedAt: new Date() }).where(eq(timetableOccurrences.id, o.id));
    await auditChange(tx, { scope, ip }, "timetable.cancel", e, { occurrenceId: o.id, batchId: o.batchId, date: o.date, reason: reason.reasonCode });
    await notify(tx, { scope, ip }, { kind: "class_cancelled", title: "Class cancelled", text: (w) => `${w} is cancelled.${reasonText(reason)}`, o, exceptionId: e.id, version: o.version + 1, teacherIds: [o.teacherId] });
    return { exceptionId: e.id, occurrenceId: o.id };
  });
}

/** Moves one class to another date and/or time. The original is marked moved (linked to the new class), the new one is a normal class on its date. */
export async function rescheduleOccurrence(db: DB, scope: Scope, input: { occurrenceId: string; date: string; start: string; end: string; room?: string } & Reason, ip = "") {
  const reason = cleanReason(input, true);
  assertFutureDate(input.date);
  const { startMin, endMin } = parseTimes(input.start, input.end);
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.execute(LOCK);
    const o = await loadForChange(tx, scope, input.occurrenceId);
    assertChangeable(o);
    await assertNoAttendance(tx, o.id, o.batchId, o.date);
    if (input.date === o.date && startMin === o.startMin && endMin === o.endMin) throw new UserError("That is the time it already has.");
    const room = input.room === undefined || input.room.trim() === "" ? o.room : input.room.trim().slice(0, 40);
    refuseOnClash(await canPlace(tx, { date: input.date, branchId: o.branchId, batchId: o.batchId, teacherId: o.teacherId, room, startMin, endMin }, [o.id]));
    const [n] = await tx
      .insert(timetableOccurrences)
      .values({ slotId: null, batchId: o.batchId, branchId: o.branchId, date: input.date, startMin, endMin, room, teacherId: o.teacherId, subject: o.subject, status: "scheduled", source: "exception", movedFromId: o.id, countsForAttendance: o.countsForAttendance })
      .returning();
    const e = await record(tx, { scope, ip }, { branchId: o.branchId, kind: "reschedule", occurrenceId: o.id, resultOccurrenceId: n.id, reason, before: snapshot(o), newDate: input.date, newStartMin: startMin, newEndMin: endMin, newRoom: room, newTeacherId: o.teacherId, targetVersion: o.version + 1, resultVersion: 1 });
    await tx.update(timetableOccurrences).set({ status: "rescheduled", exceptionId: e.id, version: o.version + 1, updatedAt: new Date() }).where(eq(timetableOccurrences.id, o.id));
    await tx.update(timetableOccurrences).set({ exceptionId: e.id }).where(eq(timetableOccurrences.id, n.id));
    await auditChange(tx, { scope, ip }, "timetable.reschedule", e, { occurrenceId: o.id, newOccurrenceId: n.id, batchId: o.batchId, date: o.date, newDate: input.date, reason: reason.reasonCode });
    await notify(tx, { scope, ip }, { kind: "class_moved", title: "Class moved", text: (w) => `${w} is moved to ${dayLabel(input.date)} ${timeLabel(startMin, endMin)}${room ? `, room ${room}` : ""}.${reasonText(reason)}`, o, exceptionId: e.id, resultOccurrenceId: n.id, version: o.version + 1, teacherIds: [o.teacherId] });
    return { exceptionId: e.id, occurrenceId: o.id, newOccurrenceId: n.id };
  });
}

/** Adds a one-off class for a batch. */
export async function addExtraClass(db: DB, scope: Scope, input: { batchId: string; date: string; start: string; end: string; room?: string; teacherId?: string | null; subject?: string; countsForAttendance?: boolean } & Reason, ip = "") {
  const reason = cleanReason(input, false);
  assertFutureDate(input.date);
  const { startMin, endMin } = parseTimes(input.start, input.end);
  if (!isUuid(input.batchId)) throw new UserError("Batch not found.");
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.execute(LOCK);
    const [batch] = await tx.select().from(batches).where(and(eq(batches.id, input.batchId), isNull(batches.deletedAt), branchCond(scope, batches.branchId)));
    if (!batch) throw new UserError("Batch not found.");
    if (!batch.active) throw new UserError("This batch is closed.");
    await assertMayChange(tx, scope, batch.id, input.teacherId ?? null);
    if (input.teacherId) {
      const [t] = await tx.select({ id: batchTeachers.teacherId }).from(batchTeachers).where(and(eq(batchTeachers.batchId, batch.id), eq(batchTeachers.teacherId, input.teacherId)));
      if (!t) throw new UserError("That teacher is not assigned to this batch.");
    }
    const room = (input.room ?? "").trim().slice(0, 40);
    refuseOnClash(await canPlace(tx, { date: input.date, branchId: batch.branchId, batchId: batch.id, teacherId: input.teacherId ?? null, room, startMin, endMin }));
    const [n] = await tx
      .insert(timetableOccurrences)
      .values({ slotId: null, batchId: batch.id, branchId: batch.branchId, date: input.date, startMin, endMin, room, teacherId: input.teacherId ?? null, subject: (input.subject ?? "").trim().slice(0, 60), status: "extra", source: "exception", countsForAttendance: input.countsForAttendance ?? true })
      .returning();
    const e = await record(tx, { scope, ip }, { branchId: batch.branchId, kind: "extra", occurrenceId: n.id, resultOccurrenceId: n.id, reason, before: {}, newDate: input.date, newStartMin: startMin, newEndMin: endMin, newRoom: room, newTeacherId: input.teacherId ?? null, targetVersion: 1, resultVersion: 1 });
    await tx.update(timetableOccurrences).set({ exceptionId: e.id }).where(eq(timetableOccurrences.id, n.id));
    await auditChange(tx, { scope, ip }, "timetable.extra", e, { occurrenceId: n.id, batchId: batch.id, date: input.date });
    await notify(tx, { scope, ip }, { kind: "class_extra", title: "Extra class added", text: (w) => `Extra class: ${w}${n.room ? `, room ${n.room}` : ""}.${reasonText(reason)}`, o: n, exceptionId: e.id, version: 1, teacherIds: [n.teacherId] });
    return { exceptionId: e.id, occurrenceId: n.id };
  });
}

/** Swaps the teacher of one class (admins only). The new teacher must be free at every branch; the original teacher is freed. */
export async function substituteTeacher(db: DB, scope: Scope, input: { occurrenceId: string; teacherId: string } & Reason, ip = "") {
  if (scope.role !== "super_admin" && scope.role !== "branch_admin") throw new AuthzError("Only admins can arrange a substitute teacher.");
  const reason = cleanReason(input, true);
  if (!isUuid(input.teacherId)) throw new UserError("Pick a teacher.");
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.execute(LOCK);
    const o = await loadForChange(tx, scope, input.occurrenceId);
    assertChangeable(o);
    await assertNoAttendance(tx, o.id, o.batchId, o.date);
    if (o.teacherId === input.teacherId) throw new UserError("That teacher already takes this class.");
    const [t] = await tx
      .select({ id: users.id })
      .from(users)
      .innerJoin(userBranches, eq(userBranches.userId, users.id))
      .where(and(eq(users.id, input.teacherId), eq(users.role, "teacher"), eq(users.active, true), isNull(users.deletedAt), eq(userBranches.branchId, o.branchId)));
    if (!t) throw new UserError("Pick a teacher of this branch.");
    refuseOnClash(await canPlace(tx, { date: o.date, branchId: o.branchId, batchId: o.batchId, teacherId: input.teacherId, room: o.room, startMin: o.startMin, endMin: o.endMin }, [o.id]));
    const e = await record(tx, { scope, ip }, { branchId: o.branchId, kind: "substitute", occurrenceId: o.id, reason, before: snapshot(o), newTeacherId: input.teacherId, targetVersion: o.version + 1 });
    await tx.update(timetableOccurrences).set({ teacherId: input.teacherId, exceptionId: e.id, version: o.version + 1, updatedAt: new Date() }).where(eq(timetableOccurrences.id, o.id));
    await auditChange(tx, { scope, ip }, "timetable.substitute", e, { occurrenceId: o.id, batchId: o.batchId, date: o.date, teacherId: input.teacherId, previousTeacherId: o.teacherId });
    const names = new Map((await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [input.teacherId, ...(o.teacherId ? [o.teacherId] : [])]))).map((u) => [u.id, u.name]));
    await notify(tx, { scope, ip }, { kind: "class_substitute", title: "Substitute teacher", text: (w) => `${w}: ${names.get(input.teacherId) ?? "another teacher"} will take this class${o.teacherId ? ` instead of ${names.get(o.teacherId) ?? "the usual teacher"}` : ""}.${reasonText(reason)}`, o: { ...o, teacherId: input.teacherId }, exceptionId: e.id, version: o.version + 1, teacherIds: [o.teacherId, input.teacherId] });
    return { exceptionId: e.id, occurrenceId: o.id };
  });
}

/** Changes the room of one class. Checked against the other classes of that branch on that date. */
export async function changeRoom(db: DB, scope: Scope, input: { occurrenceId: string; room: string } & Reason, ip = "") {
  const reason = cleanReason(input, false);
  const room = input.room.trim().slice(0, 40);
  if (!room) throw new UserError("Enter the new room.");
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.execute(LOCK);
    const o = await loadForChange(tx, scope, input.occurrenceId);
    assertChangeable(o);
    await assertNoAttendance(tx, o.id, o.batchId, o.date);
    if (o.room.trim().toLowerCase() === room.toLowerCase()) throw new UserError("That is the room it already has.");
    refuseOnClash(await canPlace(tx, { date: o.date, branchId: o.branchId, batchId: o.batchId, teacherId: o.teacherId, room, startMin: o.startMin, endMin: o.endMin }, [o.id]));
    const e = await record(tx, { scope, ip }, { branchId: o.branchId, kind: "room_change", occurrenceId: o.id, reason, before: snapshot(o), newRoom: room, targetVersion: o.version + 1 });
    await tx.update(timetableOccurrences).set({ room, exceptionId: e.id, version: o.version + 1, updatedAt: new Date() }).where(eq(timetableOccurrences.id, o.id));
    await auditChange(tx, { scope, ip }, "timetable.room", e, { occurrenceId: o.id, batchId: o.batchId, date: o.date });
    await notify(tx, { scope, ip }, { kind: "class_room", title: "Room changed", text: (w) => `${w}: now in ${room}${o.room ? ` (was ${o.room})` : ""}.${reasonText(reason)}`, o: { ...o, room }, exceptionId: e.id, version: o.version + 1, teacherIds: [o.teacherId] });
    return { exceptionId: e.id, occurrenceId: o.id };
  });
}

/**
 * Undoes one change, restoring the class as it was. Only the newest change on a class can be undone (undo them in reverse order), the class must
 * not have had attendance marked since, and the restored class must still fit (nobody may have taken its room, teacher or time meanwhile).
 */
export async function revertException(db: DB, scope: Scope, exceptionId: string, ip = "") {
  if (!isUuid(exceptionId)) throw new UserError("Change not found.");
  if (!STAFF.includes(scope.role)) throw new AuthzError();
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.execute(LOCK);
    const [e] = await tx.select().from(timetableExceptions).where(and(eq(timetableExceptions.id, exceptionId), branchCond(scope, timetableExceptions.branchId))).for("update");
    if (!e) throw new UserError("Change not found.");
    if (scope.role === "teacher" && e.createdBy !== scope.userId) throw new AuthzError("You can only undo your own changes.");
    if (e.status !== "published") throw new UserError("This change was already undone.");
    if (e.closureId || e.bulkId) throw new UserError(e.closureId ? "This class was cancelled by a closure. Undo the closure from Closures and holidays." : "This class was changed by a bulk change. Undo the whole bulk change from Bulk changes.");
    const ids = [e.occurrenceId, e.resultOccurrenceId].filter((x): x is string => !!x);
    if (await laterPublished(tx, e, ids)) throw new UserError("A later change was made to this class. Undo that one first.");
    const before = e.before as Partial<Snapshot>;
    const [target] = await tx.select().from(timetableOccurrences).where(eq(timetableOccurrences.id, e.occurrenceId)).for("update");
    if (!target) throw new UserError("That class no longer exists.");
    await assertNoAttendance(tx, target.id, target.batchId, target.date);
    if (target.date < todayIST()) throw new UserError("That class is in the past, so the change can no longer be undone.");
    const restore = async (patch: Partial<typeof timetableOccurrences.$inferInsert>) => {
      await tx
        .update(timetableOccurrences)
        .set({ ...patch, exceptionId: before.exceptionId ?? null, version: target.version + 1, updatedAt: new Date() })
        .where(eq(timetableOccurrences.id, target.id));
    };
    const place = (o: { date: string; room: string; teacherId: string | null; startMin: number; endMin: number }) =>
      canPlace(tx, { date: o.date, branchId: target.branchId, batchId: target.batchId, teacherId: o.teacherId, room: o.room, startMin: o.startMin, endMin: o.endMin }, [target.id]);

    if (e.kind === "cancel") {
      if (target.status !== "cancelled") throw new UserError("This class is no longer cancelled.");
      refuseOnClash(await place(target));
      await restore({ status: before.status ?? "scheduled" });
    } else if (e.kind === "substitute") {
      if (target.teacherId !== e.newTeacherId) throw new UserError("The teacher of this class was changed since.");
      refuseOnClash(await place({ ...target, teacherId: before.teacherId ?? null }));
      await restore({ teacherId: before.teacherId ?? null });
    } else if (e.kind === "room_change") {
      if (target.room !== e.newRoom) throw new UserError("The room of this class was changed since.");
      refuseOnClash(await place({ ...target, room: before.room ?? "" }));
      await restore({ room: before.room ?? "" });
    } else if (e.kind === "reschedule" || e.kind === "extra") {
      const resultId = e.resultOccurrenceId ?? e.occurrenceId;
      const [moved] = await tx.select().from(timetableOccurrences).where(eq(timetableOccurrences.id, resultId)).for("update");
      if (!moved) throw new UserError("That class no longer exists.");
      await assertNoAttendance(tx, moved.id, moved.batchId, moved.date);
      if (moved.date < todayIST()) throw new UserError("That class is in the past, so the change can no longer be undone.");
      if (moved.status !== "scheduled" && moved.status !== "extra") throw new UserError("The new class was already changed or completed.");
      if (e.kind === "reschedule") {
        if (target.status !== "rescheduled") throw new UserError("The original class was changed since.");
        await tx.delete(timetableOccurrences).where(eq(timetableOccurrences.id, moved.id));
        refuseOnClash(await place(target));
        await restore({ status: before.status ?? "scheduled" });
      } else {
        await tx.delete(timetableOccurrences).where(eq(timetableOccurrences.id, moved.id));
      }
    }
    await tx.update(timetableExceptions).set({ status: "reverted", revertedBy: scope.userId, revertedByName: scope.userName, revertedAt: new Date() }).where(eq(timetableExceptions.id, e.id));
    await audit(tx, { userId: scope.userId, userName: scope.userName, branchId: e.branchId, action: "timetable.revert", entity: "timetable_exception", entityId: e.id, details: { kind: e.kind, occurrenceId: e.occurrenceId }, ip });
    await notify(tx, { scope, ip }, {
      kind: "class_restored",
      title: e.kind === "extra" ? "Extra class called off" : "Schedule change undone",
      text: (w) => (e.kind === "extra" ? `${w} will not take place.` : `${w} is back as originally scheduled.`),
      o: target,
      exceptionId: e.id,
      version: target.version + 1,
      teacherIds: [target.teacherId, e.newTeacherId, before.teacherId ?? null],
    });
    return { exceptionId: e.id, kind: e.kind };
  });
}
