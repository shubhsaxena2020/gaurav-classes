/**
 * Phase E: notification centre. One event per published change or announcement; exactly one recipient row per student, parent link and teacher;
 * inbox, unread counts, mark read, the WhatsApp "not yet informed" list with its double-send guard, and branch / family isolation.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { createStudent, enrolStudent } from "@/server/students";
import { createBatch } from "@/server/academic";
import { addSlot } from "@/server/timetable";
import { linkParent } from "@/server/parents";
import { issueStudentLogin } from "@/server/student-login";
import { addExtraClass, cancelOccurrence, changeRoom, ensureOccurrences, rescheduleOccurrence, revertException, substituteTeacher } from "@/server/occurrences";
import { createAnnouncement } from "@/server/announcements";
import { listEvents, listFamilies, listInbox, markRead, markWhatsappSent, unreadCount, unreadOccurrenceIds } from "@/server/notifications";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, todayIST } from "@/lib/money";
import { canAccessPath } from "@/lib/permissions";

let db: DB;
let owner: Scope;
let adminGeeta: Scope;
let adminKalyanpur: Scope;
const today = todayIST();
let seq = 0;

async function scopeFor(id: string) {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("user missing");
  return makeScope(u);
}

/** The n-th Sunday from at least a week away (the demo timetable has no Sunday classes). */
function sunday(n: number) {
  let d = addDays(today, 7);
  while ((new Date(`${d}T00:00:00Z`).getUTCDay() || 7) !== 7) d = addDays(d, 1);
  return addDays(d, 7 * n);
}

async function teacher(name: string, branches = [DEMO_IDS.geeta]) {
  seq++;
  const [u] = await db.insert(s.users).values({ role: "teacher", name, phone: `95${String(10000000 + seq)}`, passwordHash: "x" }).returning();
  await db.insert(s.userBranches).values(branches.map((branchId) => ({ userId: u.id, branchId })));
  return u.id;
}

type Fixture = Awaited<ReturnType<typeof classFixture>>;
/**
 * A Geeta batch with a Sunday class and four students:
 *   a: own login + two linked parents (p1, p2)   b: own login, no parent
 *   c, d: no login, same guardian phone, one shared parent (two children of one family)
 */
async function classFixture(opts: { sunday?: number; branchId?: string; sc?: Scope } = {}) {
  seq++;
  const sc = opts.sc ?? adminGeeta;
  const branchId = opts.branchId ?? DEMO_IDS.geeta;
  const t = await teacher(`PE Teacher ${seq}`, [branchId]);
  const batch = await createBatch(db, sc, { branchId, programmeId: DEMO_IDS.progJunior, name: `PE Batch ${seq}`, timing: "", startDate: null, endDate: null, capacity: 50, teacherIds: [t] });
  const mk = async (tag: string, guardianPhone: string) => {
    const st = await createStudent(db, sc, { branchId, name: `PE${seq} ${tag}`, phone: `9${String(500000000 + seq * 100 + tag.charCodeAt(0))}`, guardianName: "G", guardianPhone, className: "", school: "" });
    await enrolStudent(db, sc, { studentId: st.id, batchId: batch.id, joinedOn: addDays(today, -30) });
    return st.id;
  };
  const a = await mk("a", `9${String(600000000 + seq * 10 + 1)}`);
  const b = await mk("b", `9${String(600000000 + seq * 10 + 2)}`);
  const shared = `9${String(600000000 + seq * 10 + 3)}`;
  const c = await mk("c", shared);
  const d = await mk("d", shared);
  await issueStudentLogin(db, sc, a, "Secret@123");
  await issueStudentLogin(db, sc, b, "Secret@123");
  const parent = async (studentId: string, n: number) => {
    const phone = `94${String(10000000 + seq * 10 + n)}`;
    const r = await linkParent(db, sc, studentId, { name: `PE Parent ${seq}-${n}`, phone, password: "Secret@123" });
    return r.parentId;
  };
  const p1 = await parent(a, 1);
  const p2 = await parent(a, 2);
  const p3 = await parent(c, 3);
  await linkParent(db, sc, d, { name: "x", phone: `94${String(10000000 + seq * 10 + 3)}`, password: "Secret@123" }); // same parent (same number) for the sibling
  const userOf = async (studentId: string) => (await db.select({ u: s.students.userId }).from(s.students).where(eq(s.students.id, studentId)))[0].u!;
  const slot = await addSlot(db, sc, { batchId: batch.id, weekday: 7, start: "06:00", end: "07:00", room: `PE-${seq}`, teacherId: t, subject: "PE" });
  return { batchId: batch.id, branchId, teacher: t, slotId: slot.id, a, b, c, d, p1, p2, p3, userA: await userOf(a), userB: await userOf(b), seq };
}

