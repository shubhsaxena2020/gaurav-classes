import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { jobs, liveClasses as rooms, notificationEvents as events, users } from "@/db/schema";
import { UserError } from "@/lib/errors";
import { indiaTime } from "@/lib/live";
import { todayIST } from "@/lib/money";
import { loadAuthedUser } from "./auth-core";
import { enqueue, registerJob } from "./jobs";
import { googleApi } from "./live-google";
import { roomCommand } from "./live-room";
import { notifyClassChange } from "./notifications";
import { makeScope } from "./scope";

const key = (id: string, at: Date, task: string) => ["live", id, +at, task].join(":");

// Pick up existing rooms too, including those saved before the scheduler was connected.
export async function scheduleLive(db: DB, now: Date) {
  const at = sql`${now.toISOString()}::timestamptz`;
  const due = await db.select({ id: rooms.id, planned: rooms.plannedAt, start: rooms.startedAt, managed: rooms.managed, duration: rooms.duration })
    .from(rooms).where(and(isNull(rooms.endedAt), sql`(
      (${rooms.startedAt} is null and ${rooms.plannedAt} > ${at} and ${rooms.plannedAt} <= ${at} + interval '30 minutes')
      or ${rooms.startedAt} + (${rooms.duration} + 30) * interval '1 minute' <= ${at})`));
  for (const r of due) {
    const minutes = (+r.planned - +now) / 60000;
    const tasks = r.start ? [+now >= +r.start + (r.duration + 240) * 60000 ? "close" : "overdue"] :
      [...(minutes <= 10 ? ["remind"] : []), ...(r.managed ? [minutes <= 5 ? "check5" : "check30"] : [])];
    for (const task of tasks) await enqueue(db, { kind: "live_schedule", key: key(r.id, r.planned, task),
      runAfter: now, payload: { id: r.id, planned: +r.planned, task } });
  }
}

export async function liveWarning(db: DB, id: string, at: Date) {
  const [last] = await db.select({ result: jobs.result }).from(jobs)
    .where(and(inArray(jobs.key, ["check30", "check5"].map(task => key(id, at, task))), eq(jobs.status, "done")))
    .orderBy(desc(jobs.finishedAt)).limit(1);
  return (last?.result as { warning?: string } | null)?.warning;
}

registerJob("live_schedule", async (db, job, { now }) => {
  const { id, planned, task } = job.payload;
  const where = and(eq(rooms.id, String(id)), isNull(rooms.endedAt), eq(rooms.plannedAt, new Date(Number(planned))));
  const [room] = await db.select().from(rooms).where(where);
  if (!room) return;
  const late = task === "overdue" || task === "close";
  if (late !== !!room.startedAt || (!late && room.plannedAt <= now)) return;
  if (task === "close") {
    let user = await loadAuthedUser(db, room.hostId);
    if (!user) {
      const [owner] = await db.select({ id: users.id }).from(users)
        .where(and(eq(users.role, "super_admin"), eq(users.active, true), isNull(users.deletedAt))).limit(1);
      user = owner && await loadAuthedUser(db, owner.id);
      if (!user) return { again: 900 };
    }
    // Never interrupt an occupied room or stop an external broadcast from a timer.
    const [idle] = await db.select({ id: rooms.id }).from(rooms).where(and(where,
      sql`not exists(select from live_presence where class_id=${room.id} and seen_at > ${now.toISOString()}::timestamptz - interval '15 minutes')`));
    if (!idle) return { again: 900 };
    await roomCommand(db, makeScope(user), room.id, { type: "end", recording: "" }, true);
    return;
  }
  let warning = "This class is still open. End it in Live classes when you finish, and stop any external broadcast.";
  if (task === "check30" || task === "check5") {
    if (!room.managed) return;
    try {
      const api = await googleApi(db, room.hostId, "youtube", true);
      const data = await api<{ items: { status: { privacyStatus: string; lifeCycleStatus: string }; contentDetails: { enableEmbed: boolean } }[] }>(
        "liveBroadcasts?part=status,contentDetails&id=" + encodeURIComponent(room.link));
      const b = data.items[0];
      if (!b || !b.contentDetails.enableEmbed || b.status.privacyStatus === "private" || ["complete","revoked"].includes(b.status.lifeCycleStatus))
        throw new UserError("Check the broadcast in YouTube Studio. Allow embedding and choose an upcoming unlisted stream.");
      return { result: { ready: true } };
    } catch (e) {
      warning = e instanceof UserError ? e.message : "Google did not respond. Check YouTube Studio or use a pasted link.";
    }
  }
  await db.transaction(async raw => {
    const tx = raw as unknown as DB;
    const [fresh] = await tx.select().from(rooms).where(where).for("update");
    if (!fresh || !!fresh.startedAt !== late || fresh.link !== room.link) return;
    if (task === "remind") {
      if (!fresh.link && fresh.source !== "board") return;
      const [prior] = await tx.select({ id: events.id }).from(events).where(eq(events.id, job.id));
      if (!prior) await notifyClassChange(tx, { userId: room.hostId, userName: "" }, {
        id: job.id, kind: "class_planned", branchId: room.branchId, batchId: room.batchId, startsOn: todayIST(room.plannedAt),
        title: "Starting soon · " + room.title, body: "Open Live classes at " + indiaTime(room.plannedAt) + " IST.",
      }, []);
      return;
    }
    const [event] = await tx.insert(events).values({ id: job.id, kind: "announcement", branchId: room.branchId,
      title: (late ? "Still open · " : "Check YouTube · ") + room.title, body: warning }).onConflictDoNothing().returning({ id: events.id });
    if (event) await tx.execute(sql`insert into notification_recipients(event_id,role,user_id,branch_id)
      select ${event.id}, (case when role='teacher' then 'teacher' else 'admin' end)::notification_role, id, ${room.branchId}
      from users where active and deleted_at is null and (role='super_admin' or id=${room.hostId})`);
  });
  return task === "remind" ? undefined : { result: { warning } };
});
