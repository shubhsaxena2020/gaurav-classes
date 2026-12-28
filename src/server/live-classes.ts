import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { parseMeeting } from "@/lib/meeting";
import type { DB } from "@/db";
import { batches, chapters, liveClasses as rooms, livePresence as presence, students, timetableOccurrences as occurrences } from "@/db/schema";
import { members } from "./live-members";
import { audit } from "@/lib/audit";
import { inLiveWindow, nowMinIST } from "@/lib/dashboard-math";
import { AuthzError, UserError } from "@/lib/errors";
import { formatDate, parseIstLocal, todayIST } from "@/lib/money";
import { indiaTime } from "@/lib/live";
import { can } from "@/lib/permissions";
import { isUuid, workableBatch } from "./access";
import { saveSheet } from "./attendance";
import { addChapter, addItem, parseYoutubeId } from "./content";
import { emitLive, liveBatchIds } from "./live-events";
import { batchLabel, notifyClassChange } from "./notifications";
import { branchCond, type Scope } from "./scope";
import { placeBoardReview } from "./board-review";
import { discardBroadcast, prepareBroadcast } from "./live-youtube";
import { enqueue } from "./jobs";

export type Room = typeof rooms.$inferSelect;

export class RunningClass extends UserError {
  constructor(readonly roomId: string) { super("This class is already live. Open the running class to continue."); }
}

export async function savedMeetings(db: DB, s: Scope) {
  if (!can(s.role, "live.host")) return [];
  const ids = await liveBatchIds(db, s);
  if (!ids.length) return [];
  return db.select({ batchId: rooms.batchId, link: rooms.link, meetingId: rooms.meetingId, passcode: rooms.passcode })
    .from(rooms).where(and(inArray(rooms.batchId, ids), branchCond(s, rooms.branchId), eq(rooms.reusable, true)));
}

export async function listRooms(db: DB, s: Scope, onlyLive = false, all = false) {
  const ids = await liveBatchIds(db, s);
  if (!ids.length) return [];
  const query = db.select({ id: rooms.id, title: rooms.title, batch: batches.name, batchId: rooms.batchId, plannedAt: rooms.plannedAt,
    hostId: rooms.hostId, managed: rooms.managed,
    startedAt: rooms.startedAt, endedAt: rooms.endedAt, duration: rooms.duration, occurrenceId: rooms.occurrenceId, source: rooms.source,
    provider: sql<"zoom" | "meet" | null>`case when ${rooms.source}='meeting' then case when ${rooms.link}='' or lower(${rooms.link}) like 'https://meet.google.com/%' then 'meet' else 'zoom' end end` })
    .from(rooms).innerJoin(batches, eq(batches.id, rooms.batchId))
    .where(and(branchCond(s, rooms.branchId), inArray(rooms.batchId, ids),
      s.role === "student" ? sql`not exists (select from live_classes newer where newer.rehearsal_of = coalesce(${rooms.rehearsalOf}, ${rooms.id})
        and newer.created_at > ${rooms.createdAt})` : undefined,
      onlyLive ? and(isNotNull(rooms.startedAt), isNull(rooms.endedAt)) : undefined))
    .orderBy(sql`${rooms.endedAt} is null desc, ${rooms.startedAt} is not null desc, case when ${rooms.startedAt} is null then ${rooms.plannedAt} end asc`, desc(rooms.startedAt));
  return all ? query : query.limit(60);
}

export function roomAccess(s: Scope, id: string) {
  if (!isUuid(id) || !can(s.role, "live.join")) throw new AuthzError();
  const access = s.role === "student"
    ? sql`exists (select from students st join ${members(sql`${rooms.batchId}`, sql`${todayIST()}::date`)} m on m.student_id=st.id and m.branch_id=st.branch_id
        where st.user_id=${s.userId} and st.active and st.deleted_at is null and st.branch_id=${rooms.branchId})`
    : s.role === "teacher" ? sql`exists (select from batch_teachers bt where bt.teacher_id=${s.userId} and bt.batch_id=${rooms.batchId})` : undefined;
  return and(eq(rooms.id, id), branchCond(s, rooms.branchId), access,
    sql`exists (select from batches b where b.id=${rooms.batchId} and b.branch_id=${rooms.branchId} and b.deleted_at is null)`);
}

