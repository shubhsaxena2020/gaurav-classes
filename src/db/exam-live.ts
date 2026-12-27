import { and, eq, sql } from "drizzle-orm";
import { nowMinIST } from "@/lib/dashboard-math";
import { addDays, todayIST } from "@/lib/money";
import { audit } from "@/lib/audit";
import { ensureOccurrences } from "@/server/occurrences";
import type { DB } from "./index";
import { branchId, examId, groups, owner, paperId, pilotAccounts, teachers } from "./exam-config";
import { chapters, contentItems, liveClasses, liveEvents, liveMessages, tests } from "./schema";

const hostId = teachers[0].id;
const batchId = groups[0].id;
const roomId = examId(9000);
const minute = 60000;

export function sampleTimes(now: Date) {
  const today = todayIST(now);
  const midnight = Date.parse(today + "T00:00:00+05:30");
  const m = nowMinIST(now);
  const first = m < 300 ? 390 : m <= 1170 ? m + 65 : 1440 + 390;
  return [new Date(+now - 17 * minute), new Date(midnight + first * minute), new Date(midnight + (first + 90) * minute),
    new Date(midnight - 270 * minute), new Date(midnight - 1800 * minute)];
}

export async function seedExamLive(db: DB, now: Date) {
  const times = sampleTimes(now);
  const common = { branchId, hostId, batchId, source: "board" as const };
  const recordings = ["/sample-percent.mp4", "/sample-ratio.mp4"];
  const rows = await db.insert(liveClasses).values([
    { ...common, id: roomId, title: "Speed maths · Squares ending in 5", plannedAt: times[0], startedAt: times[0],
      question: "What is 65²?", pollOptions: ["4025", "4225", "4325", "4425"], correctAnswer: "B", pollId: crypto.randomUUID() },
    { ...common, id: examId(9001), title: "Bank PO · Reading a bar chart", batchId: groups[1].id, plannedAt: times[1] },
    { ...common, id: examId(9002), title: "SSC · Time and work", plannedAt: times[2] },
    ...recordings.map((recording, i) => ({ ...common, id: examId(9003 + i), title: ["Successive percentage changes", "Sharing in a ratio"][i],
      recording, plannedAt: times[3 + i], startedAt: times[3 + i], endedAt: new Date(+times[3 + i] + 60 * minute) })),
  ]).returning();
  const chapterId = examId(9010);
  await db.insert(chapters).values({ id: chapterId, batchId, branchId, title: "Live recordings", ord: 2 });
  await db.insert(contentItems).values(rows.filter(r => r.recording).map<typeof contentItems.$inferInsert>(r => ({
    branchId, batchId, chapterId, type: "link", status: "published", storageKind: "link", storageRef: r.recording,
    title: r.title + " · Sample board recording", createdBy: hostId, createdAt: r.endedAt!,
  })));
  const room = { branchId, classId: roomId, userId: hostId };
  const text = (x: number, y: number, label: string, ink = "#1a1a1d") =>
    ({ ...room, kind: "stroke", body: { tool: "text", page: 1, points: [x, y], text: label, ink } });
  await db.insert(liveMessages).values([
    text(65, 95, "Square a number ending in 5", "#c62828"),
    text(65, 205, "35²  =  (3 × 4) × 100 + 25"),
    text(165, 300, "=  1200 + 25"),
    text(165, 395, "=  1225", "#17693d"),
    { ...room, kind: "stroke", body: { tool: "rectangle", ink: "#17693d", page: 1, points: [145, 335, 380, 425] } },
    text(65, 550, "Your turn     65² = ?", "#19498e"),
    { ...room, kind: "chat", body: { text: "Multiply the leading number by its successor, then append 25." } },
    { ...room, userId: pilotAccounts[3].id, kind: "doubt", body: { text: "Does this work for 105 too?" } },
  ]);
  // Inside the initial empty-centre import only. Replay real records in time order
  // instead of presenting three months of trigger events as one minute of activity.
  // The attendance trigger normally waits until commit, after exceptions are saved.
  // Flush it before replacing the fixture's events or it buries the new timeline.
  await db.execute(sql`set constraints live_sheet immediate`);
  await db.delete(liveEvents).where(eq(liveEvents.branchId, branchId));
  await db.execute(sql`insert into live_events (branch_id, kind, created_at, audience, payload)
    select ${branchId}, kind, happened, audience, payload from (
      select 'order_placed' kind, created_at happened, 'admins' audience, '{}'::jsonb payload from store_orders where branch_id=${branchId}
      union all select 'bill_paid', created_at, 'admins', '{}' from store_bills where branch_id=${branchId} and paid=total
      union all select 'payment_recorded', p.created_at, 'admins', jsonb_build_object('name',s.name,'paise',p.amount_paise,'batch',b.name)
        from payments p join students s on s.id=p.student_id join enrolments e on e.id=p.enrolment_id join batches b on b.id=e.batch_id
        where p.branch_id=${branchId} and p.received_on=${todayIST(now)}
      union all select 'admission_requested', r.created_at, 'admins', jsonb_build_object('name',r.name,'batch',b.name)
        from registration_requests r join batches b on b.id=r.batch_id where r.branch_id=${branchId}
      union all select 'attendance_saved', a.updated_at, 'admins', jsonb_build_object('name',a.marked_by_name,'batch',b.name,
        'total',a.roster_size,'present',a.roster_size-(select count(*) from attendance_exceptions x where x.sheet_id=a.id and x.code<>'late'))
        from attendance_sheets a join batches b on b.id=a.batch_id where a.branch_id=${branchId} and a.sheet_date=${todayIST(now)}
      union all select 'class_started', started_at, 'batch', jsonb_build_object('classId',id,'batchId',batch_id,'title',title,'batch',${groups[0].name}::text)
        from live_classes where branch_id=${branchId} and started_at is not null
      union all select 'class_ended', ended_at, 'batch', jsonb_build_object('classId',id,'batchId',batch_id,'title',title,'batch',${groups[0].name}::text)
        from live_classes where branch_id=${branchId} and ended_at is not null
    ) activity order by happened`);
}

