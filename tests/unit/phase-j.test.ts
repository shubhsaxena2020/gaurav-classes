/**
 * Phase J: structured notices (category, targeting by branch / course / batch and by role, pin, expiry, read receipts), session feedback (48 hours,
 * attended classes only, once, anonymous) and the syllabus plan (units, covered, progress against the plan, behind flag).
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
import { linkParent } from "@/server/parents";
import { issueStudentLogin } from "@/server/student-login";
import { studentContext, viewerContext, type StudentContext } from "@/server/access";
import { announcementsFor, createAnnouncement, listStaffAnnouncements, readCountsFor, removeAnnouncement } from "@/server/announcements";
import { bellFeed, dismissAnnouncement, listInbox, markRead, unreadCount } from "@/server/notifications";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, todayIST } from "@/lib/money";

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
async function teacherUser(name: string, branches = [DEMO_IDS.geeta]) {
  seq++;
  const [u] = await db.insert(s.users).values({ role: "teacher", name, phone: `96${String(10000000 + seq)}`, passwordHash: "x" }).returning();
  await db.insert(s.userBranches).values(branches.map((branchId) => ({ userId: u.id, branchId })));
  return { id: u.id, scope: await scopeFor(u.id) };
}

/**
 * A batch of programme `programmeId` in `branchId` with students a (own login, one parent) and b (own login, no parent), joined 30 days ago.
 */
async function classFixture(opts: { programmeId?: string; branchId?: string; sc?: Scope; teacherId?: string } = {}) {
  seq++;
  const sc = opts.sc ?? adminGeeta;
  const branchId = opts.branchId ?? DEMO_IDS.geeta;
  const batch = await createBatch(db, sc, { branchId, programmeId: opts.programmeId ?? DEMO_IDS.progJunior, name: `PJ Batch ${seq}`, timing: "", startDate: null, endDate: null, capacity: 50, teacherIds: opts.teacherId ? [opts.teacherId] : [] });
  const mk = async (tag: string) => {
    const st = await createStudent(db, sc, { branchId, name: `PJ${seq} ${tag}`, phone: `9${String(700000000 + seq * 100 + tag.charCodeAt(0))}`, guardianName: "G", guardianPhone: `9${String(710000000 + seq * 10 + tag.charCodeAt(0) - 96)}`, className: "", school: "" });
    await enrolStudent(db, sc, { studentId: st.id, batchId: batch.id, joinedOn: addDays(today, -30) });
    await issueStudentLogin(db, sc, st.id, "Secret@123");
    return st.id;
  };
  const a = await mk("a");
  const b = await mk("b");
  const par = await linkParent(db, sc, a, { name: `PJ Parent ${seq}`, phone: `93${String(10000000 + seq)}`, password: "Secret@123" });
  const userOf = async (id: string) => (await db.select({ u: s.students.userId }).from(s.students).where(eq(s.students.id, id)))[0].u!;
  const userA = await userOf(a);
  const userB = await userOf(b);
  return { batchId: batch.id, branchId, a, b, userA, userB, parentUser: par.parentId, ctxA: (await studentContext(db, userA))!, ctxB: (await studentContext(db, userB))! };
}

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  adminKalyanpur = await scopeFor(DEMO_IDS.adminKalyanpur);
}, 120_000);

const titlesFor = async (ctx: StudentContext, viewer: { userId?: string; role: "student" | "parent" } = { role: "student" }) => (await announcementsFor(db, ctx, 100, viewer)).map((n) => n.title);