export async function roomFor(db: DB, s: Scope, id: string, lock = false) {
  const query = db.select().from(rooms).where(roomAccess(s, id));
  const [room] = await (lock ? query.for("update") : query);
  if (!room) throw new AuthzError();
  return room;
}

export function logRoom(db: DB, s: Scope, r: Room, action: string) {
  return audit(db, { userId: s.userId, userName: s.userName, branchId: r.branchId, action: "live." + action, entity: "live_class", entityId: r.id, details: { batchId: r.batchId } });
}

const createSchema = z.object({
  requestId: z.string().uuid().optional(),
  youtubeMode: z.enum(["create", "existing", "manual"]).default("manual"),
  unlist: z.string().optional(),
  batchId: z.string().uuid(), title: z.string().trim().min(2).max(100), source: z.enum(["board", "meeting", "youtube"]),
  provider: z.enum(["meet", "zoom"]).optional(), reuse: z.literal("yes").optional(),
  link: z.string().trim().max(12000).default(""), slot: z.string().uuid().or(z.literal("")).default(""), time: z.string().default(""),
});

export async function createRoom(db: DB, s: Scope, raw: unknown, origin = "", awaitingLink = false) {
  if (!can(s.role, "live.host")) throw new AuthzError();
  const parsed = createSchema.safeParse(raw);
  if (!parsed.success) throw new UserError("Choose a batch, source and title of 2 to 100 characters.");
  const { batchId, title, source, slot, time, link, requestId } = parsed.data;
  const batch = await workableBatch(db, s, batchId);
  if (!batch?.active) throw new AuthzError();
  const priorRoom = async () => {
    if (!requestId) return;
    const [existing] = await db.select({ id: rooms.id, link: rooms.link }).from(rooms)
      .where(and(eq(rooms.requestId, requestId), eq(rooms.hostId, s.userId), eq(rooms.batchId, batchId)));
    return existing;
  };
  const previous = await priorRoom();
  if (previous) return previous.id;
  const plannedAt = time ? parseIstLocal(time) : new Date();
  if (!plannedAt || (time && plannedAt.getTime() <= Date.now())) throw new UserError("Choose a future time in India, or leave it blank to go live now.");
  const video = source === "youtube" ? parseYoutubeId(link) : null;
  const managed = source === "youtube" && parsed.data.youtubeMode !== "manual";
  if (!awaitingLink && source === "youtube" && !video && parsed.data.youtubeMode !== "create") throw new UserError("Paste a YouTube Live URL or video ID.");
  const meeting = source === "meeting" ? parseMeeting(link, parsed.data.provider) : null;
  if (!awaitingLink && source === "meeting" && !meeting) throw new UserError("Paste a joining link or invitation for the selected Google Meet or Zoom meeting.");
  const slotDuration = async (conn: DB, lock: boolean) => {
    if (!slot) return 60;
    const query = conn.select().from(occurrences).where(and(eq(occurrences.id, slot), eq(occurrences.batchId, batchId),
      eq(occurrences.branchId, batch.branchId), eq(occurrences.date, todayIST())));
    const [o] = await (lock ? query.for("update") : query);
    if (!o || !["scheduled", "extra"].includes(o.status) || (time && (todayIST(plannedAt) !== o.date || nowMinIST(plannedAt) !== o.startMin))) throw new UserError("Choose an active class from today's timetable.");
    if (!time && !inLiveWindow(o)) throw new UserError("Start a live class from 30 minutes before it begins until it ends.");
    return o.endMin - o.startMin;
  };
  if (managed && slot) {
    await slotDuration(db, false);
    const [taken] = await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.occurrenceId, slot));
    if (taken) throw new UserError("This slot already has a room. Open it from Live classes.");
  }
  const creating = parsed.data.youtubeMode === "create";
  const broadcast = managed ? await prepareBroadcast(db, s.userId, title, plannedAt, creating ? null : video, parsed.data.unlist) : null;
  const insert = () => db.transaction(async rawTx => {
    const tx = rawTx as unknown as DB;
    if (managed && !(await workableBatch(tx, s, batchId))?.active) throw new AuthzError();
    const reusable = !!meeting && parsed.data.reuse === "yes";
    if (meeting) {
      await tx.select({ id: batches.id }).from(batches).where(eq(batches.id, batchId)).for("no key update");
      await tx.update(rooms).set({ reusable: false }).where(and(eq(rooms.batchId, batchId), eq(rooms.reusable, true),
        reusable ? undefined : eq(rooms.link, meeting.url)));
    }
    const duration = await slotDuration(tx, true);
    const [room] = await tx.insert(rooms).values({ batchId, branchId: batch.branchId, title, source, origin, requestId, managed, link: broadcast?.id ?? video ?? meeting?.url ?? "",
      meetingId: meeting?.meetingId, passcode: meeting?.passcode, reusable, hostId: s.userId, occurrenceId: slot || null, plannedAt, duration }).onConflictDoNothing().returning();
    if (!room) throw new UserError("This slot already has a room. Open it from Live classes.");
    await logRoom(tx, s, room, "create");
    if (broadcast && creating) await logRoom(tx, s, room, "youtube_created");
    if (managed) await enqueue(tx, { kind: "youtube", key: "youtube:" + room.id, payload: { id: room.id },
      runAfter: new Date(Math.max(Date.now(), +plannedAt - 30 * 60000)) });
    if (broadcast ? broadcast.live : !time && !awaitingLink) await startRoom(tx, s, room);
    else if (time || !awaitingLink) await classNotice(tx, s, room, "class_planned");
    return room.id;
  });
  try { return await insert(); }
  catch (error) {
    // A concurrent request may have won, or the commit succeeded but its response was lost.
    const winner = await priorRoom();
    if (broadcast && creating && winner?.link !== broadcast.id) await discardBroadcast(db, s.userId, broadcast.id);
    if (winner) return winner.id;
    throw error;
  }
}