// Only the five fixed sample rooms move. Never alter an owner's own classes or financial history.
export async function shiftSampleDay(db: DB, now: Date) {
  const today = todayIST(now);
  const times = sampleTimes(now);
  await db.transaction(async raw => {
    const tx = raw as unknown as DB;
    await ensureOccurrences(tx, { from: today, to: addDays(today, 1), branchIds: [branchId] });
    for (const [i, plannedAt] of times.entries()) {
      const [room] = await tx.update(liveClasses).set({ plannedAt, startedAt: i === 1 || i === 2 ? null : plannedAt,
        endedAt: i < 3 ? null : new Date(+plannedAt + 60 * minute), confirmedAt: i < 3 ? null : undefined,
        cameraId: null, pollClosed: i === 0 ? false : undefined })
        .where(and(eq(liveClasses.branchId, branchId), eq(liveClasses.id, examId(9000 + i)))).returning();
      if (!room) throw new Error("Missing sample room");
      // Moving the clock is not another start. Keep the existing event in sync.
      if (!i) await tx.update(liveEvents).set({ createdAt: plannedAt }).where(and(
        eq(liveEvents.branchId, branchId), eq(liveEvents.kind, "class_started"),
        sql`${liveEvents.payload}->>'classId' = ${room.id}`));
    }
    await tx.update(tests).set({ endsAt: new Date(addDays(today, 7) + "T00:00:00+05:30") })
      .where(and(eq(tests.branchId, branchId), eq(tests.id, paperId(0, 2))));
    await audit(tx, { userId: owner.id, userName: owner.name, branchId, action: "demo.refresh", entity: "live_class", entityId: roomId });
  });
}