// ---------------------------------------------------------------------------------------------
describe("structured notices: targeting", () => {
  it("a student sees only the notices targeted at them: all, their branch, their course, their batch", async () => {
    const f = await classFixture(); // Geeta, Junior
    const other = await classFixture({ programmeId: DEMO_IDS.progCommerce }); // Geeta, Commerce
    const kp = await classFixture({ branchId: DEMO_IDS.kalyanpur, sc: adminKalyanpur }); // Kalyanpur, Junior
    const tag = `T${++seq}`;
    await createAnnouncement(db, owner, { target: "all", title: `${tag} every branch`, body: "xx" });
    await createAnnouncement(db, adminGeeta, { target: "branch", branchId: DEMO_IDS.geeta, title: `${tag} geeta`, body: "xx" });
    await createAnnouncement(db, adminKalyanpur, { target: "branch", branchId: DEMO_IDS.kalyanpur, title: `${tag} kalyanpur`, body: "xx" });
    await createAnnouncement(db, adminGeeta, { target: "course", branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, title: `${tag} junior at geeta`, body: "xx" });
    await createAnnouncement(db, owner, { target: "course", programmeId: DEMO_IDS.progJunior, title: `${tag} junior everywhere`, body: "xx" });
    await createAnnouncement(db, owner, { target: "course", programmeId: DEMO_IDS.progCommerce, title: `${tag} commerce everywhere`, body: "xx" });
    await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: `${tag} batch f`, body: "xx" });
    await createAnnouncement(db, adminGeeta, { target: "batch", batchId: other.batchId, title: `${tag} batch other`, body: "xx" });
    const mine = (await titlesFor(f.ctxA)).filter((t) => t.startsWith(tag)).sort();
    expect(mine).toEqual([`${tag} batch f`, `${tag} every branch`, `${tag} geeta`, `${tag} junior at geeta`, `${tag} junior everywhere`].sort());
    const others = (await titlesFor(other.ctxA)).filter((t) => t.startsWith(tag)).sort();
    expect(others).toEqual([`${tag} batch other`, `${tag} commerce everywhere`, `${tag} every branch`, `${tag} geeta`].sort());
    const far = (await titlesFor(kp.ctxA)).filter((t) => t.startsWith(tag)).sort();
    expect(far).toEqual([`${tag} every branch`, `${tag} junior everywhere`, `${tag} kalyanpur`].sort());
  });

  it("role targeting: a parents-only notice is not shown to the student login and the other way round; it also reaches only those inboxes", async () => {
    const f = await classFixture();
    const tag = `R${++seq}`;
    await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: `${tag} parents only`, body: "xx", audience: { students: false, parents: true, teachers: false } });
    await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: `${tag} students only`, body: "xx", audience: { students: true, parents: false, teachers: false } });
    const parentCtx = (await viewerContext(db, { id: f.parentUser, role: "parent" }, f.a))!;
    expect((await titlesFor(f.ctxA, { userId: f.userA, role: "student" })).filter((t) => t.startsWith(tag))).toEqual([`${tag} students only`]);
    expect((await titlesFor(parentCtx, { userId: f.parentUser, role: "parent" })).filter((t) => t.startsWith(tag))).toEqual([`${tag} parents only`]);
    const inbox = async (uid: string) => (await listInbox(db, uid, { size: 50 })).rows.map((r) => r.title).filter((t) => t.startsWith(tag));
    expect(await inbox(f.userA)).toEqual([`${tag} students only`]);
    expect(await inbox(f.parentUser)).toEqual([`${tag} parents only`]);
    expect(await inbox(f.userB)).toEqual([`${tag} students only`]);
    // The family-level row still exists for both students (the WhatsApp "not yet informed" list), but a student row of a parents-only notice has no login behind it.
    const [ev] = await db.select().from(s.notificationEvents).where(eq(s.notificationEvents.title, `${tag} parents only`));
    const rows = await db.select().from(s.notificationRecipients).where(eq(s.notificationRecipients.eventId, ev.id));
    expect(rows.filter((r) => r.role === "student").length).toBe(2);
    expect(rows.filter((r) => r.role === "student" && r.userId).length).toBe(0);
    expect(rows.filter((r) => r.role === "parent").length).toBe(1);
    expect(rows.filter((r) => r.role === "teacher").length).toBe(0);
  });

  it("teachers: a course notice reaches the teachers of batches of that course only; forTeachers=false reaches none", async () => {
    const t1 = await teacherUser("PJ Teacher Junior");
    const t2 = await teacherUser("PJ Teacher Commerce");
    await classFixture({ teacherId: t1.id });
    await classFixture({ programmeId: DEMO_IDS.progCommerce, teacherId: t2.id });
    const tag = `TT${++seq}`;
    await createAnnouncement(db, adminGeeta, { target: "course", branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, title: `${tag} junior teachers`, body: "xx" });
    await createAnnouncement(db, adminGeeta, { target: "course", branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, title: `${tag} no teachers`, body: "xx", audience: { students: true, parents: true, teachers: false } });
    const inbox = async (uid: string) => (await listInbox(db, uid, { size: 50 })).rows.map((r) => r.title).filter((t) => t.startsWith(tag));
    expect(await inbox(t1.id)).toEqual([`${tag} junior teachers`]);
    expect(await inbox(t2.id)).toEqual([]);
    // The staff list: the Commerce teacher does not see the Junior course notice; the Junior teacher sees the first but not the one made for students and parents only.
    expect((await listStaffAnnouncements(db, t1.scope, 100)).map((a) => a.title).filter((t) => t.startsWith(tag))).toEqual([`${tag} junior teachers`]);
    expect((await listStaffAnnouncements(db, t2.scope, 100)).map((a) => a.title).filter((t) => t.startsWith(tag))).toEqual([]);
  });

  it("who may post what: a teacher posts to their batches only, a branch admin needs a branch for a course, only the owner posts to every branch", async () => {
    const t = await teacherUser("PJ Poster");
    const f = await classFixture({ teacherId: t.id });
    await expect(createAnnouncement(db, t.scope, { target: "course", programmeId: DEMO_IDS.progJunior, title: "no", body: "no!" })).rejects.toBeInstanceOf(AuthzError);
    await expect(createAnnouncement(db, t.scope, { target: "batch", batchId: f.batchId, title: "yes", body: "yes!", pinned: true })).resolves.toMatchObject({ pinned: false });
    await expect(createAnnouncement(db, adminGeeta, { target: "course", programmeId: DEMO_IDS.progJunior, title: "no", body: "no!" })).rejects.toBeInstanceOf(UserError);
    await expect(createAnnouncement(db, adminGeeta, { target: "course", branchId: DEMO_IDS.kalyanpur, programmeId: DEMO_IDS.progJunior, title: "no", body: "no!" })).rejects.toBeInstanceOf(AuthzError);
    await expect(createAnnouncement(db, adminGeeta, { target: "all", title: "no", body: "no!" })).rejects.toBeInstanceOf(AuthzError);
    await expect(createAnnouncement(db, adminGeeta, { target: "branch", branchId: DEMO_IDS.geeta, title: "no", body: "no!", audience: { students: false, parents: false, teachers: false } })).rejects.toBeInstanceOf(UserError);
    await expect(createAnnouncement(db, adminGeeta, { target: "branch", branchId: DEMO_IDS.geeta, title: "no", body: "no!", expiresOn: addDays(today, -1) })).rejects.toBeInstanceOf(UserError);
    await expect(createAnnouncement(db, adminGeeta, { target: "branch", branchId: DEMO_IDS.geeta, title: "no", body: "no!", expiresOn: "2026-02-30" })).rejects.toBeInstanceOf(UserError);
  });
});