const occurrenceOf = async (f: Fixture, date: string) => {
  await ensureOccurrences(db, { from: date, to: date });
  const [o] = await db.select().from(s.timetableOccurrences).where(and(eq(s.timetableOccurrences.batchId, f.batchId), eq(s.timetableOccurrences.date, date)));
  return o;
};

/** Events of one exception, oldest first (an undo adds a second event to the exception it undoes). */
const eventsFor = (exceptionId: string) => db.select().from(s.notificationEvents).where(eq(s.notificationEvents.exceptionId, exceptionId)).orderBy(s.notificationEvents.createdAt, s.notificationEvents.id);
/** Every family of an event, across pages. */
async function allFamilies(scope: Scope, eventId: string) {
  const out: string[] = [];
  let cursor: string | null = null;
  do {
    const p: Awaited<ReturnType<typeof listFamilies>> = await listFamilies(db, scope, eventId, { cursor, size: 50 });
    out.push(...p.rows.map((r) => r.studentId));
    cursor = p.next;
  } while (cursor);
  return out;
}
const recipients = (eventId: string) => db.select().from(s.notificationRecipients).where(eq(s.notificationRecipients.eventId, eventId));
const roleCount = (rows: { role: string }[], role: string) => rows.filter((r) => r.role === role).length;

beforeAll(async () => {
  db = await createTestDb(true);
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  adminKalyanpur = await scopeFor(DEMO_IDS.adminKalyanpur);
}, 120_000);

