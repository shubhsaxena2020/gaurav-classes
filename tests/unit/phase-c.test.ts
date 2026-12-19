/**
 * Phase C: closures (holiday calendar) and bulk changes (shift, teacher swap) with dry run and a single undo.
 * The central claims: a closure cancels EXACTLY the in-scope classes (and the ones generated later), a preview lists every class and clash and writes
 * nothing, an undo restores everything or refuses cleanly, and the notice fan-out is one event per closure / per batch with one row per family.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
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
import { addExtraClass, cancelOccurrence, ensureOccurrences, listExceptions, listOccurrences, occurrencesForBatches, revertException } from "@/server/occurrences";
import { listInbox, unreadOccurrenceIds } from "@/server/notifications";
import { listClosures, previewClosure, publishClosure, revertClosure } from "@/server/closures";
import { applyBulk, listBulkChanges, previewBulk, revertBulk } from "@/server/bulk";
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

/** The n-th Sunday from at least a week away. */
function sunday(n: number) {
  let d = addDays(today, 7);
  while ((new Date(`${d}T00:00:00Z`).getUTCDay() || 7) !== 7) d = addDays(d, 1);
  return addDays(d, 7 * n);
}

async function teacher(name: string, branches = [DEMO_IDS.geeta]) {
  seq++;
  const [u] = await db.insert(s.users).values({ role: "teacher", name, phone: `96${String(10000000 + seq)}`, passwordHash: "x" }).returning();
  await db.insert(s.userBranches).values(branches.map((branchId) => ({ userId: u.id, branchId })));
  return u.id;
}

type Fx = Awaited<ReturnType<typeof batchFixture>>;
/**
 * A batch with weekly slots (default one Sunday slot at 05:00) and students: a (own login, two parents), b (login), c and d (no login, one shared parent).
 */
async function batchFixture(opts: { branchId?: string; sc?: Scope; weekdays?: number[]; start?: string; end?: string; teacherId?: string; students?: boolean } = {}) {
  seq++;
  const sc = opts.sc ?? adminGeeta;
  const branchId = opts.branchId ?? DEMO_IDS.geeta;
  const t = opts.teacherId ?? (await teacher(`PC Teacher ${seq}`, [branchId]));
  const batch = await createBatch(db, sc, { branchId, programmeId: DEMO_IDS.progJunior, name: `PC Batch ${seq}`, timing: "", startDate: null, endDate: null, capacity: 80, teacherIds: [t] });
  const slotIds: string[] = [];
  for (const wd of opts.weekdays ?? [7]) slotIds.push((await addSlot(db, sc, { batchId: batch.id, weekday: wd, start: opts.start ?? "05:00", end: opts.end ?? "06:00", room: `PC-${seq}-${wd}`, teacherId: t, subject: "PC" })).id);
  const out = { batchId: batch.id, branchId, teacher: t, slotIds, seq, a: "", b: "", c: "", d: "", userA: "", p1: "", p2: "", p3: "" };
  if (opts.students === false) return out;
  const mk = async (tag: string, guardianPhone: string) => {
    const st = await createStudent(db, sc, { branchId, name: `PC${seq} ${tag}`, phone: `9${String(400000000 + seq * 100 + tag.charCodeAt(0))}`, guardianName: "G", guardianPhone, className: "", school: "" });
    await enrolStudent(db, sc, { studentId: st.id, batchId: batch.id, joinedOn: addDays(today, -30) });
    return st.id;
  };
  const shared = `9${String(300000000 + seq * 10 + 3)}`;
  out.a = await mk("a", `9${String(300000000 + seq * 10 + 1)}`);
  out.b = await mk("b", `9${String(300000000 + seq * 10 + 2)}`);
  out.c = await mk("c", shared);
  out.d = await mk("d", shared);
  await issueStudentLogin(db, sc, out.a, "Secret@123");
  await issueStudentLogin(db, sc, out.b, "Secret@123");
  out.userA = (await db.select({ u: s.students.userId }).from(s.students).where(eq(s.students.id, out.a)))[0].u!;
  const parent = async (studentId: string, n: number) => (await linkParent(db, sc, studentId, { name: `PC Parent ${seq}-${n}`, phone: `93${String(10000000 + seq * 10 + n)}`, password: "Secret@123" })).parentId;
  out.p1 = await parent(out.a, 1);
  out.p2 = await parent(out.a, 2);
  out.p3 = await parent(out.c, 3);
  await linkParent(db, sc, out.d, { name: "x", phone: `93${String(10000000 + seq * 10 + 3)}`, password: "Secret@123" });
  return out;
}

const occ = async (batchId: string, date: string) => {
  await ensureOccurrences(db, { from: date, to: date });
  return db.select().from(s.timetableOccurrences).where(and(eq(s.timetableOccurrences.batchId, batchId), eq(s.timetableOccurrences.date, date))).orderBy(s.timetableOccurrences.startMin);
};
const occOne = async (batchId: string, date: string) => (await occ(batchId, date))[0];
const statusOf = async (id: string) => (await db.select().from(s.timetableOccurrences).where(eq(s.timetableOccurrences.id, id)))[0];
const events = (where: ReturnType<typeof eq>) => db.select().from(s.notificationEvents).where(where).orderBy(s.notificationEvents.createdAt, s.notificationEvents.id);
const recipients = (eventId: string) => db.select().from(s.notificationRecipients).where(eq(s.notificationRecipients.eventId, eventId));
const total = async (table: typeof s.timetableExceptions | typeof s.notificationEvents | typeof s.closures | typeof s.bulkChanges | typeof s.timetableOccurrences) => (await db.select({ n: sql<number>`count(*)::int` }).from(table))[0].n;

/** Every occurrence in a window as id -> "status|version", across all branches. */
async function world(from: string, to: string) {
  await ensureOccurrences(db, { from, to });
  const rows = await db.select().from(s.timetableOccurrences).where(sql`${s.timetableOccurrences.date} between ${from}::date and ${to}::date`);
  return new Map(rows.map((r) => [r.id, r]));
}

/** Closures and bulk changes are global and long-lived, so each group of tests runs on its own database (and its own dates) and cannot see the others. */
const freshDb = async () => {
  db = await createTestDb("multi");
};
/** A Sunday nobody else in this group has used. */
let cursor = 0;
const fresh = () => sunday(cursor++);

beforeAll(async () => {
  await freshDb();
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  adminKalyanpur = await scopeFor(DEMO_IDS.adminKalyanpur);
}, 120_000);

const closureIn = (o: Partial<Parameters<typeof publishClosure>[2]> & { dateFrom: string; dateTo: string }) => ({ branchId: DEMO_IDS.geeta as string | null, title: "Diwali", kind: "holiday" as const, ...o });