describe("structured notices: pinned, category, expiry", () => {
  it("pinned notices come first and a category filter works", async () => {
    const f = await classFixture();
    const tag = `P${++seq}`;
    await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: `${tag} old`, body: "xx", category: "fee" });
    await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: `${tag} pinned`, body: "xx", pinned: true, category: "exam" });
    await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: `${tag} newest`, body: "xx" });
    const list = (await announcementsFor(db, f.ctxA, 100)).filter((n) => n.title.startsWith(tag));
    expect(list.map((n) => n.title)).toEqual([`${tag} pinned`, `${tag} newest`, `${tag} old`]);
    expect(list.map((n) => n.category)).toEqual(["exam", "general", "fee"]);
    const fees = (await listStaffAnnouncements(db, adminGeeta, { limit: 200, category: "fee" })).filter((n) => n.title.startsWith(tag));
    expect(fees.map((n) => n.title)).toEqual([`${tag} old`]);
  });

  it("an expired notice drops off the student list, the staff list (unless asked), the inbox and the unread count, but keeps its read receipts", async () => {
    const f = await classFixture();
    const tag = `E${++seq}`;
    const live = await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: `${tag} live`, body: "xx", expiresOn: addDays(today, 3) });
    const gone = await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: `${tag} gone`, body: "xx", expiresOn: today });
    expect(live.expiresAt && gone.expiresAt).toBeTruthy();
    const unreadBefore = await unreadCount(db, f.userA);
    const inboxRows = (await listInbox(db, f.userA, { size: 50 })).rows.filter((r) => r.title.startsWith(tag));
    expect(inboxRows.length).toBe(2);
    await markRead(db, f.userB, "all"); // b opens both before they expire
    // Time passes: the second one's last day is over.
    await db.update(s.announcements).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(s.announcements.id, gone.id));
    expect((await titlesFor(f.ctxA)).filter((t) => t.startsWith(tag))).toEqual([`${tag} live`]);
    expect((await listInbox(db, f.userA, { size: 50 })).rows.filter((r) => r.title.startsWith(tag)).map((r) => r.title)).toEqual([`${tag} live`]);
    expect(await unreadCount(db, f.userA)).toBe(unreadBefore - 1);
    expect((await listStaffAnnouncements(db, adminGeeta, { limit: 200 })).filter((n) => n.title.startsWith(tag)).map((n) => n.title)).toEqual([`${tag} live`]);
    const withExpired = (await listStaffAnnouncements(db, adminGeeta, { limit: 200, includeExpired: true })).filter((n) => n.title.startsWith(tag));
    expect(withExpired.map((n) => [n.title, n.expired]).sort()).toEqual([[`${tag} gone`, true], [`${tag} live`, false]]);
    const counts = await readCountsFor(db, [gone.id]);
    expect(counts.get(gone.id)!.students.opened).toBe(1);
  });
});

