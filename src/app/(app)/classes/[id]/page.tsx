import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { AuthzError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { roomFor, rollCall } from "@/server/live-classes";
import { Classroom } from "@/components/live/classroom";

export default async function RoomPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePath("/classes");
  const scope = scopeOf(user);
  const db = await getDb();
  const room = await roomFor(db, scope, (await params).id).catch(e => {
    if (e instanceof AuthzError) notFound();
    throw e;
  });
  const staff = can(user.role, "live.host");
  const roster = staff && room.endedAt && !room.confirmedAt ? await rollCall(db, scope, room) : [];
  return <Classroom key={room.id + String(room.startedAt) + String(room.endedAt)} room={{ ...room, correctAnswer: null }} staff={staff} roster={roster} userId={user.id} watermark={user.name + " · ••" + user.phone.slice(-4)} />;
}