export async function classNotice(tx: DB, s: Scope, room: Room, kind: "class_planned" | "class_started" | "class_cancelled" | "class_moved") {
  const when = kind === "class_started" ? new Date() : room.plannedAt;
  const batch = await batchLabel(tx, room.batchId);
  await notifyClassChange(tx, s, {
    kind, liveClassId: room.id, branchId: room.branchId, batchId: room.batchId, startsOn: todayIST(when),
    title: ({ class_started: "Live now", class_planned: "Scheduled", class_cancelled: "Cancelled", class_moved: "Time changed" })[kind] + " · " + room.title,
    body: batch + " · " + formatDate(todayIST(when)) + " · " + indiaTime(when) + " IST",
  }, []);
  if (kind === "class_started" || kind === "class_planned") await emitLive(tx, room.branchId, kind, room);
}

export async function startRoom(tx: DB, s: Scope, r: Room) {
  if (!can(s.role, "live.host")) throw new AuthzError();
  if (r.endedAt) throw new UserError("This class is closed.");
  if (r.source !== "board" && !r.link) throw new UserError("Add a joining link before starting this class.");
  if (r.startedAt) throw new UserError("This class has already started.");
  // This lock covers both immediate creation and starting an existing scheduled room.
  await tx.select({ id: batches.id }).from(batches).where(eq(batches.id, r.batchId)).for("no key update");
  const [running] = await tx.select({ id: rooms.id }).from(rooms).where(and(eq(rooms.batchId, r.batchId), isNotNull(rooms.startedAt), isNull(rooms.endedAt))).limit(1);
  if (running) throw new RunningClass(running.id);
  await tx.update(rooms).set({ startedAt: new Date(), hostId: s.userId }).where(eq(rooms.id, r.id));
  if (r.source === "board") await placeBoardReview(tx, s, r);
  await classNotice(tx, s, r, "class_started");
  await logRoom(tx, s, r, "start");
}