describe("closures: exactly the in-scope classes", () => {
  beforeAll(freshDb, 120_000);
  it("a branch closure cancels every live class of that branch in range and nothing else", async () => {
    const g = await batchFixture();
    const k = await batchFixture({ branchId: DEMO_IDS.kalyanpur, sc: adminKalyanpur });
    const from = today;
    const to = addDays(sunday(1), 3);
    const before = await world(addDays(today, -2), addDays(to, 5));
    // Attendance already taken on one Geeta class in range (a sheet attached to it): that class must stay.
    const keep = [...before.values()].find((o) => o.branchId === DEMO_IDS.geeta && o.date > from && o.date <= to && o.batchId !== g.batchId && o.status === "scheduled")!;
    await db.insert(s.attendanceSheets).values({ occurrenceId: keep.id, branchId: keep.branchId, batchId: keep.batchId, sheetDate: keep.date });
    await db.update(s.timetableOccurrences).set({ status: "completed" }).where(eq(s.timetableOccurrences.id, keep.id));
    const gOcc = await occOne(g.batchId, sunday(1));
    await cancelOccurrence(db, adminGeeta, { occurrenceId: gOcc.id, reasonCode: "illness" }); // already cancelled before the closure
    const extra = await addExtraClass(db, adminGeeta, { batchId: g.batchId, date: sunday(1), start: "10:00", end: "11:00", room: "PCX", teacherId: g.teacher, reasonCode: "" });
    const mid = await world(addDays(today, -2), addDays(to, 5));

    const r = await publishClosure(db, adminGeeta, closureIn({ dateFrom: from, dateTo: to }));
    const after = await world(addDays(today, -2), addDays(to, 5));
    let cancelledNow = 0;
    for (const [id, o] of mid) {
      const a = after.get(id)!;
      const inScope = o.branchId === DEMO_IDS.geeta && o.date >= from && o.date <= to && (o.status === "scheduled" || o.status === "extra") && id !== keep.id;
      if (inScope) {
        expect(a.status, `${o.date} ${o.batchId}`).toBe("cancelled");
        expect(a.version).toBe(o.version + 1);
        cancelledNow++;
      } else {
        expect({ status: a.status, version: a.version, room: a.room, teacher: a.teacherId, exc: a.exceptionId }).toEqual({ status: o.status, version: o.version, room: o.room, teacher: o.teacherId, exc: o.exceptionId });
      }
    }
    expect(cancelledNow).toBeGreaterThan(5);
    expect(r.cancelled).toBe(cancelledNow);
    expect((await statusOf(keep.id)).status).toBe("completed");
    expect(r.kept).toBeGreaterThanOrEqual(1);
    // The extra class inside the range was cancelled; Kalyanpur's class on the same Sunday was not.
    expect((await statusOf(extra.occurrenceId)).status).toBe("cancelled");
    expect((await occOne(k.batchId, sunday(0))).status).toBe("scheduled");
    expect((await occOne(g.batchId, sunday(0))).status).toBe("cancelled");
    // One cancel exception per cancelled class, under the closure id, reason from the closure kind.
    const exc = await db.select().from(s.timetableExceptions).where(eq(s.timetableExceptions.closureId, r.closureId));
    expect(exc).toHaveLength(cancelledNow);
    expect(exc.every((e) => e.kind === "cancel" && e.reasonCode === "holiday" && e.status === "published")).toBe(true);
    // The first closure left the pre-cancelled class alone (its own exception stays the live one).
    expect(exc.some((e) => e.occurrenceId === gOcc.id)).toBe(false);
    // Closures are not in the one-off "Recent changes" list (they have their own screen); audit row written.
    expect((await listExceptions(db, adminGeeta, { limit: 100 })).some((e) => exc.some((x) => x.id === e.id))).toBe(false);
    const aud = await db.select().from(s.auditLog).where(and(eq(s.auditLog.action, "closure.create"), eq(s.auditLog.entityId, r.closureId)));
    expect(aud).toHaveLength(1);
    expect(JSON.stringify(aud[0].details)).not.toMatch(/PC\d/);
  });

});

describe("closures: scope and permissions", () => {
  beforeAll(async () => {
    await freshDb();
    cursor = 0;
  }, 120_000);

  it("a single-day, single-class closure cancels that day only", async () => {
    const g = await batchFixture();
    const d = fresh();
    const r = await publishClosure(db, adminGeeta, closureIn({ dateFrom: d, dateTo: d, title: "Local holiday" }));
    expect((await occOne(g.batchId, d)).status).toBe("cancelled");
    expect((await occOne(g.batchId, sunday(4))).status).toBe("scheduled");
    expect(r.cancelled).toBeGreaterThanOrEqual(1);
  });

  it("an all-branches closure needs the owner and reaches every branch", async () => {
    const g = await batchFixture();
    const k = await batchFixture({ branchId: DEMO_IDS.kalyanpur, sc: adminKalyanpur });
    const d = fresh();
    await expect(publishClosure(db, adminGeeta, closureIn({ branchId: null, dateFrom: d, dateTo: d }))).rejects.toThrow(AuthzError);
    await publishClosure(db, owner, closureIn({ branchId: null, dateFrom: d, dateTo: d, title: "Republic Day" }));
    expect((await occOne(g.batchId, d)).status).toBe("cancelled");
    expect((await occOne(k.batchId, d)).status).toBe("cancelled");
  });

  it("branch admins cannot touch another branch; teachers and students cannot manage closures at all", async () => {
    const g = await batchFixture();
    const d = fresh();
    await expect(publishClosure(db, adminKalyanpur, closureIn({ dateFrom: d, dateTo: d }))).rejects.toThrow(AuthzError);
    await expect(previewClosure(db, adminKalyanpur, closureIn({ dateFrom: d, dateTo: d }))).rejects.toThrow(AuthzError);
    expect((await occOne(g.batchId, d)).status).toBe("scheduled");
    const t = await scopeFor(g.teacher);
    await expect(publishClosure(db, t, closureIn({ dateFrom: d, dateTo: d }))).rejects.toThrow(AuthzError);
    const r = await publishClosure(db, adminGeeta, closureIn({ dateFrom: d, dateTo: d }));
    await expect(revertClosure(db, adminKalyanpur, r.closureId)).rejects.toThrow(UserError); // another branch's closure is invisible
    await expect(revertClosure(db, t, r.closureId)).rejects.toThrow(AuthzError);
    expect(canAccessPath("teacher", "/timetable/closures")).toBe(false);
    expect(canAccessPath("student", "/timetable/bulk")).toBe(false);
    expect(canAccessPath("branch_admin", "/timetable/closures")).toBe(true);
    expect(canAccessPath("teacher", "/timetable")).toBe(true);
  });

  it("refuses bad input: past dates, reversed range, too long, no title", async () => {
    const d = sunday(0);
    await expect(publishClosure(db, adminGeeta, closureIn({ dateFrom: addDays(today, -1), dateTo: d }))).rejects.toThrow(/start today or later/);
    await expect(publishClosure(db, adminGeeta, closureIn({ dateFrom: addDays(d, 2), dateTo: d }))).rejects.toThrow(/not be before/);
    await expect(publishClosure(db, adminGeeta, closureIn({ dateFrom: d, dateTo: addDays(d, 70) }))).rejects.toThrow(/at most 62 days/);
    await expect(publishClosure(db, adminGeeta, closureIn({ dateFrom: d, dateTo: d, title: "  " }))).rejects.toThrow(/name for the closure/);
  });
});

