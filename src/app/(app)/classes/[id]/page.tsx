import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { AuthzError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { roomFor, rollCall } from "@/server/live-classes";
import { Classroom } from "@/components/live/classroom";
import { and, desc, eq, inArray } from "drizzle-orm";
import { auditLog, notificationEvents } from "@/db/schema";
import { stopWarning } from "@/server/live-room";
import { CopyMessage } from "@/components/live/copy-message";
import { LinkButton } from "@/components/ui";
import { waText } from "@/server/notifications";
import { liveWarning } from "@/server/live-schedule";
import { liveOrigin } from "@/server/live-origin";

export default async function RoomPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePath("/classes");
  const scope = scopeOf(user);
  const db = await getDb();
  const room = await roomFor(db, scope, (await params).id).catch(e => {
    if (e instanceof AuthzError) notFound();
    throw e;
  });
  const staff = can(user.role, "live.host");
  if (room.endedAt && !room.startedAt) return <h1 className="text-xl font-bold">This class was cancelled.</h1>;
  const issue = staff && room.managed && !room.endedAt && !room.startedAt ? await liveWarning(db, room.id, room.plannedAt) : null;
  const [failedStop] = staff && room.managed && room.endedAt ? await db.select({ id: auditLog.entityId }).from(auditLog)
    .where(and(eq(auditLog.entityId, room.id), eq(auditLog.action, "live.youtube_stop_failed"))).limit(1) : [];
  const roster = staff && room.endedAt && !room.confirmedAt ? await rollCall(db, scope, room) : [];
  const [notice] = staff && !room.endedAt ? await db.select().from(notificationEvents)
    .where(and(eq(notificationEvents.liveClassId, room.id), room.startedAt ? eq(notificationEvents.kind, "class_started") :
      inArray(notificationEvents.kind, ["class_moved", "class_planned"]))).orderBy(desc(notificationEvents.createdAt)).limit(1) : [];
  return <>
    {notice && <div className="mb-3 flex flex-wrap items-center gap-2">
      <LinkButton variant="secondary" size="sm" href={"/notifications/" + notice.id}>WhatsApp families</LinkButton>
      <CopyMessage text={waText({ ...notice, url: await liveOrigin() + "/classes/" + room.id })} />
    </div>}
    {issue && <p role="alert" className="mb-4 rounded-xl bg-warn-tint p-4 font-semibold text-warn">{issue}</p>}
    {failedStop && <p role="alert" className="mb-4 rounded-xl bg-warn-tint p-4 font-semibold text-warn">{stopWarning}</p>}
    <Classroom key={room.id + String(room.startedAt) + String(room.endedAt)} room={{ ...room, correctAnswer: null }} staff={staff}
      canEnd={staff && (!room.managed || user.role !== "teacher" || room.hostId === user.id)}
      roster={roster} userId={user.id} watermark={user.name + " · ••" + user.phone.slice(-4)} />
  </>;
}