describe("publishing a change", () => {
  it("one event, and exactly one row per student, parent link and teacher", async () => {
    const f = await classFixture();
    const o = await occurrenceOf(f, sunday(0));
    const { exceptionId } = await cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "illness" });
    const events = await eventsFor(exceptionId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "class_cancelled", batchId: f.batchId, branchId: f.branchId, startsOn: sunday(0), occurrenceId: o.id, title: "Class cancelled" });
    const rows = await recipients(events[0].id);
    expect(roleCount(rows, "student")).toBe(4); // a, b, c, d (the family-level rows, with or without a login)
    expect(roleCount(rows, "parent")).toBe(4); // a:p1, a:p2, c:p3, d:p3 (one row per parent link)
    expect(roleCount(rows, "teacher")).toBe(1);
    expect(rows).toHaveLength(9);
    // No duplicate (role, user, student) combination.
    expect(new Set(rows.map((r) => `${r.role}:${r.userId}:${r.studentId}`)).size).toBe(rows.length);
    expect(rows.filter((r) => r.role === "parent").map((r) => `${r.userId}:${r.studentId}`).sort()).toEqual([`${f.p1}:${f.a}`, `${f.p2}:${f.a}`, `${f.p3}:${f.c}`, `${f.p3}:${f.d}`].sort());
    expect(rows.find((r) => r.role === "teacher")!.userId).toBe(f.teacher);
    expect(rows.filter((r) => r.role === "student" && r.userId === null)).toHaveLength(2); // c and d have no login but still have a family row
    expect(events[0].body).toContain("Reason: Illness");
  });

  it("each person sees it in their own inbox and nobody else's", async () => {
    const f = await classFixture();
    const o = await occurrenceOf(f, sunday(1));
    await cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "holiday" });
    for (const [u, n] of [[f.userA, 1], [f.userB, 1], [f.p1, 1], [f.p2, 1], [f.p3, 2], [f.teacher, 1]] as const) {
      const inbox = await listInbox(db, u);
      expect(inbox.rows, u).toHaveLength(n); // p3 has two children in the batch: one row per parent link
      expect(inbox.rows[0]).toMatchObject({ title: "Class cancelled", read: false, kind: "class_cancelled" });
      expect(await unreadCount(db, u)).toBe(n);
    }
    expect((await listInbox(db, f.p3)).rows[0].studentName).toMatch(/PE\d+ [cd]/);
    // The admin who did it, an unrelated student and parent have nothing about this batch.
    expect((await listInbox(db, DEMO_IDS.adminGeeta)).rows).toHaveLength(0);
    expect((await listInbox(db, DEMO_IDS.student)).rows.filter((r) => r.body.includes(`PE Batch ${f.seq}`))).toHaveLength(0);
    expect((await listInbox(db, DEMO_IDS.parent)).rows.filter((r) => r.body.includes(`PE Batch ${f.seq}`))).toHaveLength(0);
  });

  it("the person who made the change is not notified, even when they are the teacher", async () => {
    const f = await classFixture();
    const o = await occurrenceOf(f, sunday(2));
    const tScope = await scopeFor(f.teacher);
    const { exceptionId } = await cancelOccurrence(db, tScope, { occurrenceId: o.id, reasonCode: "illness" });
    const rows = await recipients((await eventsFor(exceptionId))[0].id);
    expect(roleCount(rows, "teacher")).toBe(0);
    expect(roleCount(rows, "student")).toBe(4);
  });

  it("covers move, extra, room change, substitute (both teachers) and undo", async () => {
    const f = await classFixture();
    const sub = await teacher(`PE Sub ${f.seq}`);
    const o = await occurrenceOf(f, sunday(3));
    const move = await rescheduleOccurrence(db, adminGeeta, { occurrenceId: o.id, date: sunday(4), start: "08:00", end: "09:00", reasonCode: "exam" });
    const mev = (await eventsFor(move.exceptionId))[0];
    expect(mev).toMatchObject({ kind: "class_moved", occurrenceId: o.id, resultOccurrenceId: move.newOccurrenceId });
    expect(mev.body).toContain("moved to");
    expect((await recipients(mev.id)).length).toBe(9);
    const undone = await revertException(db, adminGeeta, move.exceptionId);
    const uev = (await eventsFor(undone.exceptionId)).find((x) => x.kind === "class_restored")!;
    expect(uev.kind).toBe("class_restored");
    expect(uev.body).toContain("back as originally scheduled");

    const room = await changeRoom(db, adminGeeta, { occurrenceId: o.id, room: "Hall B", reasonCode: "" });
    const rev = (await eventsFor(room.exceptionId))[0];
    expect(rev.kind).toBe("class_room");
    expect(rev.body).toContain("Hall B");

    // The substitute and the teacher being replaced both get a row.
    await revertException(db, adminGeeta, room.exceptionId);
    const swap = await substituteTeacher(db, adminGeeta, { occurrenceId: o.id, teacherId: sub, reasonCode: "illness" });
    const [sev] = await eventsFor(swap.exceptionId);
    const srows = await recipients(sev.id);
    expect(srows.filter((r) => r.role === "teacher").map((r) => r.userId).sort()).toEqual([f.teacher, sub].sort());
    expect(sev.body).toContain("will take this class");

    const extra = await addExtraClass(db, adminGeeta, { batchId: f.batchId, date: sunday(5), start: "10:00", end: "11:00", room: "X", teacherId: f.teacher, reasonCode: "" });
    const [xev] = await eventsFor(extra.exceptionId);
    expect(xev.kind).toBe("class_extra");
    expect(xev.occurrenceId).toBe(extra.occurrenceId);
    expect(roleCount(await recipients(xev.id), "teacher")).toBe(1);
    const gone = await revertException(db, adminGeeta, extra.exceptionId);
    expect((await eventsFor(gone.exceptionId)).find((x) => x.kind === "class_restored")).toMatchObject({ title: "Extra class called off" });
  });

  it("a refused change leaves no event behind (same transaction)", async () => {
    const f = await classFixture();
    const o = await occurrenceOf(f, sunday(6));
    const before = (await db.select({ n: sql<number>`count(*)::int` }).from(s.notificationEvents))[0].n;
    await expect(changeRoom(db, adminGeeta, { occurrenceId: o.id, room: "", reasonCode: "" })).rejects.toThrow(UserError);
    await expect(rescheduleOccurrence(db, adminGeeta, { occurrenceId: o.id, date: sunday(6), start: "06:00", end: "07:00", reasonCode: "exam" })).rejects.toThrow();
    expect((await db.select({ n: sql<number>`count(*)::int` }).from(s.notificationEvents))[0].n).toBe(before);
  });

  it("students who joined after the class date, dropped students and inactive students are not told", async () => {
    const f = await classFixture();
    const late = await createStudent(db, adminGeeta, { branchId: f.branchId, name: `PE${f.seq} late`, phone: `9${String(570000000 + f.seq)}`, guardianName: "", guardianPhone: "", className: "", school: "" });
    await enrolStudent(db, adminGeeta, { studentId: late.id, batchId: f.batchId, joinedOn: addDays(sunday(7), 3) });
    await db.update(s.enrolments).set({ status: "dropped" }).where(and(eq(s.enrolments.studentId, f.b), eq(s.enrolments.batchId, f.batchId)));
    await db.update(s.students).set({ active: false }).where(eq(s.students.id, f.d));
    const o = await occurrenceOf(f, sunday(7));
    const { exceptionId } = await cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "holiday" });
    const rows = await recipients((await eventsFor(exceptionId))[0].id);
    expect(rows.filter((r) => r.role === "student").map((r) => r.studentId).sort()).toEqual([f.a, f.c].sort());
  });
});