describe("closures: preview and future classes", () => {
  it("preview lists the classes, kept classes and families, and writes nothing", async () => {
    const g = await batchFixture();
    const d = fresh();
    const occBefore = await world(addDays(d, -1), addDays(d, 1));
    const counts = [await total(s.timetableExceptions), await total(s.notificationEvents), await total(s.closures)];
    const p = await previewClosure(db, adminGeeta, closureIn({ dateFrom: d, dateTo: d }));
    expect(p.total).toBeGreaterThanOrEqual(1);
    expect(p.rows.some((r) => r.batchName === `PC Batch ${g.seq}`)).toBe(true);
    expect(p.families).toBeGreaterThanOrEqual(4);
    expect(p.batches).toBeGreaterThanOrEqual(1);
    expect([await total(s.timetableExceptions), await total(s.notificationEvents), await total(s.closures)]).toEqual(counts);
    const occAfter = await world(addDays(d, -1), addDays(d, 1));
    for (const [id, o] of occBefore) expect(occAfter.get(id)!.status).toBe(o.status);
    // The numbers match what publishing then does.
    const r = await publishClosure(db, adminGeeta, closureIn({ dateFrom: d, dateTo: d }));
    expect(r.cancelled).toBe(p.total);
  });

  it("classes generated later inside the range are born cancelled; an undone closure stops doing that", async () => {
    const g = await batchFixture();
    const d = fresh();
    const r = await publishClosure(db, adminGeeta, closureIn({ dateFrom: d, dateTo: addDays(d, 1), title: "Winter break" }));
    // A new weekly class for the batch, created after the closure: its occurrence on the closed date is born cancelled, with an exception under the closure.
    const g2 = await batchFixture({ weekdays: [7, 1] });
    const born = await occ(g2.batchId, d);
    expect(born).toHaveLength(1);
    expect(born[0].status).toBe("cancelled");
    expect(born[0].version).toBe(2);
    const [e] = await db.select().from(s.timetableExceptions).where(eq(s.timetableExceptions.occurrenceId, born[0].id));
    expect(e).toMatchObject({ closureId: r.closureId, kind: "cancel", reasonCode: "holiday", status: "published", note: "Winter break" });
    expect(born[0].exceptionId).toBe(e.id);
    expect((await occOne(g2.batchId, addDays(d, 1))).status).toBe("cancelled"); // the Monday inside the range
    expect((await occOne(g2.batchId, addDays(d, 7))).status).toBe("scheduled"); // after it
    // Idempotent: generating again changes nothing.
    await ensureOccurrences(db, { from: d, to: addDays(d, 7) });
    expect(await db.select().from(s.timetableExceptions).where(eq(s.timetableExceptions.occurrenceId, born[0].id))).toHaveLength(1);
    // Undo restores the born-cancelled classes too, and later generation is live again.
    await revertClosure(db, adminGeeta, r.closureId);
    expect((await occOne(g2.batchId, d)).status).toBe("scheduled");
    expect((await occOne(g2.batchId, d)).exceptionId).toBeNull();
    const g3 = await batchFixture({ weekdays: [7] });
    expect((await occOne(g3.batchId, d)).status).toBe("scheduled");
  });

  it("students and teachers see the cancellation with its reason through the normal readers", async () => {
    const g = await batchFixture();
    const d = fresh();
    await publishClosure(db, adminGeeta, closureIn({ dateFrom: d, dateTo: d, title: "Teachers training", kind: "event" }));
    const t = await scopeFor(g.teacher);
    const mine = (await listOccurrences(db, t, { from: d, to: d })).find((o) => o.batchId === g.batchId)!;
    expect(mine).toMatchObject({ status: "cancelled", live: false });
    expect(mine.badges[0].text).toContain("Cancelled");
    expect(mine.badges[0].text).toContain("Other"); // event closures are coded as "Other"
    const student = (await occurrencesForBatches(db, [g.batchId], d, d))[0];
    expect(student.status).toBe("cancelled");
    const list = await listClosures(db, t); // a teacher reads the calendar
    expect(list.some((c) => c.title === "Teachers training" && c.cancelled >= 1 && !c.canUndo)).toBe(true);
    expect((await listClosures(db, adminGeeta)).find((c) => c.title === "Teachers training")!.canUndo).toBe(true);
    expect((await listClosures(db, adminKalyanpur)).some((c) => c.title === "Teachers training")).toBe(false);
  });
});

describe("closures: one notice per family", () => {
  it("one event for the closure; one row per student, parent link and teacher however many classes", async () => {
    // Two batches, same students in both: a student on two cancelled batches still gets exactly one row.
    const g = await batchFixture({ weekdays: [7, 1], start: "05:00", end: "06:00" });
    const g2 = await batchFixture({ weekdays: [7], students: false });
    await enrolStudent(db, adminGeeta, { studentId: g.a, batchId: g2.batchId, joinedOn: addDays(today, -30) });
    const d = fresh();
    const r = await publishClosure(db, adminGeeta, closureIn({ dateFrom: d, dateTo: addDays(d, 1), title: "Mela" }));
    const evs = await events(eq(s.notificationEvents.closureId, r.closureId));
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ kind: "class_cancelled", branchId: DEMO_IDS.geeta, batchId: null, startsOn: d });
    expect(evs[0].title).toBe("Holiday: Mela");
    expect(evs[0].body).toContain("No classes");
    const rows = await recipients(evs[0].id);
    const students = rows.filter((x) => x.role === "student");
    expect(new Set(students.map((x) => x.studentId)).size).toBe(students.length); // one per student
    expect(students.filter((x) => [g.a, g.b, g.c, g.d].includes(x.studentId!))).toHaveLength(4);
    expect(rows.filter((x) => x.role === "student" && x.studentId === g.a)).toHaveLength(1);
    expect(rows.filter((x) => x.role === "parent" && x.studentId === g.a).map((x) => x.userId).sort()).toEqual([g.p1, g.p2].sort());
    expect(rows.filter((x) => x.role === "teacher").map((x) => x.userId)).toContain(g.teacher);
    expect(rows.filter((x) => x.role === "teacher" && x.userId === g.teacher)).toHaveLength(1); // two cancelled classes, one row
    expect(new Set(rows.map((x) => `${x.role}:${x.userId}:${x.studentId}`)).size).toBe(rows.length);
    // It shows in the inbox of the student and a parent, and the class carries the New tag until it is read.
    const inboxA = await listInbox(db, g.userA);
    expect(inboxA.rows.filter((x) => x.title === "Holiday: Mela")).toHaveLength(1);
    const o = await occOne(g.batchId, d);
    expect((await unreadOccurrenceIds(db, g.userA, g.a, [o.id])).has(o.id)).toBe(true);
    // Staff see it in Sent notices with the families of their branch.
    const { listEvents } = await import("@/server/notifications");
    expect((await listEvents(db, adminGeeta, { size: 50 })).rows.some((e) => e.id === evs[0].id)).toBe(true);
    expect((await listEvents(db, adminKalyanpur, { size: 50 })).rows.some((e) => e.id === evs[0].id)).toBe(false);
  });

  it("the owner sees every branch's notices in Sent notices and the announcement list (an or() with an undefined side used to hide them)", async () => {
    const { listEvents } = await import("@/server/notifications");
    const { listStaffAnnouncements } = await import("@/server/announcements");
    const g = await batchFixture();
    const d = fresh();
    const r = await publishClosure(db, adminGeeta, closureIn({ dateFrom: d, dateTo: d, title: "Owner can see" }));
    const evs = await events(eq(s.notificationEvents.closureId, r.closureId));
    expect((await listEvents(db, owner, { size: 50 })).rows.map((e) => e.id)).toContain(evs[0].id);
    await db.insert(s.announcements).values({ branchId: g.branchId, title: "Geeta only note", body: "x", createdBy: DEMO_IDS.adminGeeta, createdByName: "x" });
    expect((await listStaffAnnouncements(db, owner)).some((a) => a.title === "Geeta only note")).toBe(true);
  });

  it("a closure that cancels nothing writes the calendar row but no notice", async () => {
    // A date range with no classes for a branch with no timetable (Kakadeo has none in the demo data).
    const before = await total(s.notificationEvents);
    const d = fresh();
    const r = await publishClosure(db, owner, closureIn({ branchId: DEMO_IDS.kakadeo, dateFrom: d, dateTo: d, title: "Empty" }));
    expect(r.cancelled).toBe(0);
    expect(r.eventId).toBeNull();
    expect(await total(s.notificationEvents)).toBe(before);
    expect((await listClosures(db, owner)).some((c) => c.title === "Empty")).toBe(true);
  });
});