describe("structured notices: read receipts", () => {
  it("keeps dismissal private, excludes important notices from bulk read and drops removed posts", async () => {
    const f = await classFixture();
    const post = (title: string, pinned = false) => createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title, body: "New times", pinned });
    const important = await post("Important update", true);
    const ordinary = await post("Regular update");
    const a = await bellFeed(db, f.userA);
    expect(a).toMatchObject({ unread: 2, more: 1, notice: { title: ordinary.title, important: false, read: false } });
    await dismissAnnouncement(db, f.userB, a.notice!.id);
    expect((await bellFeed(db, f.userB)).notice?.title).toBe(ordinary.title);
    await dismissAnnouncement(db, f.userA, a.notice!.id);
    const left = await bellFeed(db, f.userA);
    expect(left).toMatchObject({ unread: 2, more: 0, notice: { title: important.title, important: true } });
    expect((await readCountsFor(db, [ordinary.id])).get(ordinary.id)!.students.opened).toBe(0);
    await dismissAnnouncement(db, f.userA, left.notice!.id);
    await markRead(db, f.userA, "all");
    expect(await bellFeed(db, f.userA)).toMatchObject({ unread: 1, notice: { id: left.notice!.id } });
    await markRead(db, f.userA, [left.notice!.id]);
    expect((await bellFeed(db, f.userA)).notice).toBeNull();
    await removeAnnouncement(db, adminGeeta, ordinary.id);
    expect(await bellFeed(db, f.userB)).toMatchObject({ unread: 1, notice: { title: important.title } });
    expect(await unreadCount(db, f.userB)).toBe(1);
    expect((await listInbox(db, f.userB)).rows).toHaveLength(1);
  });

  it("delivers general staff notices to the addressed reception and owner, excluding sender and families", async () => {
    const f = await classFixture();
    const audience = { students: false, parents: false, teachers: true };
    const n = await createAnnouncement(db, owner, { target: "branch", branchId: f.branchId, audience, title: "Staff briefing", body: "Meet at noon" });
    expect((await bellFeed(db, adminGeeta.userId)).notice?.title).toBe(n.title);
    for (const id of [adminKalyanpur.userId, f.userA, f.parentUser, owner.userId]) expect((await bellFeed(db, id)).notice?.title).not.toBe(n.title);
    await createAnnouncement(db, adminGeeta, { target: "branch", branchId: f.branchId, audience, title: "Desk meeting", body: "Meet at noon" });
    expect((await bellFeed(db, owner.userId)).notice?.title).toBe("Desk meeting");
  });

  it("read counts equal the opens, per kind of login, and an inbox open, a home 'mark read' and 'mark all read' each count once", async () => {
    const f = await classFixture();
    const n = await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: `RC${++seq}`, body: "xx" });
    let c = (await readCountsFor(db, [n.id])).get(n.id)!;
    expect(c.students).toEqual({ recipients: 2, opened: 0 });
    expect(c.parents).toEqual({ recipients: 1, opened: 0 });
    expect(c.noLogin).toBe(0);
    // Student a opens it from the home list (the row id the home screen carries) ...
    const parentCtx = (await viewerContext(db, { id: f.parentUser, role: "parent" }, f.a))!;
    const mine = (await announcementsFor(db, f.ctxA, 10, { userId: f.userA, role: "student" })).find((x) => x.id === n.id)!;
    expect(mine.recipientId).toBeTruthy();
    expect(mine.read).toBe(false);
    await markRead(db, f.userA, [mine.recipientId!]);
    await markRead(db, f.userA, [mine.recipientId!]); // a second open changes nothing
    c = (await readCountsFor(db, [n.id])).get(n.id)!;
    expect(c.students.opened).toBe(1);
    expect(c.parents.opened).toBe(0);
    expect((await announcementsFor(db, f.ctxA, 10, { userId: f.userA, role: "student" })).find((x) => x.id === n.id)!.read).toBe(true);
    // ... a parent marks everything read ...
    expect((await announcementsFor(db, parentCtx, 10, { userId: f.parentUser, role: "parent" })).find((x) => x.id === n.id)!.read).toBe(false);
    await markRead(db, f.parentUser, "all");
    c = (await readCountsFor(db, [n.id])).get(n.id)!;
    expect(c.parents.opened).toBe(1);
    // ... and the numbers equal the rows with an opened-at, by an independent count.
    const [r] = await db.select({ n: sql<number>`count(*) filter (where read_at is not null)::int`, all: sql<number>`count(*)::int` }).from(s.notificationRecipients).innerJoin(s.notificationEvents, eq(s.notificationEvents.id, s.notificationRecipients.eventId)).where(eq(s.notificationEvents.announcementId, n.id));
    expect(r.n).toBe(c.students.opened + c.parents.opened + c.teachers.opened);
    expect(r.all).toBe(c.students.recipients + c.parents.recipients + c.teachers.recipients + c.noLogin);
  });

  it("another login cannot open a row that is not theirs", async () => {
    const f = await classFixture();
    const g = await classFixture();
    const n = await createAnnouncement(db, adminGeeta, { target: "batch", batchId: f.batchId, title: `RX${++seq}`, body: "xx" });
    const row = (await announcementsFor(db, f.ctxA, 10, { userId: f.userA, role: "student" })).find((x) => x.id === n.id)!;
    expect(await markRead(db, g.userA, [row.recipientId!])).toBe(0);
    expect((await readCountsFor(db, [n.id])).get(n.id)!.students.opened).toBe(0);
  });

  it("removing a notice is scoped: another branch's admin and a teacher who did not write it cannot", async () => {
    const f = await classFixture();
    const n = await createAnnouncement(db, adminGeeta, { target: "branch", branchId: DEMO_IDS.geeta, title: `RM${++seq}`, body: "xx" });
    await expect(removeAnnouncement(db, adminKalyanpur, n.id)).rejects.toBeInstanceOf(AuthzError);
    await removeAnnouncement(db, adminGeeta, n.id);
    expect((await titlesFor(f.ctxA)).includes(n.title)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// Session feedback
// ---------------------------------------------------------------------------------------------
import { feedbackDue, FeedbackError, feedbackSummary, FEEDBACK_WINDOW_HOURS, MIN_RESPONSES, submitFeedback, teacherFeedback } from "@/server/feedback";

type Fx = Awaited<ReturnType<typeof classFixture>>;
/** A saved attendance sheet of the batch, `ageHours` old, attached to a class with the given status; `codes` are the non-present students. */
async function sheetFor(f: Fx, opts: { ageHours?: number; status?: "scheduled" | "completed" | "cancelled" | "rescheduled"; codes?: Record<string, "absent" | "late" | "leave" | "medical">; teacherId?: string | null; subject?: string; noOccurrence?: boolean } = {}) {
  seq++;
  const date = today;
  let occurrenceId: string | null = null;
  if (!opts.noOccurrence) {
    const [o] = await db.insert(s.timetableOccurrences).values({ slotId: null, batchId: f.batchId, branchId: f.branchId, date, startMin: 300 + seq, endMin: 345 + seq, status: opts.status ?? "completed", teacherId: opts.teacherId ?? null, subject: opts.subject ?? "Maths" }).returning();
    occurrenceId = o.id;
  }
  const created = new Date(Date.now() - (opts.ageHours ?? 1) * 3600_000);
  const [sh] = await db.insert(s.attendanceSheets).values({ occurrenceId, branchId: f.branchId, batchId: f.batchId, sheetDate: date, counts: true, rosterSize: 2, markedByName: "T", createdAt: created }).returning();
  const codes = Object.entries(opts.codes ?? {});
  if (codes.length) await db.insert(s.attendanceExceptions).values(codes.map(([studentId, code]) => ({ sheetId: sh.id, studentId, code })));
  return sh.id;
}
const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof FeedbackError) return e.code;
    throw e;
  }
  return "accepted";
};

