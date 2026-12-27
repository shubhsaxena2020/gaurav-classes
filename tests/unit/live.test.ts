import { beforeAll, describe, expect, it, vi } from "vitest";
import { clientId } from "@/lib/client-id";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { attendanceSheets, contentItems, liveEvents, liveMessages, livePresence, notificationRecipients } from "@/db/schema";
import { AuthzError } from "@/lib/errors";
import { boardPage, command, queueCommand, type BoardMark } from "@/lib/live";
import { activityText, recentEvents } from "@/components/live/activity";
import { makeScope } from "@/server/scope";
import { attended, createRoom, rollCall, roomFor, savedMeetings } from "@/server/live-classes";
import { centreNow } from "@/server/live-dashboard";
import { liveFeed, emitLive } from "@/server/live-events";
import { runRetention } from "@/server/retention";
import { exportBackup, restoreBackup } from "@/server/backup";
import { joinMeeting, roomCommand } from "@/server/live-room";

const admin = makeScope({ id: ids.adminGeeta, name: "Admin", role: "branch_admin", branchIds: [ids.geeta] });
const teacher = makeScope({ id: ids.teacherMath, name: "Teacher", role: "teacher", branchIds: [ids.geeta] });
const student = makeScope({ id: ids.student, name: "Student", role: "student", branchIds: [ids.geeta] });
const input = { batchId: ids.batchGnMaths10, title: "Live maths", source: "board" };
const sync = { type: "sync", after: 0, heartbeat: true } as const;