describe("closures: undo", () => {
  it("restores every class as it was, notifies, and cannot be done twice", async () => {
    const g = await batchFixture({ weekdays: [7, 1] });
    const from = fresh();
    const to = addDays(from, 1);
    const before = await world(from, to);
    const r = await publishClosure(db, adminGeeta, closureIn({ dateFrom: from, dateTo: to, title: "Short break" }));
    expect(r.cancelled).toBeGreaterThan(0);
    const u = await revertClosure(db, adminGeeta, r.closureId);
    expect(u.restored).toBe(r.cancelled);
    const after = await world(from, to);
    for (const [id, o] of before) {
      const a = after.get(id)!;
      expect({ status: a.status, room: a.room, teacher: a.teacherId, start: a.startMin, exc: a.exceptionId }).toEqual({ status: o.status, room: o.room, teacher: o.teacherId, start: o.startMin, exc: o.exceptionId });
      expect(a.version).toBe(o.status === "cancelled" || o.branchId !== DEMO_IDS.geeta ? o.version : o.version + 2); // cancel and restore each bump the version
    }
    const exc = await db.select().from(s.timetableExceptions).where(eq(s.timetableExceptions.closureId, r.closureId));
    expect(exc.every((e) => e.status === "reverted" && e.revertedByName !== "")).toBe(true);
    expect((await db.select().from(s.closures).where(eq(s.closures.id, r.closureId)))[0].status).toBe("reverted");
    const evs = await events(eq(s.notificationEvents.closureId, r.closureId));
    expect(evs.map((e) => e.kind)).toEqual(["class_cancelled", "class_restored"]);
    expect(evs[1].title).toBe("Closure cancelled: Short break");
    expect(await recipients(evs[1].id)).toHaveLength((await recipients(evs[0].id)).length);
    await expect(revertClosure(db, adminGeeta, r.closureId)).rejects.toThrow(/already undone/);
    expect((await db.select().from(s.auditLog).where(and(eq(s.auditLog.action, "closure.revert"), eq(s.auditLog.entityId, r.closureId))))).toHaveLength(1);
    // The closed day is open again for new closures and the same dates can be closed again.
    const again = await publishClosure(db, adminGeeta, closureIn({ dateFrom: from, dateTo: to, title: "Again" }));
    expect(again.cancelled).toBe(r.cancelled);
  });

  it("is refused, changing nothing, when a restored class would now clash", async () => {
    const g = await batchFixture();
    const d = fresh();
    const r = await publishClosure(db, adminGeeta, closureIn({ dateFrom: d, dateTo: d }));
    // Someone uses the freed teacher at the same time on that day (an extra class for the same teacher in another batch).
    const other = await batchFixture({ weekdays: [1], students: false, teacherId: g.teacher });
    await addExtraClass(db, adminGeeta, { batchId: other.batchId, date: d, start: "05:00", end: "06:00", room: "PCZ", teacherId: g.teacher, reasonCode: "" });
    await expect(revertClosure(db, adminGeeta, r.closureId)).rejects.toThrow(/would now clash/);
    expect((await occOne(g.batchId, d)).status).toBe("cancelled"); // nothing restored
    expect((await db.select().from(s.closures).where(eq(s.closures.id, r.closureId)))[0].status).toBe("published");
    expect((await db.select().from(s.timetableExceptions).where(eq(s.timetableExceptions.closureId, r.closureId))).every((e) => e.status === "published")).toBe(true);
  });

  it("an overlap that already existed before the closure does not block its undo", async () => {
    // Two batches of one teacher that overlap in the timetable itself (the demo data has such cases; addSlot would refuse it today).
    const t = await teacher(`PC Overlap Teacher ${++seq}`);
    const x = await batchFixture({ teacherId: t, weekdays: [7], start: "11:00", end: "12:30", students: false });
    const y = await batchFixture({ teacherId: t, weekdays: [1], start: "12:00", end: "13:00", students: false });
    await db.update(s.timetableSlots).set({ weekday: 7 }).where(eq(s.timetableSlots.batchId, y.batchId));
    const d = fresh();
    const r = await publishClosure(db, adminGeeta, closureIn({ dateFrom: d, dateTo: d }));
    expect((await occOne(x.batchId, d)).status).toBe("cancelled");
    expect((await occOne(y.batchId, d)).status).toBe("cancelled");
    expect((await revertClosure(db, adminGeeta, r.closureId)).restored).toBe(r.cancelled);
    expect((await occOne(y.batchId, d)).status).toBe("scheduled");
  });

  it("is refused when attendance was taken on a class meanwhile, or when a class was changed again", async () => {
    const g = await batchFixture();
    const d = fresh();
    const r = await publishClosure(db, adminGeeta, closureIn({ dateFrom: d, dateTo: d }));
    const o = await occOne(g.batchId, d);
    // An unscheduled sheet for the batch and day (attendance taken by hand).
    await db.insert(s.attendanceSheets).values({ occurrenceId: null, branchId: o.branchId, batchId: o.batchId, sheetDate: d });
    await expect(revertClosure(db, adminGeeta, r.closureId)).rejects.toThrow(/already has attendance/);
    expect((await occOne(g.batchId, d)).status).toBe("cancelled");
    await db.delete(s.attendanceSheets).where(and(eq(s.attendanceSheets.batchId, o.batchId), eq(s.attendanceSheets.sheetDate, d)));
    // A later change on one of the classes (here we simulate a different exception taking over the class).
    await db.update(s.timetableOccurrences).set({ exceptionId: null }).where(eq(s.timetableOccurrences.id, o.id));
    await expect(revertClosure(db, adminGeeta, r.closureId)).rejects.toThrow(/changed after the closure/);
    await db.update(s.timetableOccurrences).set({ exceptionId: o.exceptionId }).where(eq(s.timetableOccurrences.id, o.id));
    await revertClosure(db, adminGeeta, r.closureId); // and with that put right it works
  });

  it("a single class of a closure cannot be undone alone", async () => {
    const g = await batchFixture();
    const d = fresh();
    const r = await publishClosure(db, adminGeeta, closureIn({ dateFrom: d, dateTo: d }));
    const o = await occOne(g.batchId, d);
    await expect(revertException(db, adminGeeta, o.exceptionId!)).rejects.toThrow(/Undo the closure/);
    await expect(cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "holiday" })).rejects.toThrow(/already cancelled/);
    await revertClosure(db, adminGeeta, r.closureId);
  });
});