describe("announcements", () => {
  it("a batch notice reaches that batch's students, parents and teachers only", async () => {
    const f = await classFixture();
    const other = await classFixture();
    const row = await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: "Test on Monday", body: "Chapters 1 to 3." });
    const [ev] = await db.select().from(s.notificationEvents).where(eq(s.notificationEvents.announcementId, row.id));
    expect(ev).toMatchObject({ kind: "announcement", batchId: f.batchId, branchId: f.branchId, title: "Test on Monday" });
    const rows = await recipients(ev.id);
    expect([roleCount(rows, "student"), roleCount(rows, "parent"), roleCount(rows, "teacher")]).toEqual([4, 4, 1]);
    expect((await listInbox(db, f.userA)).rows[0].title).toBe("Test on Monday");
    expect((await listInbox(db, other.userA)).rows.map((r) => r.title)).not.toContain("Test on Monday");
    expect((await listInbox(db, other.teacher)).rows).toHaveLength(0);
  });

  it("a branch notice stays inside the branch; an all-branches notice (owner only) reaches every branch", async () => {
    const g = await classFixture();
    const k = await classFixture({ branchId: DEMO_IDS.kalyanpur, sc: adminKalyanpur });
    const kEv = await createAnnouncement(db, adminKalyanpur, { target: "branch", branchId: DEMO_IDS.kalyanpur, title: "Kalyanpur holiday", body: "Closed Friday." });
    const [ev] = await db.select().from(s.notificationEvents).where(eq(s.notificationEvents.announcementId, kEv.id));
    const rows = await recipients(ev.id);
    expect(rows.every((r) => r.branchId === DEMO_IDS.kalyanpur)).toBe(true);
    expect((await listInbox(db, k.userA)).rows.map((r) => r.title)).toContain("Kalyanpur holiday");
    expect((await listInbox(db, g.userA)).rows.map((r) => r.title)).not.toContain("Kalyanpur holiday");
    await createAnnouncement(db, owner, { target: "all", title: "Diwali greetings", body: "Happy Diwali." });
    expect((await listInbox(db, g.userA)).rows.map((r) => r.title)).toContain("Diwali greetings");
    expect((await listInbox(db, k.userA)).rows.map((r) => r.title)).toContain("Diwali greetings");
    expect((await listInbox(db, g.teacher)).rows.map((r) => r.title)).toContain("Diwali greetings");
  });

  it("a failed announcement writes nothing", async () => {
    const before = (await db.select({ n: sql<number>`count(*)::int` }).from(s.notificationEvents))[0].n;
    await expect(createAnnouncement(db, adminGeeta, { target: "all", title: "No", body: "Not allowed for a branch admin." })).rejects.toThrow(AuthzError);
    expect((await db.select({ n: sql<number>`count(*)::int` }).from(s.notificationEvents))[0].n).toBe(before);
  });
});

