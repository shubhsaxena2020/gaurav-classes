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
import { listInbox, markRead, unreadCount } from "@/server/notifications";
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
  db = await createTestDb(true);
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