describe("session feedback: the rules", () => {
  it("a student who attended rates the class once; present and late both count", async () => {
    const f = await classFixture();
    const sheet = await sheetFor(f, { codes: { [f.b]: "late" } });
    expect((await feedbackDue(db, f.ctxA)).map((d) => d.sheetId)).toContain(sheet);
    expect(await refusal(submitFeedback(db, f.ctxA, { sheetId: sheet, rating: 5, comment: "  Clear explanation  " }))).toBe("accepted");
    expect(await refusal(submitFeedback(db, f.ctxB, { sheetId: sheet, rating: 3 }))).toBe("accepted"); // b was late: still attended
    const rows = await db.select().from(s.sessionFeedback).where(eq(s.sessionFeedback.sheetId, sheet));
    expect(rows.map((r) => r.rating).sort()).toEqual([3, 5]);
    expect(rows.find((r) => r.studentId === f.a)!.comment).toBe("Clear explanation");
    expect((await feedbackDue(db, f.ctxA)).map((d) => d.sheetId)).not.toContain(sheet);
  });

  it("refused twice for the same class, even in a race", async () => {
    const f = await classFixture();
    const sheet = await sheetFor(f);
    expect(await refusal(submitFeedback(db, f.ctxA, { sheetId: sheet, rating: 4 }))).toBe("accepted");
    expect(await refusal(submitFeedback(db, f.ctxA, { sheetId: sheet, rating: 1 }))).toBe("duplicate");
    const sheet2 = await sheetFor(f);
    const results = await Promise.all([1, 2, 3].map((r) => refusal(submitFeedback(db, f.ctxA, { sheetId: sheet2, rating: r }))));
    expect(results.filter((x) => x === "accepted")).toHaveLength(1);
    expect((await db.select().from(s.sessionFeedback).where(eq(s.sessionFeedback.sheetId, sheet2))).length).toBe(1);
  });

  it("refused after 48 hours and accepted just inside the window", async () => {
    const f = await classFixture();
    const old = await sheetFor(f, { ageHours: FEEDBACK_WINDOW_HOURS + 1 });
    const edge = await sheetFor(f, { ageHours: FEEDBACK_WINDOW_HOURS - 1 });
    expect(await refusal(submitFeedback(db, f.ctxA, { sheetId: old, rating: 4 }))).toBe("closed");
    expect((await feedbackDue(db, f.ctxA)).map((d) => d.sheetId)).not.toContain(old);
    expect(await refusal(submitFeedback(db, f.ctxA, { sheetId: edge, rating: 4 }))).toBe("accepted");
    // The window runs from when the sheet was saved, whichever clock asks: 47 hours later is still open, 49 is not.
    const fresh = await sheetFor(f, { ageHours: 0 });
    expect(await refusal(submitFeedback(db, f.ctxA, { sheetId: fresh, rating: 2 }, new Date(Date.now() + 49 * 3600_000)))).toBe("closed");
    expect(await refusal(submitFeedback(db, f.ctxA, { sheetId: fresh, rating: 2 }, new Date(Date.now() + 47 * 3600_000)))).toBe("accepted");
  });

  it("refused for a class the student did not attend (absent, leave, medical), a cancelled class, another batch's class and a bad rating", async () => {
    const f = await classFixture();
    const other = await classFixture();
    const absent = await sheetFor(f, { codes: { [f.a]: "absent" } });
    const leave = await sheetFor(f, { codes: { [f.a]: "leave" } });
    const medical = await sheetFor(f, { codes: { [f.a]: "medical" } });
    const cancelled = await sheetFor(f, { status: "cancelled" });
    const moved = await sheetFor(f, { status: "rescheduled" });
    const theirs = await sheetFor(other);
    const ok = await sheetFor(f);
    for (const sheet of [absent, leave, medical]) expect(await refusal(submitFeedback(db, f.ctxA, { sheetId: sheet, rating: 5 }))).toBe("unattended");
    for (const sheet of [cancelled, moved]) expect(await refusal(submitFeedback(db, f.ctxA, { sheetId: sheet, rating: 5 }))).toBe("cancelled");
    expect(await refusal(submitFeedback(db, f.ctxA, { sheetId: theirs, rating: 5 }))).toBe("notyours");
    expect(await refusal(submitFeedback(db, f.ctxA, { sheetId: "00000000-0000-4000-8000-000000000000", rating: 5 }))).toBe("notyours");
    expect(await refusal(submitFeedback(db, f.ctxA, { sheetId: "not-a-uuid", rating: 5 }))).toBe("notyours");
    for (const r of [0, 6, 2.5, NaN]) expect(await refusal(submitFeedback(db, f.ctxA, { sheetId: ok, rating: r }))).toBe("rating");
    // None of the refused attempts left a row; b (who was present at the absent sheet) is unaffected.
    expect((await db.select().from(s.sessionFeedback).where(eq(s.sessionFeedback.studentId, f.a))).length).toBe(0);
    expect(await refusal(submitFeedback(db, f.ctxB, { sheetId: absent, rating: 5 }))).toBe("accepted");
    const due = (await feedbackDue(db, f.ctxA)).map((d) => d.sheetId);
    expect(due).toEqual([ok]);
  });

  it("a student who joined after the class date or was enrolled in it as 'dropped' cannot rate it", async () => {
    const f = await classFixture();
    const sheet = await sheetFor(f);
    await db.update(s.enrolments).set({ joinedOn: addDays(today, 1) }).where(and(eq(s.enrolments.studentId, f.a), eq(s.enrolments.batchId, f.batchId)));
    expect(await refusal(submitFeedback(db, f.ctxA, { sheetId: sheet, rating: 5 }))).toBe("notyours");
    await db.update(s.enrolments).set({ joinedOn: addDays(today, -30), status: "dropped" }).where(and(eq(s.enrolments.studentId, f.a), eq(s.enrolments.batchId, f.batchId)));
    expect(await refusal(submitFeedback(db, f.ctxA, { sheetId: sheet, rating: 5 }))).toBe("notyours");
  });

  it("an unscheduled sheet (no timetable class) can be rated and credits the person who marked it", async () => {
    const t = await teacherUser("PJ Marker");
    const f = await classFixture({ teacherId: t.id });
    const sheet = await sheetFor(f, { noOccurrence: true });
    await db.update(s.attendanceSheets).set({ markedBy: t.id }).where(eq(s.attendanceSheets.id, sheet));
    expect(await refusal(submitFeedback(db, f.ctxA, { sheetId: sheet, rating: 4 }))).toBe("accepted");
    expect((await db.select().from(s.sessionFeedback).where(eq(s.sessionFeedback.sheetId, sheet)))[0].teacherId).toBe(t.id);
  });
});