describe("closures and attendance", () => {
  it("a class cancelled by a closure has no attendance sheet, like any cancelled class", async () => {
    const { attendanceBlock } = await import("@/server/occurrences");
    const g = await batchFixture();
    const d = fresh();
    await publishClosure(db, adminGeeta, closureIn({ dateFrom: d, dateTo: d }));
    expect(await attendanceBlock(db, g.batchId, d)).toMatch(/cancelled/);
  });
});

/** Fixture for bulk tests: a teacher with two batches (hours 05:00 and 07:00) every Sunday, a third batch on Monday. */
async function bulkWorld() {
  const t = await teacher(`PC Bulk Teacher ${++seq}`);
  const b1 = await batchFixture({ teacherId: t, weekdays: [7], start: "05:00", end: "06:00" });
  const b2 = await batchFixture({ teacherId: t, weekdays: [7], start: "07:00", end: "08:00" });
  return { t, b1, b2 };
}

const shiftIn = (w: Awaited<ReturnType<typeof bulkWorld>>, o: Partial<Parameters<typeof applyBulk>[2]> = {}) => ({
  branchId: DEMO_IDS.geeta,
  mode: "shift" as const,
  teacherId: w.t,
  dateFrom: sunday(0),
  dateTo: sunday(3),
  dayOffset: 1,
  reasonCode: "teacher_leave",
  ...o,
});

describe("bulk shift: preview", () => {
  beforeAll(freshDb, 120_000);
  it("lists every affected class and writes nothing", async () => {
    const w = await bulkWorld();
    const counts = [await total(s.timetableExceptions), await total(s.notificationEvents), await total(s.bulkChanges)];
    const p = await previewBulk(db, adminGeeta, shiftIn(w));
    expect(p).toMatchObject({ sort: "move", total: 8, clashing: 0, kept: 0, batches: 2 });
    expect(p.families).toBe(8);
    expect(p.items).toHaveLength(8);
    expect(p.items[0]).toMatchObject({ from: { date: sunday(0), startMin: 300 }, to: { date: addDays(sunday(0), 1), startMin: 300 }, problems: [] });
    expect([await total(s.timetableExceptions), await total(s.notificationEvents), await total(s.bulkChanges)]).toEqual(counts);
    expect((await occOne(w.b1.batchId, sunday(0))).status).toBe("scheduled");
  });

  it("lists every clash: occupied batch, teacher, room, and a closed day", async () => {
    const w = await bulkWorld();
    // Batch clash: b1 already has a one-off class on the first target day.
    await addExtraClass(db, adminGeeta, { batchId: w.b1.batchId, date: addDays(sunday(0), 1), start: "05:30", end: "06:30", room: "PCQ1", teacherId: null, reasonCode: "" });
    const pb1 = await previewBulk(db, adminGeeta, shiftIn(w)); // by teacher: the extra class has no teacher, so it stays put and blocks
    const b1Items = pb1.items.filter((i) => i.batchId === w.b1.batchId);
    expect(b1Items.filter((i) => i.from.date === sunday(0)).flatMap((i) => i.problems).join(" | ")).toContain("This batch already has a class");
    expect(b1Items.filter((i) => i.from.date === sunday(1)).flatMap((i) => i.problems)).toEqual([]);
    // Teacher clash: the same teacher teaches another batch on Mondays at 07:00. Room clash: a third batch uses b2's room on Mondays at 07:00.
    const other = await batchFixture({ weekdays: [1], teacherId: w.t, start: "07:00", end: "08:00", students: false });
    const rival = await batchFixture({ weekdays: [1], students: false, start: "07:00", end: "08:00" });
    await db.update(s.timetableSlots).set({ room: `PC-${w.b2.seq}-7` }).where(eq(s.timetableSlots.batchId, rival.batchId));
    // A closure on the Monday of the fourth week.
    const fair = await publishClosure(db, adminGeeta, closureIn({ dateFrom: addDays(sunday(3), 1), dateTo: addDays(sunday(3), 1), title: "Fair" }));
    const p = await previewBulk(db, adminGeeta, shiftIn(w, { teacherId: null, batchId: w.b2.batchId }));
    const msgs = (n: number) => p.items.filter((i) => i.from.date === sunday(n)).flatMap((i) => i.problems).join(" | ");
    for (const n of [0, 1, 2]) {
      expect(msgs(n)).toContain("already teaches"); // the same teacher, batch " + other.seq
      expect(msgs(n)).toContain("is already used by"); // the room
    }
    expect(msgs(3)).toContain("is closed (Fair)"); // the closure also cancelled the other classes of that Monday, so no teacher or room clash there
    expect(msgs(3)).not.toContain("already");
    expect(msgs(2)).not.toContain("closed");
    expect(p.clashing).toBe(4);
    void other;
    // Applying as asked is refused and writes nothing.
    const counts = [await total(s.timetableExceptions), await total(s.bulkChanges)];
    await expect(applyBulk(db, adminGeeta, shiftIn(w, { teacherId: null, batchId: w.b2.batchId }))).rejects.toThrow(/cannot be changed as asked/);
    expect([await total(s.timetableExceptions), await total(s.bulkChanges)]).toEqual(counts);
    await revertClosure(db, adminGeeta, fair.closureId); // keep the later tests' calendar clean
  });

  it("classes with attendance are left alone and counted; moved classes are judged against each other's NEW places", async () => {
    const w = await bulkWorld();
    const o = await occOne(w.b1.batchId, sunday(1));
    await db.insert(s.attendanceSheets).values({ occurrenceId: o.id, branchId: o.branchId, batchId: o.batchId, sheetDate: o.date });
    await db.update(s.timetableOccurrences).set({ status: "completed" }).where(eq(s.timetableOccurrences.id, o.id));
    // Both batches move 60 minutes later: b1 lands on 06:00-07:00 and b2 on 08:00-09:00; nothing overlaps although b1 now sits next to b2's old hour.
    const p = await previewBulk(db, adminGeeta, shiftIn(w, { dayOffset: 0, minuteOffset: 60 }));
    expect(p.kept).toBe(1);
    expect(p.total).toBe(7);
    expect(p.clashing).toBe(0);
    // Only b1 moves by 120 minutes: it lands on 07:00-08:00, where b2 (same teacher, not moving) stays: every class clashes.
    const only = await previewBulk(db, adminGeeta, { ...shiftIn(w, { dayOffset: 0, minuteOffset: 120 }), batchId: w.b1.batchId, teacherId: null });
    expect(only.total).toBe(3);
    expect(only.clashing).toBe(3);
    // The same shift for the whole teacher moves b2 away too (to 09:00-10:00), so b1's new place is free.
    const both = await previewBulk(db, adminGeeta, shiftIn(w, { dayOffset: 0, minuteOffset: 120 }));
    expect(both.clashing).toBe(0);
  });
});

