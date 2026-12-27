"use server";

import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { requirePerm, scopeOf } from "@/lib/auth";
import { AuthzError, UserError } from "@/lib/errors";
import { roomFor } from "@/server/live-classes";
import { disconnectGoogle, makeMeet } from "@/server/live-google";
import { listBroadcasts, streamDetails } from "@/server/live-youtube";

async function googleAction<T>(run: (user: Awaited<ReturnType<typeof requirePerm>>) => Promise<T>) {
  try { return { value: await run(await requirePerm("live.host")) }; }
  catch (e) { return { error: e instanceof UserError || e instanceof AuthzError ? e.message : "Google is unavailable. Please try again." }; }
}

export async function disconnect() {
  const result = await googleAction(async user => disconnectGoogle(await getDb(), user.id));
  redirect(result.error ? "/classes?google=revoke-failed" : "/classes?google=disconnected");
}

export async function createMeetLink() {
  return googleAction(async user => makeMeet(await getDb(), user.id));
}

export async function loadBroadcasts() {
  return googleAction(async user => listBroadcasts(await getDb(), user.id));
}

export async function revealStream(id: string) {
  return googleAction(async user => {
    const db = await getDb();
    const room = await roomFor(db, scopeOf(user), id);
    if (!room.managed || room.hostId !== user.id || room.endedAt) throw new AuthzError();
    return streamDetails(db, user.id, room.link);
  });
}