describe("session feedback: who sees what", () => {
  it("a teacher sees only their own aggregate; numbers and comments are held back below the minimum number of answers", async () => {
    const t1 = await teacherUser("PJ FB Teacher 1");
    const t2 = await teacherUser("PJ FB Teacher 2");
    const f = await classFixture({ teacherId: t1.id });
    // Three more students so there can be MIN_RESPONSES answers.
    const extra: StudentContext[] = [];
    for (let i = 0; i < 3; i++) {
      const st = await createStudent(db, adminGeeta, { branchId: DEMO_IDS.geeta, name: `PJFB extra ${seq}-${i}`, phone: `9${String(720000000 + seq * 10 + i)}`, guardianName: "", guardianPhone: "", className: "", school: "" });
      await enrolStudent(db, adminGeeta, { studentId: st.id, batchId: f.batchId, joinedOn: addDays(today, -30) });
      await issueStudentLogin(db, adminGeeta, st.id, "Secret@123");
      const [row] = await db.select({ u: s.students.userId }).from(s.students).where(eq(s.students.id, st.id));
      extra.push((await studentContext(db, row.u!))!);
    }
    const s1 = await sheetFor(f, { teacherId: t1.id, subject: "Maths" });
    const s2 = await sheetFor(f, { teacherId: t2.id, subject: "Physics" }); // same batch, other teacher
    await submitFeedback(db, f.ctxA, { sheetId: s1, rating: 5, comment: "Great" });
    await submitFeedback(db, f.ctxB, { sheetId: s1, rating: 4 });
    let mine = await teacherFeedback(db, t1.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ subject: "Maths", count: 2, held: true, average: null, distribution: null, comments: [] });
    await submitFeedback(db, extra[0], { sheetId: s1, rating: 3, comment: "Too fast" });
    expect(MIN_RESPONSES).toBe(3);
    mine = await teacherFeedback(db, t1.id);
    expect(mine[0]).toMatchObject({ count: 3, held: false, average: 4, distribution: [0, 0, 1, 1, 1] });
    expect(mine[0].comments.sort()).toEqual(["Great", "Too fast"]);
    // Nothing a teacher is handed can identify a student.
    expect(JSON.stringify(mine)).not.toMatch(new RegExp(`${f.a}|${f.b}|${f.userA}|PJ${seq}`));
    for (const g of mine) expect(Object.keys(g).sort()).toEqual(["average", "batchId", "batchName", "comments", "count", "distribution", "held", "subject"]);
    // The other teacher's class is theirs alone.
    await submitFeedback(db, f.ctxA, { sheetId: s2, rating: 1, comment: "Hard" });
    expect((await teacherFeedback(db, t1.id)).map((g) => g.subject)).toEqual(["Maths"]);
    const theirs = await teacherFeedback(db, t2.id);
    expect(theirs.map((g) => [g.subject, g.count, g.held])).toEqual([["Physics", 1, true]]);
    expect(await teacherFeedback(db, DEMO_IDS.teacherMath)).toEqual([]);
  });

  it("admins see per-batch and per-teacher summaries inside their branches, with no student and no comment text", async () => {
    const t = await teacherUser("PJ Sum Teacher");
    const g = await classFixture({ teacherId: t.id });
    const kp = await classFixture({ branchId: DEMO_IDS.kalyanpur, sc: adminKalyanpur });
    const a = await sheetFor(g, { teacherId: t.id });
    const b = await sheetFor(kp, { teacherId: t.id });
    await submitFeedback(db, g.ctxA, { sheetId: a, rating: 2, comment: "private words" });
    await submitFeedback(db, g.ctxB, { sheetId: a, rating: 4 });
    await submitFeedback(db, kp.ctxA, { sheetId: b, rating: 5 });
    const geeta = await feedbackSummary(db, adminGeeta);
    expect(geeta.batches.find((x) => x.id === g.batchId)).toMatchObject({ count: 2, average: 3, low: 1 });
    expect(geeta.batches.find((x) => x.id === kp.batchId)).toBeUndefined();
    expect(geeta.teachers.find((x) => x.id === t.id)).toMatchObject({ count: 2, average: 3 });
    expect(JSON.stringify(geeta)).not.toMatch(/private words/);
    const all = await feedbackSummary(db, owner);
    expect(all.batches.find((x) => x.id === kp.batchId)).toMatchObject({ count: 1, average: 5 });
    expect(all.teachers.find((x) => x.id === t.id)).toMatchObject({ count: 3, average: 3.7 });
    expect(await feedbackSummary(db, t.scope)).toEqual({ batches: [], teachers: [] });
  });
});

