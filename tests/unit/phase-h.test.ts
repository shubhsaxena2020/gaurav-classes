/**
 * Phase H: leave, correction, certificate and complaint requests. Who may ask, who may decide, what approving changes (and what it leaves alone),
 * that a rejected or withdrawn request changes nothing, that every decision is audited and notified, and branch / batch isolation.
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
import { linkParent } from "@/server/parents";
import { issueStudentLogin } from "@/server/student-login";
import { attendancePercent, getSheet, saveSheet } from "@/server/attendance";
import { listEvents, listInbox, unreadCount } from "@/server/notifications";
import {
  correctableClasses,
  createCertificateRequest,
  createCorrectionRequest,
  createGrievance,
  createLeaveRequest,
  decideRequest,
  getCertificate,
  getStaffRequest,
  listApprovalQueue,
  listMyRequests,
  MAX_PENDING_PER_USER,
  pendingRequestCount,
  withdrawRequest,
  type Requester,
} from "@/server/requests";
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

async function teacher(name: string) {
  seq++;
  const [u] = await db.insert(s.users).values({ role: "teacher", name, phone: `96${String(10000000 + seq)}`, passwordHash: "x" }).returning();
  await db.insert(s.userBranches).values({ userId: u.id, branchId: DEMO_IDS.geeta });
  return u.id;
}

/**
 * A Geeta batch with a teacher and three students:
 *   a: own login + two parents (p1, p2)   b: own login   c: no login
 */
async function fixture() {
  seq++;
  const t = await teacher(`PH Teacher ${seq}`);
  const batch = await createBatch(db, adminGeeta, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: `PH Batch ${seq}`, timing: "", startDate: null, endDate: null, capacity: 50, teacherIds: [t] });
  const mk = async (tag: string) => {
    const st = await createStudent(db, adminGeeta, { branchId: DEMO_IDS.geeta, name: `PH${seq} ${tag}`, phone: `9${String(300000000 + seq * 100 + tag.charCodeAt(0))}`, guardianName: "G", guardianPhone: "", className: "10", school: "" });
    await enrolStudent(db, adminGeeta, { studentId: st.id, batchId: batch.id, joinedOn: addDays(today, -60) });
    return st.id;
  };
  const a = await mk("a");
  const b = await mk("b");
  const c = await mk("c");
  await issueStudentLogin(db, adminGeeta, a, "Secret@123");
  await issueStudentLogin(db, adminGeeta, b, "Secret@123");
  const p1 = (await linkParent(db, adminGeeta, a, { name: `PH Parent ${seq}-1`, phone: `93${String(10000000 + seq * 10 + 1)}`, password: "Secret@123" })).parentId;
  const p2 = (await linkParent(db, adminGeeta, a, { name: `PH Parent ${seq}-2`, phone: `93${String(10000000 + seq * 10 + 2)}`, password: "Secret@123" })).parentId;
  const userOf = async (studentId: string) => (await db.select({ u: s.students.userId }).from(s.students).where(eq(s.students.id, studentId)))[0].u!;
  const who = async (id: string, role: "student" | "parent"): Promise<Requester> => ({ id, name: `${role} ${id.slice(0, 4)}`, role });
  return { batchId: batch.id, teacher: t, a, b, c, p1, p2, userA: await userOf(a), userB: await userOf(b), studentA: await who(await userOf(a), "student"), studentB: await who(await userOf(b), "student"), parentA1: await who(p1, "parent"), parentA2: await who(p2, "parent") };
}
type F = Awaited<ReturnType<typeof fixture>>;

/** A past class (inserted directly: the schedule rules are phase B's business) and its saved sheet. */
async function klass(f: F, date: string, marks: { absent?: string[]; late?: string[]; leave?: string[]; medical?: string[] } = {}, startMin = 600, status: "scheduled" | "cancelled" = "scheduled") {
  const [o] = await db.insert(s.timetableOccurrences).values({ slotId: null, batchId: f.batchId, branchId: DEMO_IDS.geeta, date, startMin, endMin: startMin + 45, status }).returning();
  if (status === "cancelled") return { occurrenceId: o.id, sheetId: null as string | null };
  const r = await saveSheet(db, adminGeeta, f.batchId, date, { absentIds: marks.absent ?? [], lateIds: marks.late ?? [], leaveIds: marks.leave ?? [], medicalIds: marks.medical ?? [], occurrenceId: o.id });
  return { occurrenceId: o.id, sheetId: r.sheetId };
}

/** The student's attendance across every month in the summary table. */
async function totals(studentId: string) {
  const rows = await db.select().from(s.attendanceMonthly).where(eq(s.attendanceMonthly.studentId, studentId));
  const t = rows.reduce((x, r) => ({ classes: x.classes + r.classes, present: x.present + r.present, late: x.late + r.late, absent: x.absent + r.absent, leave: x.leave + r.leave, medical: x.medical + r.medical }), { classes: 0, present: 0, late: 0, absent: 0, leave: 0, medical: 0 });
  return { ...t, percent: attendancePercent(t.present, t.late, t.absent, t.leave, t.medical) };
}
const codeOn = async (sheetId: string, studentId: string) => (await db.select().from(s.attendanceExceptions).where(and(eq(s.attendanceExceptions.sheetId, sheetId), eq(s.attendanceExceptions.studentId, studentId))))[0]?.code ?? "present";
const auditOf = (entityId: string) => db.select().from(s.auditLog).where(eq(s.auditLog.entityId, entityId)).orderBy(s.auditLog.createdAt);
const row = async (id: string) => (await db.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, id)))[0];

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  adminKalyanpur = await scopeFor(DEMO_IDS.adminKalyanpur);
}, 120_000);

