import { and, eq, inArray, sql } from "drizzle-orm";
import { setTimeout as sleep } from "node:timers/promises";
import type { DB } from "@/db";
import { liveClasses, livePresence } from "@/db/schema";
import type { Scope } from "./scope";
import { roomFor } from "./live-classes";
import { heartbeat, roomCommand, sync } from "./live-room";
import { bellFeed } from "./notifications";
import type { Command } from "@/lib/live";

// One small change detector per active room and warm process. Never cache a person's
// permissions, private signals or vote. All private responses still pass through roomFor.
type Watch = { viewers: Map<AbortSignal, string>; next: number; beat: number; read?: Promise<string>; snapshot?: { key: string; data: ReturnType<typeof sync> } };
export const holdMs = (random: number) => 116000 + random * 12000;
const pools = new WeakMap<DB, Map<string, Watch>>();

export async function beatViewers(db: DB, id: string, ids: string[]) {
  if (ids.length) await db.update(livePresence).set({
    elapsedMs: sql`elapsed_ms + case when seen_at > now() - interval '12 seconds'
      then greatest(0, floor(extract(epoch from (now()-seen_at))*1000)::int) else 0 end`,
    seenAt: sql`greatest(seen_at, now())`,
  }).where(and(eq(livePresence.classId, id), inArray(livePresence.userId, ids),
    sql`exists(select from live_classes where id=${id} and ended_at is null)`));
}

async function revision(db: DB, id: string, w: Watch) {
  const now = Date.now();
  if (w.read && now < w.next) return w.read;
  w.next = now + 3000;
  w.snapshot = undefined;
  w.read = (async () => {
    if (now >= w.beat && w.viewers.size) {
      w.beat = now + 5500;
      const ids = [...new Set([...w.viewers].filter(([signal]) => !signal.aborted).map(([, user]) => user))];
      // Update only connected viewers. A second tab cannot add the same seconds twice.
      await beatViewers(db, id, ids);
    }
    const [row] = await db.select({ value: sql<string>`concat_ws('/',poll_id,poll_closed,ended_at,
        (select concat_ws(':',max(id),count(*) filter(where answered)) from live_messages where class_id=${id}),
        (select concat_ws(':',count(*),sum(hashtext(user_id::text || muted::text || joined_meeting::text))) from live_presence
          where class_id=${id} and seen_at > now() - interval '12 seconds'))` })
      .from(liveClasses).where(eq(liveClasses.id, id));
    return row?.value ?? "gone";
  })();
  return w.read;
}

export async function studentUpdate(db: DB, s: Scope, id: string, cmd: Extract<Command, { type: "sync" }>, signal: AbortSignal) {
  const room = await roomFor(db, s, id);
  if (s.role !== "student" || room.source === "board" || !room.startedAt || room.endedAt)
    return roomCommand(db, s, id, cmd);
  let pool = pools.get(db);
  if (!pool) pools.set(db, pool = new Map());
  let watch = pool.get(id);
  if (!watch) pool.set(id, watch = { viewers: new Map(), next: 0, beat: 0 });
  watch.viewers.set(signal, s.userId);
  try {
    const until = Date.now() + holdMs(Math.random());
    let version = await revision(db, id, watch);
    for (let i = 0; i < 44 && cmd.version === version && Date.now() < until; i++) {
      await sleep(3000, undefined, { signal });
      version = await revision(db, id, watch);
    }
    if (version === cmd.version) {
      return { status: "live", updates: [], version, bell: await bellFeed(db, s.userId), changed: false };
    }
    // Spread the reads when a poll opens on hundreds of devices at once.
    if (cmd.version) await sleep(Math.random() * 1800, undefined, { signal });
    const current = cmd.version ? await roomFor(db, s, id) : room;
    if (current.source !== "youtube" || current.endedAt)
      return { ...await roomCommand(db, s, id, { ...cmd, heartbeat: true }), version };
    const me = await heartbeat(db, s, current);
    const key = [version, current.pollId, current.pollClosed].join(":");
    if (watch.snapshot?.key !== key)
      watch.snapshot = { key, data: sync(db, s, current, { ...cmd, heartbeat: true }, true) };
    const data = await watch.snapshot.data;
    const poll = data.poll && { ...data.poll, vote: me.voted === data.poll.id ? me.vote : null };
    // The last cursor field tracks active identities and moderation, even at equal headcounts.
    const sameRoster = cmd.version?.split("/").at(-1) === version.split("/").at(-1);
    return { ...data, people: sameRoster ? undefined : data.people, poll, version, changed: false };
  } finally {
    watch.viewers.delete(signal);
    if (!watch.viewers.size) {
      const done = watch;
      setTimeout(() => { if (!done.viewers.size && pool.get(id) === done) pool.delete(id); }, 3000).unref();
    }
  }
}