describe("inbox, unread and mark read", () => {
  it("counts unread, marks one or all read, and ignores someone else's ids", async () => {
    const f = await classFixture();
    for (let i = 0; i < 3; i++) await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: `Note ${i}`, body: "Body." });
    expect(await unreadCount(db, f.userA)).toBe(3);
    const inbox = await listInbox(db, f.userA);
    expect(inbox.rows.map((r) => r.title)).toEqual(["Note 2", "Note 1", "Note 0"]); // newest first
    // Someone else's row id changes nothing.
    expect(await markRead(db, f.userB, [inbox.rows[0].id])).toBe(0);
    expect(await unreadCount(db, f.userA)).toBe(3);
    expect(await markRead(db, f.userA, [inbox.rows[0].id])).toBe(1);
    expect(await unreadCount(db, f.userA)).toBe(2);
    expect(await markRead(db, f.userA, [inbox.rows[0].id])).toBe(0); // already read
    expect(await markRead(db, f.userA, ["not-a-uuid"])).toBe(0);
    expect(await markRead(db, f.userA, "all")).toBe(2);
    expect(await unreadCount(db, f.userA)).toBe(0);
    expect(await unreadCount(db, f.userB)).toBe(3); // B's own rows are untouched
  });

  it("a parent's count can be narrowed to one child", async () => {
    const f = await classFixture();
    await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: "Both kids", body: "Details inside." });
    expect(await unreadCount(db, f.p3)).toBe(2); // c and d
    expect(await unreadCount(db, f.p3, f.c)).toBe(1);
    expect(await unreadCount(db, f.p3, f.a)).toBe(0); // not p3's child
  });

  it("keyset paging walks every row once, in a stable order, even when rows share a timestamp", async () => {
    const f = await classFixture();
    const o = await occurrenceOf(f, sunday(8));
    // 7 notices; the fan-out of each is one statement, so all rows of an event share created_at.
    for (let i = 0; i < 7; i++) await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: `P${i}`, body: "Details inside." });
    void o;
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const p: Awaited<ReturnType<typeof listInbox>> = await listInbox(db, f.userA, { cursor, size: 3 });
      seen.push(...p.rows.map((r) => r.title));
      cursor = p.next;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual(["P6", "P5", "P4", "P3", "P2", "P1", "P0"]);
    // A tampered cursor falls back to page 1 instead of failing.
    expect((await listInbox(db, f.userA, { cursor: "garbage", size: 3 })).rows.map((r) => r.title)).toEqual(["P6", "P5", "P4"]);
  });

  it("flags the changed classes a login has not opened yet", async () => {
    const f = await classFixture();
    const o = await occurrenceOf(f, sunday(9));
    const mv = await rescheduleOccurrence(db, adminGeeta, { occurrenceId: o.id, date: sunday(10), start: "09:00", end: "10:00", reasonCode: "exam" });
    const ids = [o.id, mv.newOccurrenceId];
    expect([...(await unreadOccurrenceIds(db, f.userA, f.a, ids))].sort()).toEqual([...ids].sort());
    expect((await unreadOccurrenceIds(db, f.p3, f.a, ids)).size).toBe(0); // not p3's child
    await markRead(db, f.userA, "all");
    expect((await unreadOccurrenceIds(db, f.userA, f.a, ids)).size).toBe(0);
    expect((await unreadOccurrenceIds(db, f.userB, f.b, ids)).size).toBe(2); // B has not opened it
  });
});