describe("who may ask", () => {
  it("a student asks for themselves; a parent only for their own linked child; staff cannot send requests", async () => {
    const f = await fixture();
    const g = await fixture(); // another family
    const ok = await createLeaveRequest(db, f.studentA, { from: today, to: today, kind: "leave", reason: "Family function" });
    expect((await row(ok.id)).studentId).toBe(f.a);
    // A student passing someone else's id is ignored: the request is about themselves.
    const sneaky = await createLeaveRequest(db, f.studentA, { childId: g.a, from: today, to: today, kind: "leave", reason: "Family function" });
    expect((await row(sneaky.id)).studentId).toBe(f.a);
    // A parent: own child works, another family's child is refused, and a missing child is asked for.
    const mine = await createLeaveRequest(db, f.parentA1, { childId: f.a, from: today, to: today, kind: "leave", reason: "Wedding" });
    expect((await row(mine.id)).studentId).toBe(f.a);
    await expect(createLeaveRequest(db, f.parentA1, { childId: g.a, from: today, to: today, kind: "leave", reason: "Wedding" })).rejects.toBeInstanceOf(AuthzError);
    await expect(createLeaveRequest(db, f.parentA1, { childId: g.b, from: today, to: today, kind: "leave", reason: "Wedding" })).rejects.toBeInstanceOf(AuthzError);
    await expect(createLeaveRequest(db, f.parentA1, { from: today, to: today, kind: "leave", reason: "Wedding" })).rejects.toBeInstanceOf(UserError);
    // The other tables are guarded the same way.
    await expect(createGrievance(db, f.parentA1, { childId: g.a, category: "fees", text: "Wrong amount charged" })).rejects.toBeInstanceOf(AuthzError);
    await expect(createCertificateRequest(db, f.parentA1, { childId: g.a, type: "bonafide" })).rejects.toBeInstanceOf(AuthzError);
    expect(await db.select().from(s.serviceRequests).where(eq(s.serviceRequests.studentId, g.a))).toHaveLength(0);
    // Staff are not families.
    await expect(createLeaveRequest(db, { id: f.teacher, name: "T", role: "teacher" }, { childId: f.a, from: today, to: today, kind: "leave", reason: "x y z" })).rejects.toBeInstanceOf(AuthzError);
    await expect(createLeaveRequest(db, { id: DEMO_IDS.adminGeeta, name: "A", role: "branch_admin" }, { childId: f.a, from: today, to: today, kind: "leave", reason: "x y z" })).rejects.toBeInstanceOf(AuthzError);
  });

  it("a parent of a deactivated or unlinked child is refused", async () => {
    const f = await fixture();
    await db.delete(s.parentLinks).where(and(eq(s.parentLinks.parentUserId, f.p2), eq(s.parentLinks.studentId, f.a)));
    await expect(createLeaveRequest(db, f.parentA2, { childId: f.a, from: today, to: today, kind: "leave", reason: "Wedding" })).rejects.toBeInstanceOf(AuthzError);
  });

  it("validates leave dates, kind and reason", async () => {
    const f = await fixture();
    const base = { from: today, to: today, kind: "leave", reason: "Fever since morning" };
    await expect(createLeaveRequest(db, f.studentA, { ...base, from: "2026-02-30" })).rejects.toThrow(/real dates/);
    await expect(createLeaveRequest(db, f.studentA, { ...base, from: addDays(today, 2), to: today })).rejects.toThrow(/cannot be before/);
    await expect(createLeaveRequest(db, f.studentA, { ...base, from: addDays(today, -31), to: today })).rejects.toThrow(/days back/);
    await expect(createLeaveRequest(db, f.studentA, { ...base, to: addDays(today, 40) })).rejects.toThrow(/at most 31 days/);
    await expect(createLeaveRequest(db, f.studentA, { ...base, kind: "holiday" })).rejects.toThrow(/leave or medical/);
    await expect(createLeaveRequest(db, f.studentA, { ...base, reason: "" })).rejects.toThrow(/reason/);
    await expect(createLeaveRequest(db, f.studentA, { ...base, reason: "x".repeat(501) })).rejects.toThrow(/too long/);
    const edge = await createLeaveRequest(db, f.studentA, { ...base, from: addDays(today, -30), to: addDays(today, 0) });
    expect(edge.id).toBeTruthy();
  });

  it("caps the open requests of one login", async () => {
    const f = await fixture();
    for (let i = 0; i < MAX_PENDING_PER_USER; i++) await createGrievance(db, f.studentB, { category: "other", text: `Complaint number ${i}` });
    await expect(createGrievance(db, f.studentB, { category: "other", text: "One more complaint" })).rejects.toThrow(/waiting/);
    // Withdrawing one makes room.
    const [first] = (await listMyRequests(db, f.userB, { size: 1 })).rows;
    await withdrawRequest(db, f.studentB, first.id);
    await expect(createGrievance(db, f.studentB, { category: "other", text: "One more complaint" })).resolves.toBeTruthy();
  });
});