it("generates classroom command IDs on plain HTTP without randomUUID", () => {
  vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
  try {
    const id = clientId();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(clientId()).not.toBe(id);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("sorts by displayed time, deduplicates refreshes and redacts wall payments", () => {
  const fee = { id: 3, createdAt: new Date(1000), kind: "payment_recorded", payload: { name: "Diya Demo Verma", paise: 250000, batch: "Morning" } };
  const notice = { ...fee, id: 2, kind: "notice_posted", createdAt: new Date(5000) };
  expect(recentEvents([fee, notice], [fee]).map(e => e.id)).toEqual([2, 3]);
  expect(activityText(fee, true)).toEqual({ line: "Diya paid", detail: "Morning" });
  expect(activityText(fee, false).line).toBe("Diya Demo Verma paid ₹2,500");
});

it("undo affects only the author's marks and paper and clear apply to one page", () => {
  const a: BoardMark = { page: 1, ink: "#1a1a1d", author: "a", tool: "pen", points: [10, 15] };
  const b = { ...a, author: "b" };
  const marks: BoardMark[] = [a, b, { ...a, tool: "grid" }, { ...a, tool: "undo" }, { ...a, tool: "undo" }];
  expect(boardPage(marks)).toMatchObject({ grid: true, items: [b] });
  marks.push({ ...b, page: 2 }, { ...a, page: 2, tool: "clear" });
  expect(boardPage(marks)).toMatchObject({ grid: false, items: [] });
  expect(boardPage([...marks, { ...a, tool: "page" }]).items).toEqual([b]);
});

describe("live classroom", () => {
  let db: DB;
  let id: string;
  let isolated: DB;
  beforeAll(async () => {
    db = await createTestDb("multi");
    id = await createRoom(db, teacher, input);
    isolated = await createTestDb("multi");
  });
  it("enforces role, branch, teacher assignment and active enrolment", async () => {
    expect((await roomFor(db, student, id)).id).toBe(id);
    for (const s of [{ ...teacher, userId: ids.teacherEnglish }, { ...admin, branchIds: [ids.kalyanpur] },
      { ...student, role: "parent" as const }, { ...student, userId: ids.student2 }]) {
      await expect(roomCommand(db, s, id, sync)).rejects.toThrow(AuthzError);
    }
    await expect(createRoom(db, student, input)).rejects.toThrow(AuthzError);
    await expect(roomCommand(db, student, id, { type: "end", recording: "" })).rejects.toThrow(AuthzError);
    await expect(centreNow(db, teacher)).rejects.toThrow(AuthzError);
    const notices = await db.select().from(notificationRecipients).where(eq(notificationRecipients.userId, student.userId));
    expect(notices.length).toBeGreaterThan(0);
  });
  it("keeps administrative events and other batches out of student feeds, with transactional rollback", async () => {
    const after = (await liveFeed(db, admin))[0].id;
    await emitLive(db, ids.kalyanpur, "bill_paid");
    await emitLive(db, ids.geeta, "order_placed");
    await emitLive(db, ids.geeta, "class_planned", { batchId: ids.batchGnScience12, id });
    await emitLive(db, ids.geeta, "class_started", { batchId: ids.batchGnMaths10, id });
    expect((await liveFeed(db, admin, after)).map(e => e.kind)).toEqual(["order_placed", "class_planned", "class_started"]);
    expect((await liveFeed(db, student, after)).map(e => e.kind)).toEqual(["class_started"]);
    expect(await liveFeed(db, { ...student, role: "parent" }, after)).toEqual([]);
    expect((await liveFeed(db, teacher, after)).map(e => e.kind)).toEqual(["class_planned", "class_started"]);
    const n = (await db.select().from(liveEvents)).length;
    await expect(db.transaction(async tx => {
      await tx.execute(sql`insert into registration_requests (branch_id,name,phone) values (${ids.geeta},'Sample','9000000000')`);
      throw Error("rollback");
    })).rejects.toThrow("rollback");
    expect(await db.select().from(liveEvents)).toHaveLength(n);
    const dashboard = await centreNow(db, admin);
    expect(dashboard.orders).toBe(1);
    expect(dashboard.hourly.reduce((a, b) => a + b, 0)).toBe(dashboard.net);
    expect(dashboard.classes.find(c => c.id === id)?.enrolled).toBe(3);
    const fees = (await liveFeed(db, admin, 0)).filter(e => e.kind === "payment_recorded");
    expect(fees.some(e => e.payload.name === "Diya Demo Verma" && e.payload.paise === 900000 && e.payload.batch === "Class 10 Morning")).toBe(true);
    expect((await liveFeed(db, student, 0)).some(e => e.payload.paise || e.payload.name)).toBe(false);
  });
  it("keeps the answer secret until close and rejects missing options, early disclosure and late votes", async () => {
    const poll = { type: "poll", clientId: clientId(), previous: null, question: "What is 65²?", options: ["4025", "4225", "4325", "4425"], correct: "B" } as const;
    expect(command.safeParse({ ...poll, options: ["1", "2", "3", " "] }).success).toBe(false);
    await roomCommand(db, teacher, id, command.parse(poll));
    const open = await roomCommand(db, student, id, sync);
    if (!open || !("poll" in open) || !open.poll) throw Error("Missing poll");
    expect(open.poll).toMatchObject({ options: poll.options, correct: null });
    const pollId = open.poll.id;
    await expect(roomCommand(db, student, id, { type: "closePoll", pollId })).rejects.toThrow(AuthzError);
    await roomCommand(db, student, id, { type: "vote", pollId, vote: "B" });
    await roomCommand(db, teacher, id, { type: "closePoll", pollId });
    await roomCommand(db, teacher, id, command.parse(poll));
    await expect(roomCommand(db, teacher, id, command.parse({ ...poll, clientId: clientId() }))).rejects.toThrow(/newer poll/);
    expect(await roomCommand(db, student, id, sync)).toMatchObject({ poll: { correct: "B", closed: true, counts: [0, 1, 0, 0] } });
    await expect(roomCommand(db, student, id, { type: "vote", pollId, vote: "C" })).rejects.toThrow(AuthzError);
  });
  it("rejoins after 60 seconds before replaying work, deduplicates messages and keeps the last vote", async () => {
    const db = isolated;
    const room = await createRoom(db, teacher, input);
    await roomCommand(db, student, room, sync);
    const filter = and(eq(livePresence.classId, room), eq(livePresence.userId, student.userId));
    await db.update(livePresence).set({ seenAt: new Date(Date.now() - 60000) }).where(filter);
    const chat = { type: "chat", kind: "doubt", clientId: clientId(), text: "Could you repeat this?" } as const;
    await expect(roomCommand(db, student, room, chat)).rejects.toThrow(/Reconnect/);
    await roomCommand(db, student, room, sync);
    await roomCommand(db, student, room, chat);
    await roomCommand(db, student, room, chat);
    expect((await roomCommand(db, student, room, sync))?.messages).toHaveLength(1);
    const hand = { ...chat, kind: "hand", clientId: clientId() } as const;
    await roomCommand(db, student, room, hand);
    await roomCommand(db, student, room, hand);
    expect((await roomCommand(db, student, room, sync))?.messages?.filter(m => m.kind === "hand")).toHaveLength(1);
    const vote = { type: "vote", pollId: clientId(), vote: "A" } as const;
    const latest = { ...vote, vote: "B" } as const;
    expect(queueCommand([vote, chat], latest)).toEqual([chat, latest]);
    await expect(roomCommand(db, student, room, latest)).rejects.toThrow(AuthzError);
    await roomCommand(db, teacher, room, { type: "end", recording: "" });
    await expect(roomCommand(db, student, room, chat)).rejects.toThrow("not live");
  });
  it("counts half the elapsed class and ignores gaps in heartbeats", async () => {
    expect(attended(29999, 60000)).toBe(false);
    expect(attended(30000, 60000)).toBe(true);
    expect(attended(0, 0)).toBe(false);
    await roomCommand(db, student, id, sync);
    const where = and(eq(livePresence.classId, id), eq(livePresence.userId, student.userId));
    await db.update(livePresence).set({ elapsedMs: 0, seenAt: new Date(Date.now() - 90000) }).where(where);
    await roomCommand(db, student, id, sync);
    expect((await db.select().from(livePresence).where(where))[0].elapsedMs).toBe(0);
    await db.update(livePresence).set({ seenAt: new Date(Date.now() - 5000) }).where(where);
    await roomCommand(db, student, id, sync);
    expect((await db.select().from(livePresence).where(where))[0].elapsedMs).toBeGreaterThanOrEqual(4900);
  });
  it("enforces mute, camera signalling and moderation permissions", async () => {
    await roomCommand(db, teacher, id, { type: "mute", userId: student.userId, muted: true });
    await expect(roomCommand(db, student, id, { type: "chat", kind: "doubt", text: "Why?" })).rejects.toThrow(/muted/);
    await expect(roomCommand(db, student, id, { type: "camera", on: true })).rejects.toThrow(AuthzError);
    await expect(roomCommand(db, student, id, { type: "clear" })).rejects.toThrow(AuthzError);
    await roomCommand(db, teacher, id, { type: "camera", on: true });
    await roomCommand(db, student, id, { type: "watch", on: true });
    const camera = (await roomFor(db, teacher, id)).cameraId!;
    const [viewer] = await db.select().from(livePresence).where(eq(livePresence.classId, id));
    await roomCommand(db, teacher, id, { type: "signal", camera, to: student.userId, peer: viewer.peerId!, sdp: "offer" });
    expect((await roomCommand(db, student, id, sync))?.updates).toHaveLength(1);
    expect((await roomCommand(db, admin, id, sync))?.updates).toHaveLength(0);
    const answer = { type: "signal", camera, to: teacher.userId, peer: viewer.peerId!, sdp: "answer" } as const;
    await expect(roomCommand(db, student, id, { ...answer, to: admin.userId })).rejects.toThrow(AuthzError);
    await roomCommand(db, student, id, answer);
    expect((await roomCommand(db, teacher, id, sync))?.updates).toMatchObject([{ body: { sdp: "answer" } }]);
    await roomCommand(db, teacher, id, { type: "camera", on: false });
    await expect(roomCommand(db, student, id, answer)).rejects.toThrow(AuthzError);
    expect((await roomCommand(db, teacher, id, sync))?.updates).toHaveLength(0);
  });
  it("keeps unanswered doubts and hands visible to staff beyond 50 chats", async () => {
    const db = isolated;
    const classId = await createRoom(db, teacher, input);
    const from = { classId, branchId: ids.geeta, userId: student.userId };
    const [doubt, hand] = await db.insert(liveMessages).values(["doubt", "hand", ...Array(50).fill("chat")]
      .map(kind => ({ ...from, kind, body: { text: kind } }))).returning();
    const read = async (s = teacher) => (await roomCommand(db, s, classId, sync))?.messages?.map(m => m.id);
    expect(await read()).toEqual(expect.arrayContaining([doubt.id, hand.id]));
    expect(await read(student)).toHaveLength(50);
    await roomCommand(db, teacher, classId, { type: "answer", id: doubt.id });
    expect(await read()).not.toContain(doubt.id);
    expect(await read()).toContain(hand.id);
    await roomCommand(db, teacher, classId, { type: "end", recording: "" });
  });
  it("skips cleared strokes on replay but keeps other pages and squared paper", async () => {
    const db = isolated;
    const classId = await createRoom(db, teacher, input);
    const stroke = { tool: "pen", page: 1, points: [10, 10], ink: "#1a1a1d" } as const;
    const row = { classId, branchId: ids.geeta, userId: teacher.userId, kind: "stroke" };
    await db.insert(liveMessages).values([{ ...row, body: { ...stroke, page: 2 } },
      { ...row, body: { ...stroke, tool: "grid" } }, ...Array.from({ length: 160 }, () => ({ ...row, body: stroke }))]);
    const first = await roomCommand(db, student, classId, sync);
    expect(first?.updates).toHaveLength(150);
    await roomCommand(db, teacher, classId, { type: "stroke", stroke: { ...stroke, tool: "clear", points: [0, 0] } });
    const replay = await roomCommand(db, student, classId, sync);
    expect(replay?.updates.map(u => u.body)).toEqual([{ ...stroke, page: 2 }, { ...stroke, tool: "grid" }, { ...stroke, tool: "clear", points: [0, 0] }]);
    const next = await roomCommand(db, student, classId, { ...sync, after: first!.updates[149].id });
    expect(next?.updates.map(u => u.body)).toMatchObject([{ tool: "clear" }]);
    await roomCommand(db, teacher, classId, { type: "end", recording: "" });
  });
  it("restores unconfirmed attendance time without reconnecting viewers", async () => {
    const db = isolated;
    const classId = await createRoom(db, teacher, input);
    await db.insert(livePresence).values({ classId, branchId: ids.geeta, userId: student.userId, elapsedMs: 60000, peerId: clientId() });
    await roomCommand(db, teacher, classId, { type: "end", recording: "" });
    const room = await roomFor(db, teacher, classId);
    const before = await rollCall(db, teacher, room);
    expect(before).toContainEqual(expect.objectContaining({ id: ids.stuDemo, present: true }));
    const clean = await createTestDb(false);
    await restoreBackup(clean, (await exportBackup(db)).zip);
    expect(await rollCall(clean, teacher, await roomFor(clean, teacher, classId))).toEqual(before);
    const [viewer] = await clean.select().from(livePresence).where(eq(livePresence.classId, classId));
    expect(viewer).toMatchObject({ peerId: null, seenAt: new Date(0) });
    await runRetention(clean);
    expect(await rollCall(clean, teacher, await roomFor(clean, teacher, classId))).toEqual(before);
    await runRetention(clean, { now: new Date(Date.now() + 31 * 86400000) });
    expect(await clean.$count(livePresence, eq(livePresence.classId, classId))).toBe(0);
  });
  it("refuses a second start and marks only explicit meeting joins present", async () => {
    const db = isolated;
    const link = "https://us02web.zoom.us/j/83512345678?pwd=demo";
    const zoom = { ...input, source: "meeting", provider: "zoom", reuse: "yes", link: "Join Zoom Meeting\n" + link + "\nPasscode: 001122" };
    const starts = await Promise.allSettled([createRoom(db, teacher, zoom), createRoom(db, teacher, zoom)]);
    const [ok, failed] = starts.sort((a, b) => a.status.localeCompare(b.status));
    if (ok.status !== "fulfilled" || failed.status !== "rejected") throw Error("Expected exactly one live room.");
    expect(failed.reason.roomId).toBe(ok.value);
    const current = ok.value;
    expect(await savedMeetings(db, teacher)).toEqual([{ batchId: input.batchId, link, meetingId: "83512345678", passcode: "001122" }]);
    expect(await savedMeetings(db, student)).toEqual([]);
    const scheduled = await createRoom(db, teacher, { ...input, time: "2099-01-01T15:00" });
    await expect(roomCommand(db, teacher, scheduled, { type: "start" })).rejects.toMatchObject({ roomId: current });
    await expect(joinMeeting(db, { ...student, userId: ids.student2 }, current)).rejects.toThrow(AuthzError);
    await roomCommand(db, student, current, sync);
    expect((await roomCommand(db, teacher, current, sync))?.people?.find(p => p.student)?.joined).toBe(false);
    expect(await joinMeeting(db, student, current)).toBe(link);
    expect(await joinMeeting(db, student, current)).toBe(link);
    await roomCommand(db, teacher, current, { type: "stroke", stroke: { tool: "pen", page: 1, points: [1, 2], ink: "#1a1a1d" } });
    expect((await roomCommand(db, student, current, sync))?.updates).toHaveLength(1);
    await roomCommand(db, teacher, current, { type: "end", recording: "" });
    await expect(joinMeeting(db, student, current)).rejects.toThrow(/not live/);
    const roll = await rollCall(db, teacher, await roomFor(db, teacher, current));
    expect(roll.filter(p => p.present).map(p => p.id)).toEqual([ids.stuDemo]);
  });

  it("publishes a recording once and saves a separate attendance sheet after confirmation", async () => {
    await roomCommand(db, teacher, id, { type: "end", recording: "https://example.org/lesson" });
    const room = await roomFor(db, teacher, id);
    expect((await rollCall(db, teacher, room)).some(p => p.id === ids.stuDemo)).toBe(true);
    await roomCommand(db, teacher, id, { type: "confirm", present: [ids.stuDemo] });
    const finished = await roomFor(db, teacher, id);
    expect(finished.confirmedAt).toBeTruthy();
    expect((await liveFeed(db, admin)).find(e => e.kind === "attendance_saved")?.payload).toMatchObject({ present: 1, total: 3, name: teacher.userName });
    expect(await db.select().from(attendanceSheets).where(eq(attendanceSheets.occurrenceId, finished.occurrenceId!))).toHaveLength(1);
    expect(await db.select().from(contentItems).where(eq(contentItems.title, input.title))).toHaveLength(1);
    await expect(roomCommand(db, teacher, id, { type: "confirm", present: [] })).rejects.toThrow(/unconfirmed/);
  });
});