describe("bulk shift: apply and undo", () => {
  it("moves a teacher's classes by a day, writes one exception per class under one bulk id, and undoes in one step", async () => {
    const w = await bulkWorld();
    const before = await world(sunday(0), addDays(sunday(3), 2));
    const p = await previewBulk(db, adminGeeta, shiftIn(w));
    const r = await applyBulk(db, adminGeeta, { ...shiftIn(w), expectedCount: p.total });
    expect(r).toMatchObject({ changed: 8, skipped: 0, kept: 0 });
    for (let n = 0; n < 4; n++) {
      for (const b of [w.b1, w.b2]) {
        const orig = await occOne(b.batchId, sunday(n));
        expect(orig.status).toBe("rescheduled");
        const moved = (await occ(b.batchId, addDays(sunday(n), 1)))[0];
        expect(moved).toMatchObject({ status: "scheduled", source: "exception", movedFromId: orig.id, startMin: orig.startMin, room: orig.room, teacherId: w.t });
      }
    }
    const exc = await db.select().from(s.timetableExceptions).where(eq(s.timetableExceptions.bulkId, r.bulkId));
    expect(exc).toHaveLength(8);
    expect(exc.every((e) => e.kind === "reschedule" && e.reasonCode === "teacher_leave" && e.resultOccurrenceId)).toBe(true);
    expect((await db.select().from(s.bulkChanges).where(eq(s.bulkChanges.id, r.bulkId)))[0]).toMatchObject({ classCount: 8, status: "published", kind: "shift" });
    expect((await listBulkChanges(db, adminGeeta))[0].id).toBe(r.bulkId);
    expect((await listBulkChanges(db, adminKalyanpur)).some((b) => b.id === r.bulkId)).toBe(false);
    // The student's schedule and the teacher's own view show the result.
    const stu = await occurrencesForBatches(db, [w.b1.batchId], sunday(0), addDays(sunday(0), 1));
    expect(stu.map((x) => `${x.date}:${x.status}`)).toEqual([`${sunday(0)}:rescheduled`, `${addDays(sunday(0), 1)}:scheduled`]);
    expect(stu[1].badges.map((b) => b.kind)).toContain("moved");
    const tv = await listOccurrences(db, await scopeFor(w.t), { from: sunday(0), to: addDays(sunday(0), 1) });
    expect(tv.filter((x) => x.live)).toHaveLength(2);
    // A single class of the group cannot be undone alone.
    await expect(revertException(db, adminGeeta, exc[0].id)).rejects.toThrow(/whole bulk change/);
    // Undo: everything is back.
    const u = await revertBulk(db, adminGeeta, r.bulkId);
    expect(u.restored).toBe(8);
    const after = await world(sunday(0), addDays(sunday(3), 2));
    for (const [id, o] of before) {
      const a = after.get(id);
      expect(a, id).toBeTruthy();
      expect({ status: a!.status, room: a!.room, start: a!.startMin, teacher: a!.teacherId, date: a!.date }).toEqual({ status: o.status, room: o.room, start: o.startMin, teacher: o.teacherId, date: o.date });
    }
    expect(after.size).toBe(before.size); // the moved-to classes are gone
    expect((await db.select().from(s.timetableExceptions).where(eq(s.timetableExceptions.bulkId, r.bulkId))).every((e) => e.status === "reverted")).toBe(true);
    await expect(revertBulk(db, adminGeeta, r.bulkId)).rejects.toThrow(/already undone/);
  });

  it("changes the room, and shifts the time, with the same machinery", async () => {
    const w = await bulkWorld();
    const room = await applyBulk(db, adminGeeta, shiftIn(w, { dayOffset: 0, room: "Hall Z", dateTo: sunday(1) }));
    expect(room.changed).toBe(4);
    const o = await occOne(w.b1.batchId, sunday(1));
    expect(o).toMatchObject({ room: "Hall Z", status: "scheduled" });
    const exc = (await db.select().from(s.timetableExceptions).where(eq(s.timetableExceptions.bulkId, room.bulkId)))[0];
    expect(exc).toMatchObject({ kind: "room_change", newRoom: "Hall Z" });
    await revertBulk(db, adminGeeta, room.bulkId);
    expect((await occOne(w.b1.batchId, sunday(1))).room).toBe(`PC-${w.b1.seq}-7`);
    const time = await applyBulk(db, adminGeeta, shiftIn(w, { dayOffset: 0, minuteOffset: 30, batchId: w.b1.batchId, teacherId: null, dateTo: sunday(0) }));
    expect(time.changed).toBe(1);
    expect((await occ(w.b1.batchId, sunday(0))).map((x) => `${x.status}:${x.startMin}`)).toEqual(["rescheduled:300", "scheduled:330"]);
    await revertBulk(db, adminGeeta, time.bulkId);
    expect((await occ(w.b1.batchId, sunday(0))).map((x) => `${x.status}:${x.startMin}`)).toEqual(["scheduled:300"]);
  });

  it("applies to the clean classes only when asked, and leaves the clashing ones exactly as they were", async () => {
    const w = await bulkWorld();
    await addExtraClass(db, adminGeeta, { batchId: w.b1.batchId, date: addDays(sunday(1), 1), start: "05:00", end: "06:00", room: "PCQ2", teacherId: null, reasonCode: "" });
    const p = await previewBulk(db, adminGeeta, shiftIn(w, { dateTo: sunday(2) }));
    expect(p.clashing).toBe(1);
    await expect(applyBulk(db, adminGeeta, shiftIn(w, { dateTo: sunday(2) }))).rejects.toThrow(/1 of 6 classes/);
    const r = await applyBulk(db, adminGeeta, { ...shiftIn(w, { dateTo: sunday(2) }), expectedCount: p.total, skipClashes: true });
    expect(r).toMatchObject({ changed: 5, skipped: 1 });
    expect((await occOne(w.b1.batchId, sunday(1))).status).toBe("scheduled"); // the clashing one was left alone
    expect((await occOne(w.b2.batchId, sunday(1))).status).toBe("rescheduled");
    await revertBulk(db, adminGeeta, r.bulkId);
    expect((await occOne(w.b2.batchId, sunday(1))).status).toBe("scheduled");
  });

  it("refuses when the world changed since the preview", async () => {
    const w = await bulkWorld();
    const p = await previewBulk(db, adminGeeta, shiftIn(w));
    const o = await occOne(w.b2.batchId, sunday(2));
    await cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "holiday" });
    await expect(applyBulk(db, adminGeeta, { ...shiftIn(w), expectedCount: p.total })).rejects.toThrow(/changed since the preview/);
  });

  it("a preview can be applied once: the same digest is refused the second time, and after any change to those classes", async () => {
    const w = await bulkWorld();
    const p = await previewBulk(db, adminGeeta, shiftIn(w, { dateTo: sunday(1) }));
    expect(p.digest).toMatch(/^[0-9a-f]{16}$/);
    expect((await previewBulk(db, adminGeeta, shiftIn(w, { dateTo: sunday(1) }))).digest).toBe(p.digest); // stable for the same classes
    const r = await applyBulk(db, adminGeeta, { ...shiftIn(w, { dateTo: sunday(1) }), expectedDigest: p.digest });
    expect(r.changed).toBe(4);
    await expect(applyBulk(db, adminGeeta, { ...shiftIn(w, { dateTo: sunday(1) }), expectedDigest: p.digest })).rejects.toThrow(/already applied|changed since the preview/);
    await revertBulk(db, adminGeeta, r.bulkId);
    // After the undo the classes are back at new versions: the old preview no longer matches either.
    await expect(applyBulk(db, adminGeeta, { ...shiftIn(w, { dateTo: sunday(1) }), expectedDigest: p.digest })).rejects.toThrow(/changed since the preview/);
  });

  it("undo is refused cleanly when a restored class would now clash, when a class was changed again, and when attendance was taken", async () => {
    const w = await bulkWorld();
    const r = await applyBulk(db, adminGeeta, shiftIn(w, { dateTo: sunday(1) }));
    // A restored class would clash: someone put an extra class for the teacher at b1's original time.
    const other = await batchFixture({ weekdays: [1], students: false, start: "09:00", end: "10:00", teacherId: w.t });
    await addExtraClass(db, adminGeeta, { batchId: other.batchId, date: sunday(0), start: "05:00", end: "06:00", room: "PCW", teacherId: w.t, reasonCode: "" });
    const snap = await total(s.timetableExceptions);
    await expect(revertBulk(db, adminGeeta, r.bulkId)).rejects.toThrow(/would now clash/);
    expect(await total(s.timetableExceptions)).toBe(snap);
    expect((await occOne(w.b1.batchId, sunday(0))).status).toBe("rescheduled");
    const extraOcc = (await occ(other.batchId, sunday(0))).find((x) => x.status === "extra")!;
    await db.delete(s.timetableOccurrences).where(eq(s.timetableOccurrences.id, extraOcc.id));
    // The moved-to class was cancelled afterwards: "changed again".
    const moved = (await occ(w.b2.batchId, addDays(sunday(1), 1)))[0];
    await cancelOccurrence(db, adminGeeta, { occurrenceId: moved.id, reasonCode: "illness" });
    await expect(revertBulk(db, adminGeeta, r.bulkId)).rejects.toThrow(/changed again/);
    await revertException(db, adminGeeta, (await statusOf(moved.id)).exceptionId!);
    // Attendance taken on a moved-to class.
    const m2 = (await occ(w.b1.batchId, addDays(sunday(0), 1)))[0];
    await db.insert(s.attendanceSheets).values({ occurrenceId: m2.id, branchId: m2.branchId, batchId: m2.batchId, sheetDate: m2.date });
    await expect(revertBulk(db, adminGeeta, r.bulkId)).rejects.toThrow(/already has attendance/);
    await db.delete(s.attendanceSheets).where(eq(s.attendanceSheets.occurrenceId, m2.id));
    await revertBulk(db, adminGeeta, r.bulkId);
  });

  it("only admins of the branch can preview, apply or undo; a teacher cannot", async () => {
    const w = await bulkWorld();
    await expect(previewBulk(db, adminKalyanpur, shiftIn(w))).rejects.toThrow(AuthzError);
    await expect(applyBulk(db, await scopeFor(w.t), shiftIn(w))).rejects.toThrow(AuthzError);
    const r = await applyBulk(db, adminGeeta, shiftIn(w, { dateTo: sunday(0) }));
    await expect(revertBulk(db, adminKalyanpur, r.bulkId)).rejects.toThrow(UserError);
    await expect(revertBulk(db, await scopeFor(w.t), r.bulkId)).rejects.toThrow(AuthzError);
    await revertBulk(db, owner, r.bulkId);
  });

  it("refuses bad input", async () => {
    const w = await bulkWorld();
    await expect(previewBulk(db, adminGeeta, shiftIn(w, { dayOffset: 0 }))).rejects.toThrow(/Say what to change/);
    await expect(previewBulk(db, adminGeeta, shiftIn(w, { teacherId: null }))).rejects.toThrow(/batch or a teacher/);
    await expect(previewBulk(db, adminGeeta, shiftIn(w, { dateFrom: addDays(today, -3) }))).rejects.toThrow(/today or a later/);
    await expect(previewBulk(db, adminGeeta, shiftIn(w, { reasonCode: "" }))).rejects.toThrow(/reason/);
    await expect(previewBulk(db, adminGeeta, shiftIn(w, { dateTo: addDays(sunday(0), 90) }))).rejects.toThrow(/at most 62 days/);
    // Moving into the past is a per-class problem, listed in the preview.
    const p = await previewBulk(db, adminGeeta, shiftIn(w, { dateFrom: today, dateTo: sunday(0), dayOffset: -30 }));
    expect(p.items.every((i) => i.problems.some((x) => /in the past/.test(x)))).toBe(true);
    const night = await previewBulk(db, adminGeeta, shiftIn(w, { dayOffset: 0, minuteOffset: -500, dateTo: sunday(0) }));
    expect(night.items.every((i) => i.problems.some((x) => /outside the day/.test(x)))).toBe(true);
  });
});