describe("approved leave", () => {
  it("applies by rule: absent becomes leave, present and late stay, cancelled classes are skipped, the percentage and the summary follow", async () => {
    const f = await fixture();
    const d = (n: number) => addDays(today, n);
    // Past classes: a was absent on -3 and -2, present on -1, late on -4; b absent on -3 (not asking). A class on -3 was cancelled (no sheet, never counts).
    await klass(f, d(-4), { late: [f.a] });
    const c3 = await klass(f, d(-3), { absent: [f.a, f.b] });
    await klass(f, d(-3), {}, 900, "cancelled");
    const c2 = await klass(f, d(-2), { absent: [f.a] });
    const c1 = await klass(f, d(-1), {});
    const before = await totals(f.a);
    expect(before).toMatchObject({ classes: 4, absent: 2, late: 1, present: 1 });
    expect(before.percent).toBe(50);
    const bBefore = await totals(f.b);

    const req = await createLeaveRequest(db, f.studentA, { from: d(-4), to: d(2), kind: "medical", reason: "Dengue, doctor's advice", note: "Slip attached at the office" });
    // Pending changes nothing.
    expect(await totals(f.a)).toEqual(before);
    const out = await decideRequest(db, adminGeeta, req.id, { action: "approve", note: "Get well soon" });
    expect(out.status).toBe("approved");
    expect(out.result).toMatchObject({ changed: 2, keptPresent: 2, keptOther: 0, notHeld: 1, days: 7 });

    // Existing sheets: absent -> medical; present and late untouched.
    expect(await codeOn(c3.sheetId!, f.a)).toBe("medical");
    expect(await codeOn(c2.sheetId!, f.a)).toBe("medical");
    expect(await codeOn(c1.sheetId!, f.a)).toBe("present");
    // Someone else's absence is not touched.
    expect(await codeOn(c3.sheetId!, f.b)).toBe("absent");
    expect(await totals(f.b)).toEqual(bBefore);
    // The percentage by rule: 4 counted classes, none absent now, medical counts as attended.
    const after = await totals(f.a);
    expect(after).toMatchObject({ classes: 4, absent: 0, late: 1, medical: 2, present: 1 });
    expect(after.percent).toBe(100);
    // The summary equals a recomputation from the raw rows.
    const sheets = await db.select().from(s.attendanceSheets).where(eq(s.attendanceSheets.batchId, f.batchId));
    const exc = await db.select().from(s.attendanceExceptions).where(and(inArray(s.attendanceExceptions.sheetId, sheets.map((x) => x.id)), eq(s.attendanceExceptions.studentId, f.a)));
    expect(exc.filter((e) => e.code === "medical")).toHaveLength(2);
    expect(exc.filter((e) => e.code === "absent")).toHaveLength(0);
    // The decision is recorded.
    const r = await row(req.id);
    expect(r).toMatchObject({ status: "approved", decidedBy: adminGeeta.userId, decisionNote: "Get well soon" });
    expect(r.decidedAt).toBeTruthy();
  });

  it("pre-marks the days that have no sheet yet: the mark page starts the student as medical, a saved sheet is the truth", async () => {
    const f = await fixture();
    const req = await createLeaveRequest(db, f.parentA1, { childId: f.a, from: today, to: addDays(today, 2), kind: "medical", reason: "Surgery, three days rest" });
    await decideRequest(db, adminGeeta, req.id, { action: "approve" });
    const pre = await db.select().from(s.attendancePremarks).where(eq(s.attendancePremarks.requestId, req.id));
    expect(pre.map((p) => p.date).sort()).toEqual([today, addDays(today, 1), addDays(today, 2)]);
    expect(new Set(pre.map((p) => p.code))).toEqual(new Set(["medical"]));
    // Nothing is counted until a teacher saves a sheet.
    expect((await totals(f.a)).classes).toBe(0);
    const g = await getSheet(db, adminGeeta, f.batchId, today);
    expect(g.rows.find((r) => r.studentId === f.a)?.status).toBe("medical");
    expect(g.rows.find((r) => r.studentId === f.b)?.status).toBe("present");
    // The teacher saves what the page showed; the summary now counts it as excused.
    await saveSheet(db, adminGeeta, f.batchId, today, { absentIds: [], lateIds: [], medicalIds: [f.a] });
    expect(await totals(f.a)).toMatchObject({ classes: 1, medical: 1, percent: 100 });
    // If the teacher saves the student as present (they came after all), the saved sheet wins on the next read.
    await saveSheet(db, adminGeeta, f.batchId, today, { absentIds: [], lateIds: [] });
    expect((await getSheet(db, adminGeeta, f.batchId, today)).rows.find((r) => r.studentId === f.a)?.status).toBe("present");
    // A day outside the range is untouched.
    expect((await getSheet(db, adminGeeta, f.batchId, addDays(today, 3))).rows.find((r) => r.studentId === f.a)?.status).toBe("present");
  });

  it("a student with approved leave for the day cannot be saved as absent: the sheet records the leave, in whichever order it happens", async () => {
    const f = await fixture();
    const req = await createLeaveRequest(db, f.studentA, { from: today, to: today, kind: "medical", reason: "Doctor's appointment" });
    await decideRequest(db, adminGeeta, req.id, { action: "approve" });
    // A teacher whose page was opened before the approval saves the student as absent: the approved medical leave wins.
    const r = await saveSheet(db, adminGeeta, f.batchId, today, { absentIds: [f.a, f.b], lateIds: [] });
    expect(r).toMatchObject({ absent: 1, medical: 1 });
    expect(await totals(f.a)).toMatchObject({ classes: 1, absent: 0, medical: 1, percent: 100 });
    expect(await totals(f.b)).toMatchObject({ absent: 1, percent: 0 });
  });

  it("a class the teacher marked present stays present (the student was there); a late student stays late; existing leave stays", async () => {
    const f = await fixture();
    const present = await klass(f, addDays(today, -2), {});
    const late = await klass(f, addDays(today, -1), { late: [f.a] }, 600);
    const lv = await klass(f, addDays(today, -1), { leave: [f.a] }, 700);
    const req = await createLeaveRequest(db, f.studentA, { from: addDays(today, -2), to: addDays(today, -1), kind: "medical", reason: "Back-dated medical leave" });
    const out = await decideRequest(db, adminGeeta, req.id, { action: "approve" });
    expect(out.result).toMatchObject({ changed: 0, keptPresent: 2, keptOther: 1 });
    expect(await codeOn(present.sheetId!, f.a)).toBe("present");
    expect(await codeOn(late.sheetId!, f.a)).toBe("late");
    expect(await codeOn(lv.sheetId!, f.a)).toBe("leave");
  });

  it("leave covering only cancelled classes changes no counts and says so", async () => {
    const f = await fixture();
    await klass(f, addDays(today, -5), { absent: [f.a] });
    await klass(f, addDays(today, -2), {}, 600, "cancelled");
    const before = await totals(f.a);
    const req = await createLeaveRequest(db, f.studentA, { from: addDays(today, -2), to: addDays(today, -2), kind: "leave", reason: "Visiting relatives" });
    const out = await decideRequest(db, adminGeeta, req.id, { action: "approve" });
    expect(out.result).toMatchObject({ changed: 0, notHeld: 1 });
    expect(await totals(f.a)).toEqual(before);
  });

  it("two approved leaves over the same days are fine (later one wins the pre-mark, nothing doubles)", async () => {
    const f = await fixture();
    const r1 = await createLeaveRequest(db, f.studentA, { from: addDays(today, 1), to: addDays(today, 3), kind: "leave", reason: "Cousin's wedding" });
    const r2 = await createLeaveRequest(db, f.parentA1, { childId: f.a, from: addDays(today, 2), to: addDays(today, 4), kind: "medical", reason: "Doctor visit" });
    await decideRequest(db, adminGeeta, r1.id, { action: "approve" });
    await decideRequest(db, adminGeeta, r2.id, { action: "approve" });
    const pre = await db.select().from(s.attendancePremarks).where(eq(s.attendancePremarks.studentId, f.a));
    expect(pre).toHaveLength(4);
    expect(pre.find((p) => p.date === addDays(today, 1))?.code).toBe("leave");
    expect(pre.find((p) => p.date === addDays(today, 3))?.code).toBe("medical");
  });
});

