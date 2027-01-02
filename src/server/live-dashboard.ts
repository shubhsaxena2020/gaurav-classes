import { and, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { rowsOf } from "./rows";
import { batches, collectionsDaily, liveClasses, liveEvents, livePresence, payments, refunds, storeEntries, registrationRequests, timetableOccurrences as occ, users } from "@/db/schema";
import { AuthzError } from "@/lib/errors";
import { todayIST } from "@/lib/money";
import { can } from "@/lib/permissions";
import { listRooms } from "./live-classes";
import { members, sheetMembers } from "./live-members";
import { liveFeed } from "./live-events";
import { ensureOccurrences } from "./occurrences";
import { branchCond, type Scope } from "./scope";

export async function centreNow(db: DB, s: Scope, now = new Date()) {
  if (!can(s.role, "live.view")) throw new AuthzError();
  const today = todayIST(now);
  const midnight = new Date(today + "T00:00:00+05:30");
  const ready = ensureOccurrences(db, { from: today, to: today, branchIds: s.all ? undefined : s.branchIds });
  const [events, rooms, schedule, visitors, totals, liveSizes] = await Promise.all([
    liveFeed(db, s), listRooms(db, s),
    ready.then(() => db.select({ id: occ.id, batchId: occ.batchId, batch: batches.name, subject: occ.subject, start: occ.startMin, end: occ.endMin, room: occ.room, teacher: users.name,
      markedSize: sql<number>`coalesce((select roster_size from attendance_sheets where occurrence_id=${occ.id}),
        (select count(*)::int from enrolments en join students st on st.id=en.student_id
          where en.batch_id=${occ.batchId} and en.branch_id=${occ.branchId} and en.status='active'
            and en.joined_on<=${today} and st.active and st.deleted_at is null))`,
      present: sql<string[] | null>`(select array(select st.name from
        ${sheetMembers(sql`a.batch_id`,sql`a.sheet_date`,sql`a.occurrence_id`)} en join students st on st.id=en.student_id and st.branch_id=en.branch_id
        where st.active and st.deleted_at is null
        and not exists(select from attendance_exceptions x where x.sheet_id=a.id and x.student_id=st.id and x.code<>'late') order by st.name)
        from attendance_sheets a where a.occurrence_id=${occ.id})` })
      .from(occ).innerJoin(batches, eq(batches.id, occ.batchId)).leftJoin(users, eq(users.id, occ.teacherId))
      .where(and(branchCond(s, occ.branchId), eq(occ.date, today), inArray(occ.status, ["extra", "scheduled", "completed"]))).orderBy(occ.startMin).limit(200)),
    db.select({ classId: livePresence.classId, name: users.name, student: sql<boolean>`${users.role}='student'` })
      .from(livePresence).innerJoin(liveClasses, eq(liveClasses.id, livePresence.classId)).innerJoin(users, eq(users.id, livePresence.userId))
      .where(and(branchCond(s, livePresence.branchId), isNull(liveClasses.endedAt), gte(livePresence.seenAt, new Date(+now - 12000)))),
    db.execute(sql`
      with movements as (
        select created_at, amount_paise amount, false sale from payments
          where ${and(branchCond(s, payments.branchId), eq(payments.receivedOn, today))}
        union all select created_at, -amount_paise, false from refunds
          where ${and(branchCond(s, refunds.branchId), eq(refunds.refundedOn, today))}
        union all select created_at, amount, true from store_entries
          where ${and(branchCond(s, storeEntries.branchId), eq(storeEntries.day, today), isNull(storeEntries.paymentId))}
      ), hours as (
        select extract(hour from created_at at time zone 'Asia/Kolkata')::int h, sum(amount) amount
        from movements group by 1
      )
      select (select count(*)::int from registration_requests where ${and(branchCond(s, registrationRequests.branchId), gte(registrationRequests.createdAt, midnight))}) admissions,
        (select count(*)::int from live_events where ${and(branchCond(s, liveEvents.branchId), gte(liveEvents.createdAt, midnight), eq(liveEvents.kind, "order_placed"))}) orders,
        (select coalesce(sum(received_paise-refunded_paise),0) from collections_daily
          where ${and(branchCond(s, collectionsDaily.branchId), eq(collectionsDaily.day, today))})
          + coalesce((select sum(amount) from movements where sale),0) net,
        (select json_object_agg(h,amount) from hours) hourly`),
    db.select({ id: batches.id, n: sql<number>`(select count(*)::int from ${members(sql`${batches.id}`, sql`${today}::date`)} m
        join students st on st.id=m.student_id and st.branch_id=m.branch_id where st.active and st.deleted_at is null and st.branch_id=batches.branch_id)` })
      .from(batches).where(and(branchCond(s, batches.branchId), sql`exists (select from live_classes lc where lc.batch_id=${batches.id} and lc.ended_at is null)`)),
  ]);
  const [stats] = rowsOf<{ hourly: Record<string, number> | null; net: string; orders: number; admissions: number }>(totals);
  const hourly = Array.from({ length: 24 }, (_, hour) => stats.hourly?.[hour] ?? 0);
  const liveSeats = new Map(liveSizes.map(b => [b.id, b.n]));
  const linked = new Set(rooms.map(r => r.occurrenceId));
  const classes = [
    ...rooms.filter(r => !r.endedAt && (r.startedAt || todayIST(r.plannedAt) === today)).map(r => ({
      id: r.id, title: r.title, batch: r.batch, location: r.source === "board" ? "Whiteboard" : r.source === "youtube" ? "YouTube Live" : "Meeting",
      start: +(r.startedAt ?? r.plannedAt), duration: r.duration, running: !!r.startedAt, online: true,
      enrolled: liveSeats.get(r.batchId) ?? 0, present: visitors.filter(v => v.classId === r.id && v.student).map(v => v.name),
    })),
    ...schedule.filter(o => !linked.has(o.id) && +midnight + o.end * 60000 > +now).map(o => ({
      id: o.id, title: o.subject || o.batch, batch: o.subject ? o.batch : "", enrolled: o.markedSize, location: o.room || "At centre",
      start: +midnight + o.start * 60000, duration: o.end - o.start, running: +midnight + o.start * 60000 <= +now, online: false, present: o.present,
    })),
  ].sort((a, b) => a.start - b.start);
  const day = [
    ...schedule.filter(o => !linked.has(o.id)).map(o => ({ id: o.id, title: o.subject || o.batch, start: +midnight + o.start * 60000 })),
    ...rooms.filter(r => todayIST(r.startedAt ?? r.plannedAt) === today).map(r => ({ id: r.id, title: r.title, start: +(r.startedAt ?? r.plannedAt) })),
  ].sort((a, b) => a.start - b.start);
  return { now: +now, classes, day, hourly, net: Number(stats.net), admissions: stats.admissions, orders: stats.orders, viewers: visitors.filter(v => v.student).length, events };
}