describe("bulk teacher swap", () => {
  it("swaps the teacher over a range, checks the new teacher's clashes, and undoes", async () => {
    const w = await bulkWorld();
    const sub = await teacher(`PC Sub ${seq}`);
    const swap = { branchId: DEMO_IDS.geeta, mode: "swap" as const, teacherId: w.t, toTeacherId: sub, dateFrom: sunday(0), dateTo: sunday(1), reasonCode: "teacher_leave" };
    // The substitute already teaches elsewhere at 05:00 on the first Sunday: clash for b1 that day only.
    const busy = await batchFixture({ weekdays: [7], teacherId: sub, start: "05:00", end: "06:00", students: false });
    const p = await previewBulk(db, adminGeeta, swap);
    expect(p).toMatchObject({ sort: "teacher", total: 4 });
    expect(p.items.filter((i) => i.problems.length)).toHaveLength(2); // b1 on both Sundays (the busy batch repeats weekly)
    expect(p.items.find((i) => i.problems.length)!.problems[0]).toContain("already teaches");
    await expect(applyBulk(db, adminGeeta, swap)).rejects.toThrow(/Nothing was changed/);
    void busy;
    // Take b1 out of the swap by naming b2 only.
    const r = await applyBulk(db, adminGeeta, { ...swap, batchId: w.b2.batchId });
    expect(r.changed).toBe(2);
    const o = await occOne(w.b2.batchId, sunday(0));
    expect(o.teacherId).toBe(sub);
    expect((await occOne(w.b1.batchId, sunday(0))).teacherId).toBe(w.t);
    const exc = await db.select().from(s.timetableExceptions).where(eq(s.timetableExceptions.bulkId, r.bulkId));
    expect(exc.every((e) => e.kind === "substitute" && e.newTeacherId === sub)).toBe(true);
    // The new teacher sees the classes; the old one no longer does for b2.
    const subView = await listOccurrences(db, await scopeFor(sub), { from: sunday(0), to: sunday(0) });
    expect(subView.some((x) => x.batchId === w.b2.batchId && x.badges.some((b) => b.kind === "substitute"))).toBe(true);
    // Notices: one event for the batch, teachers on both sides.
    const evs = await events(eq(s.notificationEvents.bulkId, r.bulkId));
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ kind: "class_substitute", batchId: w.b2.batchId });
    const rows = await recipients(evs[0].id);
    expect(rows.filter((x) => x.role === "teacher").map((x) => x.userId).sort()).toEqual([w.t, sub].sort());
    await revertBulk(db, adminGeeta, r.bulkId);
    expect((await occOne(w.b2.batchId, sunday(0))).teacherId).toBe(w.t);
  });

  it("the new teacher must belong to the branch", async () => {
    const w = await bulkWorld();
    const far = await teacher(`PC Far ${seq}`, [DEMO_IDS.kalyanpur]);
    await expect(previewBulk(db, adminGeeta, { branchId: DEMO_IDS.geeta, mode: "swap", teacherId: w.t, toTeacherId: far, dateFrom: sunday(0), dateTo: sunday(0), reasonCode: "illness" })).rejects.toThrow(/teacher of this branch/);
  });
});