describe("rejected and withdrawn requests change nothing", () => {
  it("reject needs a note, leaves attendance exactly as it was, and is audited", async () => {
    const f = await fixture();
    const c = await klass(f, addDays(today, -2), { absent: [f.a] });
    const before = await totals(f.a);
    const req = await createLeaveRequest(db, f.studentA, { from: addDays(today, -2), to: addDays(today, 1), kind: "leave", reason: "Trip with friends" });
    await expect(decideRequest(db, adminGeeta, req.id, { action: "reject" })).rejects.toThrow(/note/);
    expect((await row(req.id)).status).toBe("pending");
    const out = await decideRequest(db, adminGeeta, req.id, { action: "reject", note: "Exams are close, please attend" });
    expect(out.status).toBe("rejected");
    expect(await totals(f.a)).toEqual(before);
    expect(await codeOn(c.sheetId!, f.a)).toBe("absent");
    expect(await db.select().from(s.attendancePremarks).where(eq(s.attendancePremarks.requestId, req.id))).toHaveLength(0);
    const log = await auditOf(req.id);
    expect(log.map((l) => l.action)).toEqual(["service.create", "service.reject"]);
    expect(log[1]).toMatchObject({ userId: adminGeeta.userId, branchId: DEMO_IDS.geeta });
    // The audit trail carries ids and counts, never the reason text or names.
    expect(JSON.stringify(log.map((l) => l.details))).not.toContain("Trip with friends");
    // A decided request cannot be decided again, withdrawn, or revived.
    await expect(decideRequest(db, adminGeeta, req.id, { action: "approve" })).rejects.toThrow(/already decided/);
    await expect(withdrawRequest(db, f.studentA, req.id)).rejects.toThrow(/still waiting/);
  });

  it("withdraw: only the requester, only while pending; a withdrawn request cannot be approved and changes nothing", async () => {
    const f = await fixture();
    const c = await klass(f, addDays(today, -1), { absent: [f.a] });
    const req = await createLeaveRequest(db, f.studentA, { from: addDays(today, -1), to: addDays(today, -1), kind: "medical", reason: "Fever and cough" });
    await expect(withdrawRequest(db, f.studentB, req.id)).rejects.toBeInstanceOf(UserError); // someone else's
    await expect(withdrawRequest(db, f.parentA1, req.id)).rejects.toBeInstanceOf(UserError); // the parent did not make it
    await withdrawRequest(db, f.studentA, req.id);
    expect((await row(req.id)).status).toBe("withdrawn");
    await expect(decideRequest(db, adminGeeta, req.id, { action: "approve" })).rejects.toThrow(/already decided or withdrawn/);
    expect(await codeOn(c.sheetId!, f.a)).toBe("absent");
    expect(await db.select().from(s.attendancePremarks).where(eq(s.attendancePremarks.studentId, f.a))).toHaveLength(0);
    expect((await auditOf(req.id)).map((l) => l.action)).toEqual(["service.create", "service.withdraw"]);
  });

  it("two decisions in a row: the second is refused and nothing is applied twice", async () => {
    const f = await fixture();
    await klass(f, addDays(today, -1), { absent: [f.a] });
    const req = await createLeaveRequest(db, f.studentA, { from: addDays(today, -1), to: addDays(today, -1), kind: "leave", reason: "Family matter" });
    await decideRequest(db, adminGeeta, req.id, { action: "approve" });
    await expect(decideRequest(db, owner, req.id, { action: "reject", note: "Changed my mind" })).rejects.toThrow(/already decided/);
    expect((await row(req.id)).status).toBe("approved");
    expect((await auditOf(req.id)).filter((l) => l.action.startsWith("service.") && l.action !== "service.create")).toHaveLength(1);
  });
});

