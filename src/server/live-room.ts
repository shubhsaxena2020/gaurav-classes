import { clientId } from "@/lib/client-id";
import { and, desc, eq, gt, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { liveClasses as rooms, liveMessages as messages, livePresence as people, users } from "@/db/schema";
import { AuthzError, UserError } from "@/lib/errors";
import { parseMeeting } from "@/lib/meeting";
import { choices, replaySize, watchUntil, type Command, type Snapshot } from "@/lib/live";
import { can } from "@/lib/permissions";
import { confirmRoll, logRoom, publishRecording, roomAccess, roomFor, startRoom, type Room } from "./live-classes";
import { emitLive } from "./live-events";
import { branchCond, makeScope, type Scope } from "./scope";
import { loadAuthedUser } from "./auth-core";
import { broadcastState } from "./live-youtube";
import { registerJob } from "./jobs";

const chatKinds = ["chat", "hand", "doubt"];
const active = sql<boolean>`${people.seenAt} > now() - interval '12 seconds'`;
const member = (room: string, user: string) => and(eq(people.classId, room), eq(people.userId, user));

export async function heartbeat(tx: DB, s: Scope, room: Room) {
  const [row] = await tx.insert(people).values({ classId: room.id, branchId: room.branchId, userId: s.userId })
    .onConflictDoUpdate({ target: [people.classId, people.userId], set: {
      elapsedMs: sql`${people.elapsedMs} + case when ${active} then greatest(0, floor(extract(epoch from (now()-${people.seenAt}))*1000)::int) else 0 end`,
      seenAt: sql`greatest(${people.seenAt}, now())`, peerId: sql`case when ${active} then ${people.peerId} end`,
    } }).returning({ voted: people.pollId, vote: people.vote, muted: people.muted, arrived: sql<boolean>`not exists (select from live_presence old where old.class_id=${room.id} and old.user_id=${s.userId} and old.seen_at > now() - interval '12 seconds')` });
  if (s.role === "student" && row.arrived) await emitLive(tx, room.branchId, "viewer_joined", room, s.userName);
  return row;
}

export async function joinMeeting(db: DB, s: Scope, id: string) {
  if (s.role !== "student") throw new AuthzError();
  return db.transaction(async raw => {
    const tx = raw as unknown as DB;
    const r = await roomFor(tx, s, id, true);
    const meeting = r.source === "meeting" && parseMeeting(r.link);
    if (!meeting || !r.startedAt || r.endedAt) throw new UserError("This meeting is not live. Return to Live classes.");
    await heartbeat(tx, s, r);
    await tx.update(people).set({ joinedMeeting: true }).where(member(id, s.userId));
    return meeting.url;
  });
}

export async function sync(db: DB, s: Scope, r: Room, cmd: Extract<Command, { type: "sync" }>, shared = false) {
  const status = r.endedAt ? "ended" : r.startedAt ? "live" : "planned";
  if (status !== "live") return { status, updates: [] };
  if (cmd.heartbeat && !shared) await heartbeat(db, s, r);
  const updates = r.source !== "youtube" ? await db.select({ id: messages.id, kind: messages.kind, body: messages.body, userId: messages.userId })
    .from(messages).where(and(eq(messages.classId, r.id), gt(messages.id, cmd.after),
      or(eq(messages.kind, "stroke"), and(eq(messages.kind, "signal"), eq(messages.recipient, s.userId)),
        and(eq(messages.kind, "laser"), sql`${messages.createdAt} > now() - interval '2 seconds'`))))
    .orderBy(messages.id).limit(replaySize) : [];
  if (!cmd.heartbeat) return { status, updates };
  const visibleName = shared ? sql<string>`case when ${users.role}='student' then split_part(${users.name}, ' ', 1) else ${users.name} end` : s.role === "student"
    ? sql<string>`case when ${users.role}='student' and ${users.id}<>${s.userId} then split_part(${users.name}, ' ', 1) else ${users.name} end`
    : users.name;
  const participants = await db.select({ id: users.id, name: visibleName, student: sql<boolean>`${users.role}='student'`, muted: people.muted, peer: people.peerId,
    poll: people.pollId, vote: people.vote, here: active, joined: people.joinedMeeting })
    .from(people).innerJoin(users, eq(users.id, people.userId))
    .where(and(eq(people.classId, r.id), or(active, r.source === "meeting" ? eq(people.joinedMeeting, true) : undefined, r.pollId ? eq(people.pollId, r.pollId) : undefined))).orderBy(users.name);
  const chatRows = () => db.select({ id: messages.id, userId: messages.userId, name: visibleName, kind: messages.kind, text: sql<string>`${messages.body}->>'text'`, answered: messages.answered })
    .from(messages).innerJoin(users, eq(users.id, messages.userId));
  const chat = await chatRows().where(and(eq(messages.classId, r.id), inArray(messages.kind, chatKinds)))
    .orderBy(desc(messages.id)).limit(50);
  // Keep the oldest outstanding questions in reach even as recent chat scrolls past.
  const pending = chat.length === 50 && can(s.role, "live.host")
    ? await chatRows().where(and(eq(messages.classId, r.id), lt(messages.id, chat[49].id),
        eq(messages.answered, false), inArray(messages.kind, ["hand", "doubt"]))).orderBy(messages.id).limit(50)
    : [];
  const votes = participants.filter(p => p.poll === r.pollId);
  return {
    status, camera: r.cameraId, updates: updates as Snapshot["updates"], messages: chat.reverse().concat(pending),
    people: participants.filter(p => p.here || p.joined).map(({ id, name, student, muted, peer, joined, here }) => ({ id, name, joined, here,
      student, muted, peer: !shared && (s.userId === r.hostId || s.userId === id) ? peer : null })),
    poll: r.pollId ? { id: r.pollId, question: r.question, options: r.pollOptions, closed: r.pollClosed,
      correct: r.pollClosed ? r.correctAnswer : null, counts: !r.pollClosed && s.role === "student" ? [] : choices.map(c => votes.filter(v => v.vote === c).length),
      vote: shared ? null : votes.find(v => v.id === s.userId)?.vote ?? null } : null,
  } satisfies Snapshot;
}

async function endRoom(tx: DB, s: Scope, r: Room, recording: string, endedAt = new Date()) {
  const link = recording || (r.source === "youtube" ? r.link : "");
  if (link) await publishRecording(tx, s, r, link);
  await tx.update(rooms).set({ endedAt, cameraId: null }).where(eq(rooms.id, r.id));
  await tx.delete(messages).where(and(eq(messages.classId, r.id), eq(messages.kind, "signal")));
  await emitLive(tx, r.branchId, "class_ended", r);
  await logRoom(tx, s, r, "end");
}

// One poll per room across all viewers and cron workers. Never hold a room lock across a poll.
export async function watchBroadcast(db: DB, room: Room) {
  if (!room.managed || room.endedAt || Date.now() >= watchUntil(room) || (room.checkAfter && +room.checkAfter > Date.now())) return false;
  const delay = room.startedAt ? 30000 : +room.plannedAt - Date.now() > 1800000 ? 300000 : 12000;
  const [claimed] = await db.update(rooms).set({ checkAfter: new Date(Date.now() + delay) })
    .where(and(eq(rooms.id, room.id), sql`${rooms.endedAt} is null and (${rooms.checkAfter} is null or ${rooms.checkAfter} <= now())`))
    .returning({ id: rooms.id });
  if (!claimed) return false;
  const host = await loadAuthedUser(db, room.hostId);
  if (!host || !can(host.role, "live.host")) return false;
  const scope = makeScope(host);
  await roomFor(db, scope, room.id);
  const { state, start, end } = await broadcastState(db, host.id, room.link);
  if (state !== "live" && state !== "complete") return false;
  return db.transaction(async raw => {
    const tx = raw as unknown as DB;
    const r = await roomFor(tx, scope, room.id, true);
    if (r.endedAt || !r.managed || r.link !== room.link || +r.plannedAt !== +room.plannedAt) return false;
    if (state === "complete") {
      // A short broadcast can finish between checks. Publish its replay without a stale "Live now" alert.
      if (!r.startedAt) {
        if (!start) throw new UserError("Waiting for YouTube to report the actual start time.");
        await tx.update(rooms).set({ startedAt: new Date(start) }).where(eq(rooms.id, r.id));
      }
      await endRoom(tx, scope, r, "", end ? new Date(end) : undefined);
    } else if (!r.startedAt) await startRoom(tx, scope, r);
    else return false;
    return true;
  });
}

export async function checkBranchBroadcasts(db: DB, scope: Scope) {
  const due = await db.select().from(rooms).where(and(branchCond(scope, rooms.branchId), eq(rooms.managed, true),
    sql`${rooms.endedAt} is null and ${rooms.plannedAt} <= now() + interval '30 minutes'
      and ${rooms.plannedAt} + (${rooms.duration} + 240) * interval '1 minute' > now()
      and (${rooms.checkAfter} is null or ${rooms.checkAfter} <= now())`))
    .orderBy(sql`${rooms.checkAfter} nulls first`).limit(6);
  let changed = false;
  for (let i = 0; i < due.length; i += 2) {
    const updates = await Promise.all(due.slice(i, i + 2).map(room => watchBroadcast(db, room).catch(() => false)));
    if (updates.some(Boolean)) changed = true;
  }
  return changed;
}

const expired = "Automatic YouTube checks have stopped. Open or end this class here and check YouTube Studio.";
export const stopWarning = "Class ended here. Stop the stream in YouTube Studio too.";

registerJob("youtube", async (db, job, ctx) => {
  const [room] = await db.select().from(rooms).where(eq(rooms.id, String(job.payload.id)));
  if (!room || room.endedAt) return;
  if (+ctx.now >= watchUntil(room)) return { result: { note: expired } };
  try { await watchBroadcast(db, room); }
  catch (e) {
    if (!(e instanceof UserError || e instanceof AuthzError)) throw e;
    return { again: 120, result: { error: e.message } };
  }
  return { again: 30 };
});

export async function stopBroadcast(db: DB, s: Scope, room: Room) {
  try { await broadcastState(db, room.hostId, room.link, true); }
  catch {
    await logRoom(db, s, room, "youtube_stop_failed");
    return stopWarning;
  }
}

export async function roomCommand(db: DB, s: Scope, id: string, cmd: Command, deferStop = false) {
  if (cmd.type === "sync") {
    const room = await roomFor(db, s, id);
    let warning = room.managed && !room.endedAt && room.hostId === s.userId && Date.now() >= watchUntil(room) ? expired : "";
    const changed = await watchBroadcast(db, room).catch(e => {
      if (room.hostId === s.userId) warning = e instanceof UserError ? e.message : "Could not check YouTube. Retrying.";
      return false;
    });
    const data = await sync(db, s, changed ? await roomFor(db, s, id) : room, cmd);
    return { ...data, changed, warning };
  }
  if (cmd.type === "vote") {
    if (s.role !== "student") throw new AuthzError();
    const access = roomAccess(s, id);
    // Voters share the poll lock. Closing or replacing the poll requires an exclusive lock.
    const [saved] = await db.update(people).set({ pollId: cmd.pollId, vote: cmd.vote }).where(and(
      member(id, s.userId), sql`${people.seenAt} > now() - interval '45 seconds'`,
      sql`exists(select from live_classes where ${access} and poll_id=${cmd.pollId} and not poll_closed and started_at is not null and ended_at is null for share)`
    )).returning({ id: people.userId });
    if (!saved) {
      const r = await roomFor(db, s, id);
      if (cmd.pollId !== r.pollId || r.pollClosed || !r.startedAt || r.endedAt) throw new AuthzError();
      throw new UserError("Reconnect to the class first.");
    }
    return;
  }
  if (cmd.type === "end") {
    if (!can(s.role, "live.host")) throw new AuthzError();
    const room = await db.transaction(async raw => {
      const tx = raw as unknown as DB;
      const r = await roomFor(tx, s, id, true);
      if (r.managed && r.hostId !== s.userId && s.role === "teacher") throw new AuthzError();
      if (!r.startedAt || r.endedAt) throw new UserError("This class is not live.");
      await endRoom(tx, s, r, cmd.recording);
      return r;
    });
    const warning = room.managed && !deferStop && await stopBroadcast(db, s, room);
    if (warning) return { status: "ended", updates: [], people: undefined, messages: undefined, poll: undefined, camera: undefined, changed: true, warning };
    return;
  }
  return db.transaction(async raw => {
    const tx = raw as unknown as DB;
    const r = await roomFor(tx, s, id, true);
    const staff = can(s.role, "live.host");
    if (!staff && !["chat", "watch", "signal"].includes(cmd.type)) throw new AuthzError();
    if (cmd.type === "start") {
      if (r.managed) {
        if (r.hostId !== s.userId) throw new AuthzError();
        if (!cmd.confirmed) throw new UserError("Start streaming on YouTube. This room opens automatically, or confirm you are live.");
        if (r.startedAt && !r.endedAt) return;
      }
      return startRoom(tx, s, r);
    }
    if (cmd.type === "confirm") return confirmRoll(tx, s, r, cmd.present);
    if (cmd.type === "recording" && r.startedAt && r.endedAt) return publishRecording(tx, s, r, cmd.recording);
    if (!r.startedAt || r.endedAt) throw new UserError("This class is not live.");
    const where = eq(rooms.id, r.id);
    const from = { branchId: r.branchId, classId: id, userId: s.userId };
    const mine = member(id, s.userId);
    // A queued reply can wait behind the rest of the class after reconnect.
    // This grace affects submission only. It never credits time away from the room.
    const recent = cmd.type === "chat" ? sql`${people.seenAt} > now() - interval '45 seconds'` : active;
    const [me] = await tx.select().from(people).where(and(mine, recent));
    if (!staff && !me) throw new UserError("Reconnect to the class first.");
    if ((["camera", "watch", "signal"].includes(cmd.type) && r.source !== "board") || (cmd.type === "stroke" && r.source === "youtube")) throw new AuthzError();
    // A dropped response can cause a retry after the write committed. The room lock serialises this check.
    if ((cmd.type === "chat" || cmd.type === "stroke") && cmd.clientId) {
      const [seen] = await tx.select({ id: messages.id }).from(messages).where(and(eq(messages.classId, id),
        eq(messages.userId, s.userId), sql`${messages.body}->>'clientId' = ${cmd.clientId}`)).limit(1);
      if (seen) return;
    }
    switch (cmd.type) {
      case "chat":
        if (me?.muted) throw new UserError("Your teacher has muted you.");
        await tx.insert(messages).values({ ...from, kind: cmd.kind, body: { text: cmd.kind === "hand" ? "Raised a hand" : cmd.text, clientId: cmd.clientId } });
        return;
      case "answer":
        await tx.update(messages).set({ answered: true }).where(and(eq(messages.classId, id), eq(messages.id, cmd.id), inArray(messages.kind, ["doubt", "hand"])));
        break;
      case "mute":
        await tx.update(people).set({ muted: cmd.muted }).where(and(member(id, cmd.userId), sql`exists(select from users u where u.id=${people.userId} and u.role='student')`));
        break;
      case "clear":
        await tx.delete(messages).where(and(eq(messages.classId, id), inArray(messages.kind, chatKinds)));
        break;
      case "poll":
        if (cmd.clientId === r.pollId) return;
        if (cmd.previous !== undefined && cmd.previous !== r.pollId) throw new UserError("A newer poll is already in this class.");
        await tx.update(rooms).set({ question: cmd.question, pollOptions: cmd.options, correctAnswer: cmd.correct, pollClosed: false, pollId: cmd.clientId ?? clientId() }).where(where);
        break;
      case "closePoll":
        if (cmd.pollId !== r.pollId) throw new UserError("That poll has been replaced.");
        if (r.pollClosed) return;
        await tx.update(rooms).set({ pollClosed: true }).where(where);
        break;
      case "stroke":
        if (cmd.stroke.tool === "laser") {
          await tx.delete(messages).where(and(eq(messages.classId, id), eq(messages.userId, s.userId), eq(messages.kind, "laser")));
          await tx.insert(messages).values({ ...from, kind: "laser", body: { ...cmd.stroke, points: cmd.stroke.points.slice(-2) } });
          return;
        }
        if (cmd.stroke.tool === "clear") {
          // Retain the paper selection. The new clear still reaches existing cursors.
          const page = and(eq(messages.classId, id), eq(messages.kind, "stroke"), sql`${messages.body}->>'page' = ${String(cmd.stroke.page)}`);
          const paper = tx.select({ id: messages.id }).from(messages)
            .where(and(page, sql`${messages.body}->>'tool' in ('grid','plain')`)).orderBy(desc(messages.id)).limit(1);
          await tx.delete(messages).where(and(page, sql`${messages.id} not in ${paper}`));
        }
        await tx.insert(messages).values({ ...from, kind: "stroke", body: { ...cmd.stroke, clientId: cmd.clientId } });
        return;
      case "camera":
        if (s.userId !== r.hostId) throw new AuthzError();
        await tx.update(rooms).set({ cameraId: cmd.on ? clientId() : null }).where(where);
        await tx.update(people).set({ peerId: null }).where(eq(people.classId, id));
        await tx.delete(messages).where(and(eq(messages.classId, id), eq(messages.kind, "signal")));
        break;
      case "watch": {
        if (staff || !r.cameraId) throw new AuthzError();
        const watching = await tx.select({ id: people.userId }).from(people).where(and(eq(people.classId, id), active, isNotNull(people.peerId))).limit(8);
        if (cmd.on && !me.peerId && watching.length >= 8) throw new UserError("All 8 camera places are taken. Board, chat and polls still work.");
        await tx.update(people).set({ peerId: cmd.on ? clientId() : null }).where(mine);
        return;
      }
      case "signal": {
        if (r.cameraId !== cmd.camera || (staff ? s.userId !== r.hostId : cmd.to !== r.hostId)) throw new AuthzError();
        const [viewer] = await tx.select().from(people).where(and(member(id, staff ? cmd.to : s.userId), active, eq(people.peerId, cmd.peer)));
        if (!viewer) throw new AuthzError();
        await tx.insert(messages).values({ ...from, kind: "signal", recipient: cmd.to, body: { sdp: cmd.sdp, camera: cmd.camera, peer: cmd.peer } });
        return;
      }
      default: throw new UserError("That action is unavailable.");
    }
    await logRoom(tx, s, r, cmd.type);
  });
}
