import { beforeAll, expect, it, vi } from "vitest";
import { clientId } from "@/lib/client-id";
import { eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { enrolments, liveWa, liveWaConsent, notificationEvents, students, users } from "@/db/schema";
import { AuthzError } from "@/lib/errors";
import { safePath } from "@/lib/same-origin";
import { todayIST } from "@/lib/money";
import { makeScope } from "@/server/scope";
import { createRoom, rollCall, roomFor, savedMeetings } from "@/server/live-classes";
import { editLiveRoom } from "@/server/live-changes";
import { joinMeeting, roomCommand } from "@/server/live-room";
import { listFamilies, listInbox, markWhatsappSent, recordLiveConsent } from "@/server/notifications";
import { queueWhatsapp } from "@/server/live-whatsapp";
import { saveSubscription, setPushTransport } from "@/server/push";
import { drain } from "@/server/jobs";

const teacher = makeScope({ id: ids.teacherMath, name: "Teacher", role: "teacher", branchIds: [ids.geeta] });
const student = makeScope({ id: ids.student, name: "Student", role: "student", branchIds: [ids.geeta] });
const input = { batchId: ids.batchGnMaths10, title: "Live maths", source: "youtube", link: "abcdefghijk", time: "2099-01-01T15:00" };
let db: DB;
beforeAll(async () => { db = await createTestDb("multi"); });

it("keeps only local sign-in return paths", () => {
  for (const path of ["//outside.test", "/\\outside.test", "/\t/outside.test", "https://outside.test"]) expect(safePath(path, "/home")).toBe("/home");
  expect(safePath("/classes/abc", "/home")).toBe("/classes/abc");
});

it("plans and starts once, includes late enrolments and respects the parent rule and push audience", async () => {
  for (const name of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"]) vi.stubEnv(name, "test");
  const sent: string[] = [];
  setPushTransport(async t => { sent.push(t.endpoint.split("/").pop()!); return { ok: true }; });
  try {
    for (const id of [ids.student, ids.student2, ids.parent]) await saveSubscription(db, id, {
      endpoint: "https://fcm.googleapis.com/fcm/send/" + id, keys: { p256dh: "a".repeat(32), auth: "b".repeat(32) },
    });
    await db.update(students).set({ active: false }).where(eq(students.id, ids.stuDiya));
    const plan = { ...input, requestId: clientId() };
    const id = await createRoom(db, teacher, plan);
    expect(await createRoom(db, teacher, plan)).toBe(id);
    const notices = async (user: string) => (await listInbox(db, user)).rows.filter(r => r.liveClassId === id).map(r => r.kind);
    expect(await notices(ids.student)).toEqual(["class_planned"]);
    expect(await notices(ids.student2)).toEqual([]);
    expect(await notices(ids.parent)).toEqual(["class_planned"]);
    const other = await createRoom(db, teacher, { ...input, batchId: ids.batchGnScience12 });
    await expect(roomFor(db, student, other)).rejects.toThrow(AuthzError);
    await db.insert(enrolments).values({ batchId: ids.batchGnScience12, studentId: ids.stuDemo, branchId: ids.geeta, joinedOn: todayIST() });
    expect((await roomFor(db, student, other)).id).toBe(other);
    await roomCommand(db, teacher, id, { type: "start" });
    await expect(roomCommand(db, teacher, id, { type: "start" })).rejects.toThrow(/already started/);
    expect(await notices(ids.student)).toEqual(["class_started", "class_planned"]);
    expect(await notices(ids.parent)).toEqual(["class_planned"]);
    await drain(db);
    await drain(db);
    expect(sent.sort()).toEqual([ids.student, ids.student, ids.parent].sort());
    await roomCommand(db, teacher, id, { type: "end", recording: "" });
    expect((await roomFor(db, student, id)).recording).toBe(input.link);
  } finally {
    setPushTransport();
    vi.unstubAllEnvs();
  }
});

it("prepares a manual link, queues only consenting phones, retries a rejection and never repeats an accepted send", async () => {
  const origin = "https://school.test";
  const id = await createRoom(db, teacher, input, origin);
  const [event] = await db.select().from(notificationEvents).where(eq(notificationEvents.liveClassId, id));
  const families = await listFamilies(db, teacher, event.id);
  const family = families.rows.find(f => f.studentId === ids.stuDemo)!;
  const message = new URL(family.link!).searchParams.get("text");
  expect(message).toContain(origin + "/classes/" + id);
  const moved = await listFamilies(db, teacher, event.id, { origin: "https://new.test" });
  expect(new URL(moved.rows.find(f => f.studentId === ids.stuDemo)!.link!).searchParams.get("text")).toContain("https://new.test/classes/" + id);
  expect(message).toContain("Class 10 Morning");
  expect(message).toContain("IST");
  expect(message).toContain(input.title);
  expect(message).not.toContain(input.link);
  await recordLiveConsent(db, teacher, event.id, family.studentId, family.phone, true);
  for (const name of ["WHATSAPP_TOKEN", "WHATSAPP_PHONE_ID", "WHATSAPP_TEMPLATE"]) vi.stubEnv(name, "local");
  const fake = vi.fn().mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "40" } }))
    .mockResolvedValueOnce(Response.json({ messages: [{ id: "fake-accepted" }] }));
  vi.stubGlobal("liveProviderFixture", fake);
  try {
    const next = await createRoom(db, teacher, input, origin);
    const [notice] = await db.select().from(notificationEvents).where(eq(notificationEvents.liveClassId, next));
    await queueWhatsapp(db, notice.id);
    expect(await db.select().from(liveWa)).toHaveLength(1);
    await expect(markWhatsappSent(db, teacher, notice.id, family.studentId)).rejects.toThrow(/queued/);
    await drain(db);
    expect((await db.select().from(liveWa))[0].status).toBe("retry");
    await drain(db, { now: new Date(Date.now() + 20000) });
    expect(fake).toHaveBeenCalledTimes(1);
    vi.stubEnv("LIVE_ORIGIN", "https://new.test");
    await queueWhatsapp(db, notice.id);
    await drain(db, { now: new Date(Date.now() + 60000) });
    expect(fake).toHaveBeenCalledTimes(2);
    const body = JSON.parse(fake.mock.calls[1][1].body);
    expect(body.to).toBe("91" + family.phone);
    expect(body.template.components[0].parameters[2].text).toBe("https://new.test/classes/" + next);
    expect((await listFamilies(db, teacher, notice.id, { show: "sent" })).rows[0].delivery).toBe("accepted");
    fake.mockImplementation(async () => Response.json({ messages: [{ id: "local" }] }));
    await editLiveRoom(db, teacher, next, { op: "move", at: new Date("2099-01-01T11:30:00Z") });
    await drain(db);
    expect(fake.mock.calls[2][1].body).toContain("Time changed");
    await editLiveRoom(db, teacher, next, { op: "cancel" });
    await drain(db);
    expect(fake.mock.calls[3][1].body).toContain("Cancelled");
    const withdrawn = await createRoom(db, teacher, input, origin);
    await recordLiveConsent(db, teacher, event.id, family.studentId, family.phone, false);
    await drain(db);
    expect(fake).toHaveBeenCalledTimes(4);
    const [skipped] = await db.select().from(notificationEvents).where(eq(notificationEvents.liveClassId, withdrawn));
    expect((await db.select().from(liveWa).where(eq(liveWa.eventId, skipped.id)))[0].status).toBe("skipped");
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it("reuses one Meet link for a batch and records the join only during class", async () => {
  const meeting = { ...input, source: "meeting", provider: "meet", link: "https://meet.google.com/abc-defg-hij", reuse: "yes" };
  const id = await createRoom(db, teacher, meeting);
  await expect(joinMeeting(db, student, id)).rejects.toThrow(/not live/);
  await roomCommand(db, teacher, id, { type: "start" });
  expect(await joinMeeting(db, student, id)).toBe(meeting.link);
  await roomCommand(db, teacher, id, { type: "end", recording: "" });
  await expect(joinMeeting(db, student, id)).rejects.toThrow(/not live/);
  const roster = await rollCall(db, teacher, await roomFor(db, teacher, id));
  expect(roster.filter(r => r.present).map(r => r.id)).toEqual([ids.stuDemo]);
  await createRoom(db, teacher, { ...meeting, link: "https://meet.google.com/xyz-defg-hij" });
  expect((await savedMeetings(db, teacher)).filter(m => m.batchId === input.batchId)).toMatchObject([{ link: "https://meet.google.com/xyz-defg-hij" }]);
});

it("delivers 200 consenting families in under a minute, five concurrent sends at most", async () => {
  const rows = Array.from({ length: 200 }, (_, i) => ({ id: clientId(), userId: clientId(),
    phone: String(8100000000 + i), name: "Test " + i, branchId: ids.geeta }));
  await db.insert(users).values(rows.map(r => ({ id: r.userId, name: r.name, phone: r.phone, role: "student" as const, passwordHash: "disabled" })));
  await db.insert(students).values(rows);
  await db.insert(enrolments).values(rows.map(r => ({ studentId: r.id, branchId: r.branchId, batchId: input.batchId, joinedOn: todayIST() })));
  await db.insert(liveWaConsent).values(rows.map(r => ({ studentId: r.id, phone: r.phone, recordedBy: teacher.userId })));
  let active = 0, peak = 0;
  const sent: string[] = [];
  for (const name of ["WHATSAPP_TOKEN", "WHATSAPP_PHONE_ID", "WHATSAPP_TEMPLATE"]) vi.stubEnv(name, "local");
  vi.stubGlobal("liveProviderFixture", async (_url: string, options: RequestInit) => {
    peak = Math.max(peak, ++active);
    sent.push(JSON.parse(String(options.body)).to);
    await new Promise(done => setTimeout(done, 100));
    active--;
    return Response.json({ messages: [{ id: "local" }] });
  });
  try {
    await createRoom(db, teacher, { ...input, time: "" }, "https://school.test");
    const start = Date.now();
    await drain(db, { budgetMs: 55000 });
    expect(sent).toHaveLength(200);
    expect(new Set(sent).size).toBe(200);
    expect(peak).toBe(5);
    expect(Date.now() - start).toBeLessThan(60000);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
}, 60000);