describe("attendance corrections", () => {
  it("offers the marked classes of the last 30 days with the mark they hold now", async () => {
    const f = await fixture();
    await klass(f, addDays(today, -3), { absent: [f.a] });
    await klass(f, addDays(today, -40), { absent: [f.a] });
    const ctx = { studentId: f.a, branchId: DEMO_IDS.geeta, name: "x", phone: "", batchIds: [f.batchId] };
    const list = await correctableClasses(db, ctx);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ date: addDays(today, -3), current: "absent" });
  });

  it("approval changes exactly that one mark and rebuilds the summary; others and other days are untouched", async () => {
    const f = await fixture();
    const c1 = await klass(f, addDays(today, -3), { absent: [f.a, f.b] });
    const c2 = await klass(f, addDays(today, -2), { absent: [f.a] });
    const bBefore = await totals(f.b);
    expect((await totals(f.a)).percent).toBe(0);
    const req = await createCorrectionRequest(db, f.studentA, { sheetId: c1.sheetId!, to: "present", reason: "I was in class, the bus was early" });
    expect((await row(req.id)).fromCode).toBe("absent");
    const out = await decideRequest(db, adminGeeta, req.id, { action: "approve", note: "Checked with the CCTV" });
    expect(out.result).toMatchObject({ from: "absent", to: "present" });
    expect(await codeOn(c1.sheetId!, f.a)).toBe("present");
    expect(await codeOn(c1.sheetId!, f.b)).toBe("absent");
    expect(await codeOn(c2.sheetId!, f.a)).toBe("absent");
    expect(await totals(f.a)).toMatchObject({ classes: 2, absent: 1, present: 1, percent: 50 });
    expect(await totals(f.b)).toEqual(bBefore);
    // Corrections can go to leave / medical / late too.
    const req2 = await createCorrectionRequest(db, f.parentA1, { childId: f.a, sheetId: c2.sheetId!, to: "medical", reason: "He had a fever that day" });
    await decideRequest(db, adminGeeta, req2.id, { action: "approve" });
    expect(await codeOn(c2.sheetId!, f.a)).toBe("medical");
    expect(await totals(f.a)).toMatchObject({ absent: 0, medical: 1, percent: 100 });
  });

  it("reject changes nothing; refuses no-ops, duplicates, old classes and classes of another student's batch", async () => {
    const f = await fixture();
    const g = await fixture();
    const c1 = await klass(f, addDays(today, -3), { absent: [f.a] });
    const old = await klass(f, addDays(today, -45), { absent: [f.a] });
    const other = await klass(g, addDays(today, -3), { absent: [g.a] });
    await expect(createCorrectionRequest(db, f.studentA, { sheetId: c1.sheetId!, to: "absent", reason: "Already absent" })).rejects.toThrow(/already marked/);
    await expect(createCorrectionRequest(db, f.studentA, { sheetId: old.sheetId!, to: "present", reason: "Long ago, I was there" })).rejects.toThrow(/last 30 days/);
    await expect(createCorrectionRequest(db, f.studentA, { sheetId: other.sheetId!, to: "present", reason: "Not even my class" })).rejects.toThrow(/last 30 days/);
    await expect(createCorrectionRequest(db, f.studentA, { sheetId: c1.sheetId!, to: "bogus", reason: "Some reason here" })).rejects.toThrow(/mark you are asking/);
    const req = await createCorrectionRequest(db, f.studentA, { sheetId: c1.sheetId!, to: "late", reason: "I was late, not absent" });
    await expect(createCorrectionRequest(db, f.parentA1, { childId: f.a, sheetId: c1.sheetId!, to: "present", reason: "Second ask by parent" })).rejects.toThrow(/already have a waiting/);
    const before = await totals(f.a);
    await decideRequest(db, adminGeeta, req.id, { action: "reject", note: "Register says absent" });
    expect(await codeOn(c1.sheetId!, f.a)).toBe("absent");
    expect(await totals(f.a)).toEqual(before);
    // After the decision the student may ask again.
    await expect(createCorrectionRequest(db, f.studentA, { sheetId: c1.sheetId!, to: "present", reason: "I have a photo as proof" })).resolves.toBeTruthy();
  });

  it("a teacher can approve a recent correction for their own batch, but not one older than the 7-day edit window", async () => {
    const f = await fixture();
    const t = await scopeFor(f.teacher);
    const recent = await klass(f, addDays(today, -3), { absent: [f.a] });
    const older = await klass(f, addDays(today, -12), { absent: [f.a] });
    const r1 = await createCorrectionRequest(db, f.studentA, { sheetId: recent.sheetId!, to: "present", reason: "I was present that day" });
    const r2 = await createCorrectionRequest(db, f.studentA, { sheetId: older.sheetId!, to: "present", reason: "I was present that day too" });
    await decideRequest(db, t, r1.id, { action: "approve" });
    expect(await codeOn(recent.sheetId!, f.a)).toBe("present");
    await expect(decideRequest(db, t, r2.id, { action: "approve" })).rejects.toBeInstanceOf(AuthzError);
    // The refused approval rolled back completely: still pending, still absent, no decision recorded.
    expect(await row(r2.id)).toMatchObject({ status: "pending", decidedBy: null });
    expect(await codeOn(older.sheetId!, f.a)).toBe("absent");
    // An admin has no such limit.
    await decideRequest(db, adminGeeta, r2.id, { action: "approve" });
    expect(await codeOn(older.sheetId!, f.a)).toBe("present");
  });
});