describe("staff: not yet informed + WhatsApp", () => {
  it("lists families, records the tap, and refuses a second send", async () => {
    const f = await classFixture();
    const o = await occurrenceOf(f, sunday(11));
    const { exceptionId } = await cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "holiday" });
    const [ev] = await eventsFor(exceptionId);
    const first = await listFamilies(db, adminGeeta, ev.id);
    expect(first.rows).toHaveLength(4);
    expect(first.rows[0].link).toMatch(/^https:\/\/wa\.me\/91\d{10}\?text=/);
    expect(decodeURIComponent(first.rows[0].link!)).toContain("Class cancelled");
    const [pendingBefore] = (await listEvents(db, adminGeeta)).rows.filter((r) => r.id === ev.id);
    expect(pendingBefore).toMatchObject({ families: 4, pending: 4, sent: 0 });

    const a = first.rows.find((r) => r.studentId === f.a)!;
    const r1 = await markWhatsappSent(db, adminGeeta, ev.id, f.a);
    expect(r1.link).toBe(a.link);
    expect(r1.marked).toBe(1);
    await expect(markWhatsappSent(db, adminGeeta, ev.id, f.a)).rejects.toThrow(/Already messaged by Demo Admin Geeta/);
    expect((await listFamilies(db, adminGeeta, ev.id)).rows.map((r) => r.studentId)).not.toContain(f.a);
    const sent = await listFamilies(db, adminGeeta, ev.id, { show: "sent" });
    expect(sent.rows.map((r) => r.studentId)).toEqual([f.a]);
    expect(sent.rows[0].sentByName).toBe("Demo Admin Geeta");

    // Brothers and sisters on one guardian number: one tap covers both.
    const r2 = await markWhatsappSent(db, adminGeeta, ev.id, f.c);
    expect(r2.marked).toBe(2);
    await expect(markWhatsappSent(db, adminGeeta, ev.id, f.d)).rejects.toThrow(/Already messaged/);
    const [after] = (await listEvents(db, adminGeeta)).rows.filter((r) => r.id === ev.id);
    expect(after).toMatchObject({ families: 4, pending: 1, sent: 3 });
    // The audit log records each tap (family counts, no phone numbers).
    const audits = await db.select().from(s.auditLog).where(and(eq(s.auditLog.entityId, ev.id), eq(s.auditLog.action, "notification.whatsapp")));
    expect(audits).toHaveLength(2);
    expect(JSON.stringify(audits.map((x) => x.details))).not.toMatch(/9\d{9}/);
  });

  it("concurrent taps on one family produce exactly one winner", async () => {
    const f = await classFixture();
    const o = await occurrenceOf(f, sunday(12));
    const { exceptionId } = await cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "holiday" });
    const [ev] = await eventsFor(exceptionId);
    const results = await Promise.allSettled([markWhatsappSent(db, adminGeeta, ev.id, f.b), markWhatsappSent(db, adminGeeta, ev.id, f.b)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("a family that opened it in the app moves from pending to seen", async () => {
    const f = await classFixture();
    const o = await occurrenceOf(f, sunday(13));
    const { exceptionId } = await cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "holiday" });
    const [ev] = await eventsFor(exceptionId);
    await markRead(db, f.p1, "all"); // a parent of student a opens it
    expect((await listFamilies(db, adminGeeta, ev.id)).rows.map((r) => r.studentId).sort()).toEqual([f.b, f.c, f.d].sort());
    const seen = await listFamilies(db, adminGeeta, ev.id, { show: "seen" });
    expect(seen.rows.map((r) => r.studentId)).toEqual([f.a]);
    expect(seen.rows[0].seen).toBe(true);
  });

  it("refuses a family with no valid number and never marks it", async () => {
    const f = await classFixture();
    await db.update(s.students).set({ guardianPhone: "", phone: "12" }).where(eq(s.students.id, f.b));
    const o = await occurrenceOf(f, sunday(14));
    const { exceptionId } = await cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "holiday" });
    const [ev] = await eventsFor(exceptionId);
    const row = (await listFamilies(db, adminGeeta, ev.id)).rows.find((r) => r.studentId === f.b)!;
    expect(row.link).toBeNull();
    await expect(markWhatsappSent(db, adminGeeta, ev.id, f.b)).rejects.toThrow(/no valid mobile number/);
    expect((await listFamilies(db, adminGeeta, ev.id)).rows.map((r) => r.studentId)).toContain(f.b);
  });

  it("keyset-pages the family list in name order", async () => {
    const f = await classFixture();
    const o = await occurrenceOf(f, sunday(15));
    const { exceptionId } = await cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "holiday" });
    const [ev] = await eventsFor(exceptionId);
    const names: string[] = [];
    let cursor: string | null = null;
    do {
      const p: Awaited<ReturnType<typeof listFamilies>> = await listFamilies(db, adminGeeta, ev.id, { cursor, size: 3 });
      names.push(...p.rows.map((r) => r.name));
      cursor = p.next;
    } while (cursor);
    expect(names).toEqual([...names].sort());
    expect(names).toHaveLength(4);
  });
});

