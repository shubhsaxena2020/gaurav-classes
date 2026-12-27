import { and, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, collectionsDaily, liveClasses, liveEvents, livePresence, registrationRequests, timetableOccurrences as occ, users } from "@/db/schema";
import { AuthzError } from "@/lib/errors";
import { todayIST } from "@/lib/money";
import { can } from "@/lib/permissions";
import { listRooms } from "./live-classes";
import { liveFeed } from "./live-events";
import { ensureOccurrences } from "./occurrences";
import { branchCond, type Scope } from "./scope";

export async function centreNow(db: DB, s: Scope, now = new Date()) {
  if (!can(s.role, "live.view")) throw new AuthzError();
  const today = todayIST(now);
  const midnight = new Date(today + "T00:00:00+05:30");
  await ensureOccurrences(db, { from: today, to: today, branchIds: s.all ? undefined : s.branchIds });
  const [events, rooms, schedule, visitors, [money], [admissions], [orders]] = await Promise.all([
    liveFeed(db, s), listRooms(db, s),
    db.select({ id: occ.id, batch: batches.name, subject: occ.subject, start: occ.startMin, end: occ.endMin, room: occ.room, teacher: users.name,
      present: sql<string[] | null>`(select array(select st.name from enrolments en join students st on st.id=en.student_id
        where en.batch_id=${occ.batchId} and en.status='active' and en.joined_on<=${today} and st.active and st.deleted_at is null
        and not exists(select from attendance_exceptions x where x.sheet_id=a.id and x.student_id=st.id and x.code<>'late') order by st.name)
        from attendance_sheets a where a.occurrence_id=${occ.id})` })
      .from(occ).innerJoin(batches, eq(batches.id, occ.batchId)).leftJoin(users, eq(users.id, occ.teacherId))
      .where(and(branchCond(s, occ.branchId), eq(occ.date, today), inArray(occ.status, ["extra", "scheduled", "completed"]))).orderBy(occ.startMin).limit(200),
    db.select({ classId: livePresence.classId, name: users.name, student: sql<boolean>`${users.role}='student'` })
      .from(livePresence).innerJoin(liveClasses, eq(liveClasses.id, livePresence.classId)).innerJoin(users, eq(users.id, livePresence.userId))
      .where(and(branchCond(s, livePresence.branchId), isNull(liveClasses.endedAt), gte(livePresence.seenAt, new Date(+now - 12000)))),
    db.select({ net: sql<number>`coalesce(sum(received_paise-refunded_paise),0)`.mapWith(Number) }).from(collectionsDaily)
      .where(and(branchCond(s, collectionsDaily.branchId), eq(collectionsDaily.day, today))),
    db.select({ n: sql<number>`count(*)::int` }).from(registrationRequests).where(and(branchCond(s, registrationRequests.branchId), gte(registrationRequests.createdAt, midnight))),
    db.select({ n: sql<number>`count(*)::int` }).from(liveEvents).where(and(branchCond(s, liveEvents.branchId), gte(liveEvents.createdAt, midnight), eq(liveEvents.kind, "order_placed"))),
  ]);
  const linked = new Set(rooms.map(r => r.occurrenceId));
  const classes = [
    ...rooms.filter(r => !r.endedAt && (r.startedAt || todayIST(r.plannedAt) === today)).map(r => ({
      id: r.id, title: r.title, batch: r.batch, location: r.source === "board" ? "Whiteboard" : r.source === "youtube" ? "YouTube Live" : "Meeting",
      start: +(r.startedAt ?? r.plannedAt), duration: r.duration, running: !!r.startedAt, online: true,
      present: visitors.filter(v => v.classId === r.id).map(v => v.name),
    })),
    ...schedule.filter(o => !linked.has(o.id) && +midnight + o.end * 60000 > +now).map(o => ({
      id: o.id, title: o.subject || o.batch, batch: o.subject ? o.batch : o.teacher ?? "", location: o.room || "At centre",
      start: +midnight + o.start * 60000, duration: o.end - o.start, running: +midnight + o.start * 60000 <= +now, online: false, present: o.present,
    })),
  ].sort((a, b) => a.start - b.start);
  return { now: +now, classes, net: money.net, admissions: admissions.n, orders: orders.n, viewers: visitors.filter(v => v.student).length, events };
}