describe("certificates and complaints", () => {
  it("a certificate is requested, issued with a frozen snapshot, and visible only to the requester and the branch's admins", async () => {
    const f = await fixture();
    await klass(f, addDays(today, -2), { absent: [f.a] });
    await klass(f, addDays(today, -1), {});
    const req = await createCertificateRequest(db, f.parentA1, { childId: f.a, type: "attendance", purpose: "Scholarship form" });
    expect(await getCertificate(db, { id: f.p1, role: "parent" }, req.id)).toBeNull(); // not issued yet
    await expect(decideRequest(db, adminGeeta, req.id, { action: "reject" })).rejects.toThrow(/note/);
    await decideRequest(db, adminGeeta, req.id, { action: "approve" });
    const cert = await getCertificate(db, { id: f.p1, role: "parent" }, req.id);
    expect(cert?.data).toMatchObject({ type: "attendance", branchName: "Geeta Nagar", attendance: { classes: 2, attended: 1, percent: 50 } });
    expect(cert?.data.studentName).toContain("PH");
    expect(cert?.no).toBe(req.id.slice(0, 8).toUpperCase());
    // The snapshot does not move when attendance changes later.
    await klass(f, addDays(today, -4), {});
    expect((await getCertificate(db, { id: f.p1, role: "parent" }, req.id))?.data.attendance?.classes).toBe(2);
    // Others cannot read it: another parent, a student of another family, other branch's admin, a teacher.
    expect(await getCertificate(db, { id: f.p2, role: "parent" }, req.id)).toBeNull();
    expect(await getCertificate(db, { id: f.userB, role: "student" }, req.id)).toBeNull();
    expect(await getCertificate(db, { id: adminKalyanpur.userId, role: "branch_admin", scope: adminKalyanpur }, req.id)).toBeNull();
    expect(await getCertificate(db, { id: f.teacher, role: "teacher", scope: await scopeFor(f.teacher) }, req.id)).toBeNull();
    expect((await getCertificate(db, { id: adminGeeta.userId, role: "branch_admin", scope: adminGeeta }, req.id))?.no).toBeTruthy();
    expect((await getCertificate(db, { id: owner.userId, role: "super_admin", scope: owner }, req.id))?.no).toBeTruthy();
  });

  it("bonafide and fee-paid certificates carry what they state; a rejected one is never readable", async () => {
    const f = await fixture();
    const b = await createCertificateRequest(db, f.studentA, { type: "bonafide" });
    const fee = await createCertificateRequest(db, f.studentA, { type: "fee_paid", purpose: "Income tax" });
    const no = await createCertificateRequest(db, f.studentA, { type: "bonafide" });
    await decideRequest(db, adminGeeta, b.id, { action: "approve" });
    await decideRequest(db, adminGeeta, fee.id, { action: "approve" });
    await decideRequest(db, adminGeeta, no.id, { action: "reject", note: "Fees pending" });
    const cb = await getCertificate(db, f.studentA, b.id);
    expect(cb?.data.batches).toHaveLength(1);
    expect(cb?.data.className).toBe("10");
    expect((await getCertificate(db, f.studentA, fee.id))?.data.fees).toEqual({ totalPaise: 0, paidPaise: 0, balancePaise: 0 });
    expect(await getCertificate(db, f.studentA, no.id)).toBeNull();
    await expect(createCertificateRequest(db, f.studentA, { type: "passport" })).rejects.toThrow(/Choose a certificate/);
  });

  it("a complaint is answered and closed by an admin only; the reply is visible to the family", async () => {
    const f = await fixture();
    const req = await createGrievance(db, f.parentA1, { childId: f.a, category: "fees", text: "The receipt shows a wrong amount for November" });
    const t = await scopeFor(f.teacher);
    // The teacher never sees it.
    expect(await getStaffRequest(db, t, req.id)).toBeNull();
    await expect(decideRequest(db, t, req.id, { action: "close", note: "We will look into it" })).rejects.toThrow(/not found/);
    await expect(decideRequest(db, adminGeeta, req.id, { action: "approve" })).rejects.toThrow(/answered and closed/);
    await expect(decideRequest(db, adminGeeta, req.id, { action: "close" })).rejects.toThrow(/note/);
    await decideRequest(db, adminGeeta, req.id, { action: "close", note: "Corrected the receipt; sorry for the mix-up." });
    const [mine] = (await listMyRequests(db, f.p1)).rows;
    expect(mine).toMatchObject({ id: req.id, status: "closed", decisionNote: "Corrected the receipt; sorry for the mix-up.", kind: "grievance" });
    expect(mine.decidedByName).toBe(adminGeeta.userName);
    await expect(createGrievance(db, f.studentA, { category: "nope", text: "Some complaint here" })).rejects.toThrow(/category/);
    await expect(createGrievance(db, f.studentA, { category: "fees", text: "hi" })).rejects.toThrow(/complaint/);
  });
});