describe("bulk change notices: one per batch, one row per family", () => {
  it("one event per affected batch; a family gets one row however many classes moved", async () => {
    const w = await bulkWorld();
    const r = await applyBulk(db, adminGeeta, shiftIn(w)); // 4 Sundays x 2 batches
    const evs = await events(eq(s.notificationEvents.bulkId, r.bulkId));
    expect(evs).toHaveLength(2);
    expect(new Set(evs.map((e) => e.batchId))).toEqual(new Set([w.b1.batchId, w.b2.batchId]));
    for (const e of evs) {
      expect(e).toMatchObject({ kind: "class_moved", title: "Classes moved", branchId: DEMO_IDS.geeta });
      expect(e.body).toContain("4 classes changed");
      expect(e.body).toContain("->");
      const rows = await recipients(e.id);
      expect(rows.filter((x) => x.role === "student")).toHaveLength(4); // a, b, c, d: one each for four moved classes
      expect(rows.filter((x) => x.role === "parent")).toHaveLength(4);
      expect(rows.filter((x) => x.role === "teacher").map((x) => x.userId)).toEqual([w.t]);
    }
    // The family of student a sees ONE notice for batch 1 in the inbox, and the moved classes carry the New tag.
    expect((await listInbox(db, w.b1.userA)).rows.filter((x) => x.title === "Classes moved")).toHaveLength(1);
    const o = (await occ(w.b1.batchId, addDays(sunday(0), 1)))[0];
    expect((await unreadOccurrenceIds(db, w.b1.userA, w.b1.a, [o.id])).has(o.id)).toBe(true);
    // Undo writes one "restored" event per batch.
    await revertBulk(db, adminGeeta, r.bulkId);
    const all = await events(eq(s.notificationEvents.bulkId, r.bulkId));
    expect(all.filter((e) => e.kind === "class_restored")).toHaveLength(2);
    expect((await listInbox(db, w.b1.userA)).rows.filter((x) => x.kind === "class_restored")).toHaveLength(1);
  });

  it("a long list is cut to eight lines", async () => {
    const w = await bulkWorld();
    const r = await applyBulk(db, adminGeeta, shiftIn(w, { batchId: w.b1.batchId, teacherId: null, dateTo: addDays(sunday(0), 61), dayOffset: 1 }));
    const [e] = await events(eq(s.notificationEvents.bulkId, r.bulkId));
    expect(r.changed).toBeGreaterThan(8);
    expect(e.body).toContain(`+ ${r.changed - 8} more class`);
    expect(e.body.split("\n").length).toBe(10);
    await revertBulk(db, adminGeeta, r.bulkId);
  });
});

describe("bulk change at size", () => {
  beforeAll(freshDb, 120_000);
  it("200+ classes in one operation, with notices, then one undo", async () => {
    const t = await teacher("PC Big Teacher");
    // Four hourly slots every day of the week: 4 x 7 x 9 weeks.
    const batchesList: Fx[] = [];
    for (let h = 0; h < 4; h++) batchesList.push(await batchFixture({ teacherId: t, weekdays: [1, 2, 3, 4, 5, 6, 7], start: `${String(5 + h).padStart(2, "0")}:00`, end: `${String(6 + h).padStart(2, "0")}:00`, students: h === 0 }));
    const input = { branchId: DEMO_IDS.geeta, mode: "shift" as const, teacherId: t, dateFrom: addDays(today, 1), dateTo: addDays(today, 62), dayOffset: 0, minuteOffset: 600, reasonCode: "room_unavailable" };
    const t0 = Date.now();
    const p = await previewBulk(db, adminGeeta, input);
    const tPreview = Date.now() - t0;
    expect(p.total).toBeGreaterThanOrEqual(200);
    expect(p.clashing).toBe(0);
    const t1 = Date.now();
    const r = await applyBulk(db, adminGeeta, { ...input, expectedCount: p.total });
    const tApply = Date.now() - t1;
    expect(r.changed).toBe(p.total);
    const t2 = Date.now();
    const u = await revertBulk(db, adminGeeta, r.bulkId);
    const tUndo = Date.now() - t2;
    expect(u.restored).toBe(p.total);
    console.log(`bulk ${p.total} classes (PGlite): preview ${tPreview} ms, apply ${tApply} ms, undo ${tUndo} ms`);
    expect(tApply).toBeLessThan(15_000);
    void inArray;
  }, 120_000);
});