export async function publishRecording(tx: DB, s: Scope, r: Room, link: string) {
  if (r.recording) throw new UserError("A recording is already published.");
  const video = parseYoutubeId(link);
  if (!video && !/^https:\/\//i.test(link)) throw new UserError("Paste an HTTPS recording URL.");
  const [existing] = await tx.select().from(chapters).where(and(eq(chapters.batchId, r.batchId), eq(chapters.title, "Live recordings"), isNull(chapters.deletedAt)));
  const chapter = existing ?? await addChapter(tx, s, r.batchId, "Live recordings");
  const item = await addItem(tx, s, r.batchId, { title: r.title, type: video ? "video" : "link", chapterId: chapter.id, source: video ?? link, lang: "en", publish: "now", allowDownload: false });
  await audit(tx, { userId: s.userId, userName: s.userName, branchId: r.branchId, action: "live.recording_item",
    entity: "live_class", entityId: r.id, details: { itemId: item.id } });
  await tx.update(rooms).set({ recording: link }).where(eq(rooms.id, r.id));
}

export function attended(elapsedMs: number, durationMs: number) {
  return durationMs > 0 && elapsedMs >= durationMs / 2;
}

export async function rollCall(db: DB, s: Scope, room: Room) {
  if (!room.startedAt || !room.endedAt || !await workableBatch(db, s, room.batchId)) throw new AuthzError();
  const duration = room.endedAt.getTime() - room.startedAt.getTime();
  const rows = await db.select({ id: students.id, name: students.name, ms: presence.elapsedMs, joined: presence.joinedMeeting })
    .from(students)
    .leftJoin(presence, and(eq(presence.classId, room.id), eq(presence.userId, students.userId)))
    .where(and(eq(students.branchId, room.branchId), eq(students.active, true), isNull(students.deletedAt),
      sql`(${students.id}, ${students.branchId}) in ${members(sql`${room.batchId}::uuid`, sql`${todayIST(room.startedAt)}::date`)}`));
  return rows.map(p => ({ ...p, ms: p.ms ?? 0, present: room.source === "meeting" ? !!p.joined : attended(p.ms ?? 0, duration) }));
}

export async function confirmRoll(tx: DB, s: Scope, r: Room, present: string[]) {
  if (r.confirmedAt || !r.startedAt || !r.endedAt) throw new UserError("Only an ended, unconfirmed class can be marked.");
  const roster = await rollCall(tx, s, r);
  const date = todayIST(r.startedAt);
  let occurrenceId = r.occurrenceId;
  // A standalone session gets its own historical occurrence, never another class's sheet.
  if (!occurrenceId) {
    const startMin = nowMinIST(r.startedAt);
    const endMin = Math.min(1440, startMin + Math.max(1, Math.ceil((+r.endedAt - +r.startedAt) / 60000)));
    const [o] = await tx.insert(occurrences).values({ branchId: r.branchId, batchId: r.batchId, date, startMin, endMin,
      teacherId: s.role === "teacher" ? s.userId : null, status: "extra", source: "exception", subject: r.title.slice(0, 60) }).returning();
    occurrenceId = o.id;
  }
  const ids = new Set(present);
  await tx.update(rooms).set({ confirmedAt: new Date(), occurrenceId }).where(eq(rooms.id, r.id));
  await saveSheet(tx, s, r.batchId, date, { occurrenceId, createOnly: true, absentIds: roster.filter(p => !ids.has(p.id)).map(p => p.id), lateIds: [] });
}