describe("the approval inbox: who sees and decides what", () => {
  it("branch admins see only their branch, the owner sees all, teachers see leave and corrections for their own batches only", async () => {
    const f = await fixture();
    const g = await fixture();
    const t = await scopeFor(f.teacher);
    const tOther = await scopeFor(g.teacher);
    const c = await klass(f, addDays(today, -2), { absent: [f.a] });
    const leave = await createLeaveRequest(db, f.studentA, { from: today, to: today, kind: "leave", reason: "Family function" });
    const corr = await createCorrectionRequest(db, f.studentA, { sheetId: c.sheetId!, to: "late", reason: "I came ten minutes late" });
    const cert = await createCertificateRequest(db, f.studentA, { type: "bonafide" });
    const ids = async (sc: Scope) => {
      const out: string[] = [];
      let cursor: string | null = null;
      do {
        const p: Awaited<ReturnType<typeof listApprovalQueue>> = await listApprovalQueue(db, sc, { status: "all", cursor, size: 50 });
        out.push(...p.rows.map((r) => r.id));
        cursor = p.next;
      } while (cursor);
      return out;
    };
    const mine = [leave.id, corr.id, cert.id];
    expect((await ids(adminGeeta)).filter((i) => mine.includes(i)).sort()).toEqual([...mine].sort());
    expect((await ids(owner)).filter((i) => mine.includes(i)).sort()).toEqual([...mine].sort());
    expect((await ids(t)).filter((i) => mine.includes(i)).sort()).toEqual([leave.id, corr.id].sort());
    expect((await ids(tOther)).filter((i) => mine.includes(i))).toEqual([]);
    expect(await ids(adminKalyanpur)).toEqual([]);
    for (const id of mine) {
      expect(await getStaffRequest(db, adminKalyanpur, id)).toBeNull();
      await expect(decideRequest(db, adminKalyanpur, id, { action: "approve" })).rejects.toThrow(/not found/);
    }
    expect(await getStaffRequest(db, tOther, leave.id)).toBeNull();
    await expect(decideRequest(db, tOther, leave.id, { action: "approve" })).rejects.toThrow(/not found/);
    await expect(decideRequest(db, t, cert.id, { action: "approve" })).rejects.toThrow(/not found/);
    // Students and parents have no inbox at all.
    await expect(decideRequest(db, await scopeFor(f.userA), leave.id, { action: "approve" })).rejects.toBeInstanceOf(AuthzError);
    await expect(decideRequest(db, await scopeFor(f.p1), leave.id, { action: "approve" })).rejects.toBeInstanceOf(AuthzError);
    expect((await listApprovalQueue(db, await scopeFor(f.userA))).rows).toEqual([]);
    // Nothing above changed anything.
    for (const id of mine) expect((await row(id)).status).toBe("pending");
    // The badge counts what the caller can decide.
    expect(await pendingRequestCount(db, adminKalyanpur)).toBe(0);
    expect(await pendingRequestCount(db, tOther)).toBe(0);
    expect(await pendingRequestCount(db, t)).toBeGreaterThanOrEqual(2);
  });

  it("filters by kind and status, pending first-in-first-out and decided newest first, with a stable cursor", async () => {
    const f = await fixture();
    const made: string[] = [];
    for (let i = 0; i < 5; i++) made.push((await createGrievance(db, f.studentB, { category: "other", text: `Cursor complaint ${i}` })).id);
    const first: string[] = [];
    let cursor: string | null = null;
    do {
      const p: Awaited<ReturnType<typeof listApprovalQueue>> = await listApprovalQueue(db, adminGeeta, { status: "pending", kind: "grievance", cursor, size: 2 });
      first.push(...p.rows.filter((r) => made.includes(r.id)).map((r) => r.id));
      cursor = p.next;
    } while (cursor);
    expect(first).toEqual(made);
    await decideRequest(db, adminGeeta, made[0], { action: "close", note: "Done and dusted" });
    const decided = await listApprovalQueue(db, adminGeeta, { status: "decided", kind: "grievance", size: 50 });
    expect(decided.rows.map((r) => r.id)).toContain(made[0]);
    expect((await listApprovalQueue(db, adminGeeta, { status: "pending", kind: "grievance", size: 50 })).rows.map((r) => r.id)).not.toContain(made[0]);
    expect((await listApprovalQueue(db, adminGeeta, { status: "pending", kind: "leave", size: 50 })).rows.filter((r) => made.includes(r.id))).toEqual([]);
  });

  it("a tampered cursor just shows page one", async () => {
    const p = await listApprovalQueue(db, adminGeeta, { cursor: "not-a-cursor" });
    expect(Array.isArray(p.rows)).toBe(true);
  });
});