describe("isolation", () => {
  it("another branch's admin cannot see, list or mark a Geeta event", async () => {
    const f = await classFixture();
    const o = await occurrenceOf(f, sunday(16));
    const { exceptionId } = await cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "holiday" });
    const [ev] = await eventsFor(exceptionId);
    expect((await listEvents(db, adminKalyanpur)).rows.map((r) => r.id)).not.toContain(ev.id);
    expect((await listEvents(db, adminGeeta)).rows.map((r) => r.id)).toContain(ev.id);
    await expect(listFamilies(db, adminKalyanpur, ev.id)).rejects.toThrow(UserError);
    await expect(markWhatsappSent(db, adminKalyanpur, ev.id, f.a)).rejects.toThrow(UserError);
    expect((await listFamilies(db, adminGeeta, ev.id)).rows.length).toBe(4);
  });

  it("a branch admin sees an all-branches notice, but only the families of their own branch", async () => {
    const g = await classFixture();
    const k = await classFixture({ branchId: DEMO_IDS.kalyanpur, sc: adminKalyanpur });
    const row = await createAnnouncement(db, owner, { target: "all", title: "Everyone", body: "Hello." });
    const [ev] = await db.select().from(s.notificationEvents).where(eq(s.notificationEvents.announcementId, row.id));
    const ids = await allFamilies(adminGeeta, ev.id);
    expect(ids).toContain(g.a);
    expect(ids).not.toContain(k.a);
    await expect(markWhatsappSent(db, adminGeeta, ev.id, k.a)).rejects.toThrow(UserError);
    expect(await allFamilies(owner, ev.id)).toEqual(expect.arrayContaining([g.a, k.a]));
  });

  it("a teacher sees only events of batches they teach", async () => {
    const f = await classFixture();
    const other = await classFixture();
    const row = await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: "Mine", body: "Details inside." });
    const [ev] = await db.select().from(s.notificationEvents).where(eq(s.notificationEvents.announcementId, row.id));
    const mine = await scopeFor(f.teacher);
    const theirs = await scopeFor(other.teacher);
    expect((await listEvents(db, mine)).rows.map((r) => r.id)).toContain(ev.id);
    expect((await listEvents(db, theirs)).rows.map((r) => r.id)).not.toContain(ev.id);
    await expect(listFamilies(db, theirs, ev.id)).rejects.toThrow(UserError);
    expect((await listFamilies(db, mine, ev.id)).rows.length).toBe(4);
  });

  it("students and parents have no staff access to events or the WhatsApp list", async () => {
    const f = await classFixture();
    const row = await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: "Private", body: "Details inside." });
    const [ev] = await db.select().from(s.notificationEvents).where(eq(s.notificationEvents.announcementId, row.id));
    const stu = await scopeFor(f.userA);
    const par = await scopeFor(f.p1);
    for (const sc of [stu, par]) {
      expect((await listEvents(db, sc)).rows).toHaveLength(0);
      await expect(listFamilies(db, sc, ev.id)).rejects.toThrow(UserError);
      await expect(markWhatsappSent(db, sc, ev.id, f.a)).rejects.toThrow(UserError);
    }
  });

  it("a parent of one family cannot read another family's rows by any call", async () => {
    const f = await classFixture();
    await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: "Fam", body: "Details inside." });
    const mine = await listInbox(db, f.p3);
    expect(mine.rows.every((r) => r.studentName.startsWith(`PE${f.seq} `) && /[cd]$/.test(r.studentName))).toBe(true);
    expect(await markRead(db, f.p3, (await listInbox(db, f.p1)).rows.map((r) => r.id))).toBe(0);
    expect(await unreadCount(db, f.p1)).toBe(1);
  });
});