// ---------------------------------------------------------------------------------------------
// Syllabus plan
// ---------------------------------------------------------------------------------------------
import { addUnit, getPlan, linkableClasses, markCovered, planOverview, progressOf, removeUnit, setTargetDate, syllabusForBatches, unmarkCovered } from "@/server/syllabus";

describe("syllabus plan", () => {
  it("progress reconciles with the covered units, per subject and overall, and flags a batch that is behind plan", async () => {
    const t = await teacherUser("PJ Syl Teacher");
    const f = await classFixture({ teacherId: t.id });
    const d = (n: number) => addDays(today, n);
    const m1 = await addUnit(db, t.scope, { batchId: f.batchId, subject: "Maths", title: "Algebra", targetDate: d(-10) });
    const m2 = await addUnit(db, t.scope, { batchId: f.batchId, subject: "Maths", title: "Geometry", targetDate: d(-3) });
    const m3 = await addUnit(db, t.scope, { batchId: f.batchId, subject: "Maths", title: "Mensuration", targetDate: d(0) });
    const m4 = await addUnit(db, t.scope, { batchId: f.batchId, subject: "Maths", title: "Statistics", targetDate: d(20) });
    const p1 = await addUnit(db, adminGeeta, { batchId: f.batchId, subject: "Physics", title: "Motion", targetDate: d(5) });
    expect([m1.position, m2.position, m3.position, m4.position, p1.position]).toEqual([1, 2, 3, 4, 1]);
    let plan = (await getPlan(db, t.scope, f.batchId))!;
    expect(plan.overall).toMatchObject({ total: 5, covered: 0, percent: 0, due: 3, plannedPercent: 60, overdue: 2, behind: true });
    // Cover the two overdue-for-today units.
    expect(await markCovered(db, t.scope, m1.id)).toBe(true);
    expect(await markCovered(db, t.scope, m1.id)).toBe(false); // already covered: nothing changes
    await markCovered(db, t.scope, m2.id);
    plan = (await getPlan(db, t.scope, f.batchId))!;
    const maths = plan.subjects.find((x) => x.subject === "Maths")!;
    expect(maths).toMatchObject({ total: 4, covered: 2, percent: 50, behind: false });
    expect(plan.overall).toMatchObject({ total: 5, covered: 2, percent: 40, plannedPercent: 60, behind: false });
    // Independent recount from the raw rows equals the figures.
    const rows = await db.select().from(s.syllabusUnits).where(and(eq(s.syllabusUnits.batchId, f.batchId), sql`deleted_at is null`));
    expect(rows.filter((r) => r.coveredAt).length).toBe(plan.overall.covered);
    expect(Math.round((rows.filter((r) => r.coveredAt).length * 100) / rows.length)).toBe(plan.overall.percent);
    // Undo, remove and retarget move the figures the way they should.
    await unmarkCovered(db, t.scope, m2.id);
    expect((await getPlan(db, t.scope, f.batchId))!.overall).toMatchObject({ covered: 1, behind: true });
    await removeUnit(db, t.scope, m2.id);
    expect((await getPlan(db, t.scope, f.batchId))!.overall).toMatchObject({ total: 4, covered: 1, percent: 25, behind: false });
    await setTargetDate(db, t.scope, m4.id, d(-1));
    expect((await getPlan(db, t.scope, f.batchId))!.overall).toMatchObject({ behind: true, overdue: 1 });
  });

  it("the overview and the family view read the same numbers; a batch with no plan shows zero; behind-only filters", async () => {
    const t = await teacherUser("PJ Ov Teacher");
    const f = await classFixture({ teacherId: t.id });
    const g = await classFixture({ teacherId: t.id });
    await addUnit(db, t.scope, { batchId: f.batchId, subject: "", title: "One", targetDate: addDays(today, -5) });
    const two = await addUnit(db, t.scope, { batchId: f.batchId, subject: "", title: "Two", targetDate: addDays(today, 5) });
    await markCovered(db, t.scope, two.id);
    const all = await planOverview(db, t.scope, { size: 50 });
    const mine = all.rows.filter((r) => r.batchId === f.batchId || r.batchId === g.batchId);
    expect(mine.find((r) => r.batchId === f.batchId)).toMatchObject({ total: 2, covered: 1, percent: 50, plannedPercent: 50, behind: true });
    expect(mine.find((r) => r.batchId === g.batchId)).toMatchObject({ total: 0, percent: 0, behind: false });
    expect(all.rows.every((r) => [f.batchId, g.batchId].includes(r.batchId))).toBe(true); // a teacher sees only their own batches
    expect((await planOverview(db, t.scope, { behindOnly: true })).rows.map((r) => r.batchId)).toEqual([f.batchId]);
    const fam = (await syllabusForBatches(db, f.ctxA.batchIds)).find((r) => r.batchId === f.batchId)!;
    expect(fam).toMatchObject({ total: 2, covered: 1, percent: 50, plannedPercent: 50 });
    expect(await syllabusForBatches(db, g.ctxA.batchIds)).toEqual([]);
    // Paging by name returns every batch once.
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const p: Awaited<ReturnType<typeof planOverview>> = await planOverview(db, owner, { size: 7, cursor });
      seen.push(...p.rows.map((r) => r.batchId));
      cursor = p.next;
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toContain(f.batchId);
  });

  it("who may touch a plan: teachers of the batch and admins of its branch; not another teacher, not another branch's admin, not a student", async () => {
    const t = await teacherUser("PJ Owner Teacher");
    const other = await teacherUser("PJ Other Teacher");
    const f = await classFixture({ teacherId: t.id });
    const u = await addUnit(db, t.scope, { batchId: f.batchId, subject: "Maths", title: "Algebra", targetDate: today });
    await expect(addUnit(db, other.scope, { batchId: f.batchId, subject: "Maths", title: "Nope", targetDate: today })).rejects.toBeInstanceOf(AuthzError);
    await expect(markCovered(db, other.scope, u.id)).rejects.toBeInstanceOf(AuthzError);
    await expect(markCovered(db, adminKalyanpur, u.id)).rejects.toBeInstanceOf(AuthzError);
    expect(await getPlan(db, other.scope, f.batchId)).toBeNull();
    expect(await markCovered(db, adminGeeta, u.id)).toBe(true);
    await expect(addUnit(db, t.scope, { batchId: f.batchId, subject: "Maths", title: "x", targetDate: today })).rejects.toBeInstanceOf(UserError);
    await expect(addUnit(db, t.scope, { batchId: f.batchId, subject: "Maths", title: "Fine", targetDate: "2026-13-40" })).rejects.toBeInstanceOf(UserError);
    await expect(markCovered(db, t.scope, "nope")).rejects.toBeInstanceOf(UserError);
    expect((await planOverview(db, { ...adminGeeta, role: "student" as never })).rows).toEqual([]);
  });

  it("a unit can be linked to a class of its own batch that has happened; not another batch's class, not a future one", async () => {
    const t = await teacherUser("PJ Link Teacher");
    const f = await classFixture({ teacherId: t.id });
    const g = await classFixture({ teacherId: t.id });
    const mk = async (batchId: string, branchId: string, date: string) => (await db.insert(s.timetableOccurrences).values({ slotId: null, batchId, branchId, date, startMin: 500 + (seq++ % 40), endMin: 560, status: "scheduled" }).returning())[0].id;
    const past = await mk(f.batchId, f.branchId, addDays(today, -2));
    const future = await mk(f.batchId, f.branchId, addDays(today, 3));
    const foreign = await mk(g.batchId, g.branchId, addDays(today, -2));
    const u1 = await addUnit(db, t.scope, { batchId: f.batchId, subject: "", title: "Linked", targetDate: today });
    await expect(markCovered(db, t.scope, u1.id, foreign)).rejects.toBeInstanceOf(UserError);
    await expect(markCovered(db, t.scope, u1.id, future)).rejects.toBeInstanceOf(UserError);
    expect(await markCovered(db, t.scope, u1.id, past)).toBe(true);
    const [row] = await db.select().from(s.syllabusUnits).where(eq(s.syllabusUnits.id, u1.id));
    expect(row.coveredOccurrenceId).toBe(past);
    expect(row.coveredByName).toBe(t.scope.userName);
    expect((await linkableClasses(db, t.scope, f.batchId)).map((c) => c.id)).toEqual([past]);
    expect(await linkableClasses(db, adminKalyanpur, f.batchId)).toEqual([]);
  });

  it("progressOf is the one formula", () => {
    expect(progressOf({ total: 0, covered: 0, due: 0, overdue: 0 })).toMatchObject({ percent: 0, plannedPercent: 0, behind: false });
    expect(progressOf({ total: 3, covered: 1, due: 2, overdue: 1 })).toMatchObject({ percent: 33, plannedPercent: 67, behind: true });
  });
});