describe("notifications", () => {
  it("a new request tells the batch's teacher and the branch's admins and the owner (not the requester, not another branch); it is not a 'sent notice'", async () => {
    const f = await fixture();
    const req = await createLeaveRequest(db, f.parentA1, { childId: f.a, from: today, to: addDays(today, 1), kind: "leave", reason: "Family function" });
    const [ev] = await db.select().from(s.notificationEvents).where(and(eq(s.notificationEvents.kind, "request_new"), eq(s.notificationEvents.branchId, DEMO_IDS.geeta))).orderBy(sql`created_at desc`).limit(1);
    expect(ev.title).toContain("Leave request");
    const rec = await db.select().from(s.notificationRecipients).where(eq(s.notificationRecipients.eventId, ev.id));
    const byUser = new Map(rec.map((r) => [r.userId, r.role]));
    expect(byUser.get(f.teacher)).toBe("teacher");
    expect(byUser.get(DEMO_IDS.adminGeeta)).toBe("admin");
    expect(byUser.get(DEMO_IDS.owner)).toBe("admin");
    expect(byUser.has(DEMO_IDS.adminKalyanpur)).toBe(false);
    expect(byUser.has(f.p1)).toBe(false);
    expect(byUser.has(f.userA)).toBe(false);
    // Reading it from each approver's inbox.
    expect((await listInbox(db, DEMO_IDS.adminGeeta)).rows.some((r) => r.id === rec.find((x) => x.userId === DEMO_IDS.adminGeeta)!.id && r.kind === "request_new")).toBe(true);
    expect(await unreadCount(db, f.teacher)).toBeGreaterThanOrEqual(1);
    // Sent notices (the staff WhatsApp list) never shows request events.
    expect((await listEvents(db, owner, { size: 50 })).rows.some((e) => e.kind === "request_new" || e.kind === "request_decided")).toBe(false);
    // A complaint is for admins only: no teacher row.
    await createGrievance(db, f.studentA, { category: "teaching", text: "Notes come very late each week" });
    const [ev2] = await db.select().from(s.notificationEvents).where(eq(s.notificationEvents.kind, "request_new")).orderBy(sql`created_at desc`).limit(1);
    const rec2 = await db.select().from(s.notificationRecipients).where(eq(s.notificationRecipients.eventId, ev2.id));
    expect(rec2.some((r) => r.role === "teacher")).toBe(false);
    expect(rec2.some((r) => r.userId === DEMO_IDS.adminGeeta)).toBe(true);
    expect(JSON.stringify(ev2)).not.toContain("Notes come very late");
    void req;
  });

  it("a decision tells the requester only, labelled with the child; the other parent and the other child are not told", async () => {
    const f = await fixture();
    const req = await createLeaveRequest(db, f.parentA1, { childId: f.a, from: today, to: today, kind: "medical", reason: "Cold and fever" });
    expect(await unreadCount(db, f.p1)).toBe(0);
    await decideRequest(db, adminGeeta, req.id, { action: "approve", note: "Rest well" });
    expect(await unreadCount(db, f.p1, f.a)).toBe(1);
    expect(await unreadCount(db, f.p1, f.b)).toBe(0);
    expect(await unreadCount(db, f.p2)).toBe(0);
    expect(await unreadCount(db, f.userA)).toBe(0);
    const inbox = await listInbox(db, f.p1);
    expect(inbox.rows[0]).toMatchObject({ kind: "request_decided", title: "Leave request approved" });
    expect(inbox.rows[0].body).toContain("Rest well");
    expect(inbox.rows[0].studentName).toContain("PH");
    // A student's own request is answered into the student's own inbox.
    const mine = await createGrievance(db, f.studentB, { category: "facilities", text: "The fan in room 2 does not work" });
    await decideRequest(db, adminGeeta, mine.id, { action: "close", note: "Fan replaced today" });
    expect((await listInbox(db, f.userB)).rows[0]).toMatchObject({ kind: "request_decided", title: "Complaint request answered" });
  });
});

describe("routes", () => {
  it("students and parents reach /requests, staff reach /approvals, nobody reaches the other's page; admins now have an inbox", () => {
    for (const role of ["student", "parent"] as const) {
      expect(canAccessPath(role, "/requests")).toBe(true);
      expect(canAccessPath(role, "/approvals")).toBe(false);
    }
    for (const role of ["super_admin", "branch_admin", "teacher"] as const) {
      expect(canAccessPath(role, "/approvals")).toBe(true);
      expect(canAccessPath(role, "/requests")).toBe(false);
      expect(canAccessPath(role, "/inbox")).toBe(true);
    }
  });
});