describe("idempotence and storage", () => {
  it("running the same fan-out twice adds nothing", async () => {
    const f = await classFixture();
    const row = await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: "Twice", body: "Details inside." });
    const [ev] = await db.select().from(s.notificationEvents).where(eq(s.notificationEvents.announcementId, row.id));
    const before = (await recipients(ev.id)).length;
    const { notifyAnnouncement } = await import("@/server/notifications");
    // Re-running the audience inserts only against a new event, but the per-event constraint must hold for a direct repeat of the insert.
    await db.execute(sql`insert into notification_recipients (event_id, role, user_id, student_id, branch_id)
      select event_id, role, user_id, student_id, branch_id from notification_recipients where event_id = ${ev.id}::uuid on conflict do nothing`);
    expect((await recipients(ev.id)).length).toBe(before);
    void notifyAnnouncement;
  });

  it("the database refuses a duplicate row even when user or student is null", async () => {
    const f = await classFixture();
    const row = await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: "Dup", body: "Details inside." });
    const [ev] = await db.select().from(s.notificationEvents).where(eq(s.notificationEvents.announcementId, row.id));
    await expect(db.insert(s.notificationRecipients).values({ eventId: ev.id, role: "student", userId: null, studentId: f.c, branchId: f.branchId })).rejects.toThrow();
    await expect(db.insert(s.notificationRecipients).values({ eventId: ev.id, role: "teacher", userId: f.teacher, studentId: null, branchId: f.branchId })).rejects.toThrow();
  });

  it("deleting an event removes its rows (retention purge in phase F can delete whole events)", async () => {
    const f = await classFixture();
    const row = await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: "Purge", body: "Details inside." });
    const [ev] = await db.select().from(s.notificationEvents).where(eq(s.notificationEvents.announcementId, row.id));
    expect((await recipients(ev.id)).length).toBeGreaterThan(0);
    await db.delete(s.notificationEvents).where(eq(s.notificationEvents.id, ev.id));
    expect(await recipients(ev.id)).toHaveLength(0);
  });
});

describe("route access", () => {
  it("inbox is for teacher, student and parent; the sent-notices pages are for staff only", () => {
    for (const role of ["teacher", "student", "parent"] as const) expect(canAccessPath(role, "/inbox")).toBe(true);
    for (const role of ["super_admin", "branch_admin"] as const) expect(canAccessPath(role, "/inbox")).toBe(false);
    for (const role of ["super_admin", "branch_admin", "teacher"] as const) {
      expect(canAccessPath(role, "/notifications")).toBe(true);
      expect(canAccessPath(role, "/notifications/abc/open")).toBe(true);
    }
    for (const role of ["student", "parent"] as const) {
      expect(canAccessPath(role, "/notifications")).toBe(false);
      expect(canAccessPath(role, "/notifications/abc")).toBe(false);
    }
  });
});
