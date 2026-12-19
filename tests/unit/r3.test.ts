/** R3: notices board, contacts, calendar, fee statement, progress, remarks, homework, wins, documents. Every new read and write is checked against the wrong person. */
import { beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS } from "@/db/seed";
import * as s from "@/db/schema";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { parentChildren, studentContext, studentContextById, viewerContext, type StudentContext } from "@/server/access";
import { staffStudent, searchStaffStudents } from "@/server/student-access";
import { noticeBoard, announcementsFor, createAnnouncement } from "@/server/announcements";
import { addKeyContact, familyContacts, removeKeyContact, saveBranchContact, staffContacts } from "@/server/contacts";
import { familyCalendar, familyWeek, monthBounds, staffCalendar, staffWeek, weekStart } from "@/server/calendar";
import { familyReceipt, studentStatement, familyScopeOf } from "@/server/ledger";
import { studentProgress } from "@/server/progress";
import { addRemark, familyRemarks, listRemarks, removeRemark } from "@/server/remarks";
import { createHomework, familyHomework, listStaffHomework, pendingStudents, removeHomework, setHomeworkDone } from "@/server/homework";
import { familyWins, postWin, removeWin, staffWins } from "@/server/wins";
import { documentLink, familyDocuments, removeFamilyDocument, setDocumentStatus, staffDocuments, uploadDocument } from "@/server/documents";
import { addDays, todayIST } from "@/lib/money";
import { AuthzError, UserError } from "@/lib/errors";

let db: DB;
const today = todayIST();
const scopeFor = async (id: string): Promise<Scope> => makeScope((await loadAuthedUser(db, id))!);
let stu: StudentContext; // Demo Student: Geeta Nagar, Class 10 Morning
let stu2: StudentContext; // Demo Student Two: Kalyanpur
let owner: Scope, gnAdmin: Scope, kpAdmin: Scope, math: Scope, physics: Scope, commerce: Scope;

beforeAll(async () => {
  db = await createTestDb("multi");
  stu = (await studentContext(db, DEMO_IDS.student))!;
  stu2 = (await studentContext(db, DEMO_IDS.student2))!;
  [owner, gnAdmin, kpAdmin, math, physics, commerce] = await Promise.all([DEMO_IDS.owner, DEMO_IDS.adminGeeta, DEMO_IDS.adminKalyanpur, DEMO_IDS.teacherMath, DEMO_IDS.teacherPhysics, DEMO_IDS.teacherCommerce].map(scopeFor));
});

describe("notice board", () => {
  it("shows only notices meant for this student, supports search, archive and keyset paging", async () => {
    const mk = (v: Partial<typeof s.announcements.$inferInsert>) => db.insert(s.announcements).values({ title: "x", body: "y", createdBy: DEMO_IDS.owner, createdByName: "O", ...v }).returning();
    const [here] = await mk({ title: "R3 Holiday notice zebra", body: "school closed", branchId: DEMO_IDS.geeta, category: "holiday" });
    const [elsewhere] = await mk({ title: "R3 other branch zebra", branchId: DEMO_IDS.kalyanpur });
    const [forParents] = await mk({ title: "R3 parents only zebra", forStudents: false });
    const [old] = await mk({ title: "R3 old zebra", branchId: DEMO_IDS.geeta, expiresAt: new Date(Date.now() - 86_400_000) });
    const [removed] = await mk({ title: "R3 removed zebra", deletedAt: new Date() });
    const me = { userId: DEMO_IDS.student, role: "student" as const };
    const cur = await noticeBoard(db, stu, me, { q: "zebra" });
    const titles = cur.rows.map((r) => r.id);
    expect(titles).toContain(here.id);
    for (const hidden of [elsewhere, forParents, old, removed]) expect(titles).not.toContain(hidden.id);
    const arch = await noticeBoard(db, stu, me, { q: "zebra", archive: true });
    expect(arch.rows.map((r) => r.id)).toEqual([old.id]);
    expect((await noticeBoard(db, stu, me, { q: "zebra", category: "exam" })).rows).toEqual([]);
    // a parent notice is visible to the parent login of the same child and not to the other branch's student
    const par = (await parentChildren(db, DEMO_IDS.parent))[0];
    const pctx = (await viewerContext(db, { id: DEMO_IDS.parent, role: "parent" }, par.studentId))!;
    expect((await noticeBoard(db, pctx, { userId: DEMO_IDS.parent, role: "parent" }, { q: "zebra" })).rows.map((r) => r.id)).toContain(forParents.id);
    expect((await noticeBoard(db, stu2, { userId: DEMO_IDS.student2, role: "student" }, { q: "zebra" })).rows.map((r) => r.id)).not.toContain(here.id);
    // keyset paging: page size 1 walks every visible notice once, with no repeats
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 100; i++) {
      const p = await noticeBoard(db, stu, me, { size: 1, cursor });
      seen.push(...p.rows.map((r) => r.id));
      if (!p.next) break;
      cursor = p.next;
    }
    expect(new Set(seen).size).toBe(seen.length);
    const full = await noticeBoard(db, stu, me, { size: 50 });
    expect(seen.sort()).toEqual(full.rows.map((r) => r.id).sort());
    // the home-screen function agrees on visibility
    const home = await announcementsFor(db, stu, 50, { role: "student" });
    expect(home.map((r) => r.id)).not.toContain(old.id);
  });

  it("a tampered cursor just shows the first page", async () => {
    const p = await noticeBoard(db, stu, { userId: DEMO_IDS.student, role: "student" }, { cursor: "not-a-cursor" });
    expect(p.rows.length).toBeGreaterThan(0);
  });

  it("staff search narrows the staff list", async () => {
    await createAnnouncement(db, gnAdmin, { target: "branch", branchId: DEMO_IDS.geeta, title: "R3 quokka search", body: "details here" });
    const { listStaffAnnouncements } = await import("@/server/announcements");
    expect((await listStaffAnnouncements(db, gnAdmin, { q: "quokka" })).map((r) => r.title)).toContain("R3 quokka search");
    expect(await listStaffAnnouncements(db, gnAdmin, { q: "nomatchxyz" })).toEqual([]);
  });
});

describe("contacts", () => {
  it("only an admin of the branch edits its card; teachers and the other branch's admin are refused", async () => {
    const input = { branchId: DEMO_IDS.geeta, officePhone: "9876543210", whatsapp: "9876543211", email: "gn@example.com", timings: "Mon to Sat 9-7", mapUrl: "https://maps.example.com/gn" };
    await saveBranchContact(db, gnAdmin, input);
    await expect(saveBranchContact(db, kpAdmin, input)).rejects.toBeInstanceOf(AuthzError);
    await expect(saveBranchContact(db, math, input)).rejects.toBeInstanceOf(AuthzError);
    await expect(saveBranchContact(db, makeScope({ id: DEMO_IDS.student, name: "x", role: "student", branchIds: [DEMO_IDS.geeta] }), input)).rejects.toBeInstanceOf(AuthzError);
    await expect(saveBranchContact(db, gnAdmin, { ...input, officePhone: "123" })).rejects.toBeInstanceOf(UserError);
    await expect(saveBranchContact(db, gnAdmin, { ...input, mapUrl: "javascript:alert(1)" })).rejects.toBeInstanceOf(UserError);
    await expect(saveBranchContact(db, gnAdmin, { ...input, email: "nope" })).rejects.toBeInstanceOf(UserError);
  });
  it("people are added and removed only inside the admin's branch", async () => {
    await addKeyContact(db, gnAdmin, { branchId: DEMO_IDS.geeta, role: "Front desk", name: "Asha", phone: "9811111111" });
    await expect(addKeyContact(db, gnAdmin, { branchId: DEMO_IDS.kalyanpur, role: "Front desk", name: "X", phone: "" })).rejects.toBeInstanceOf(AuthzError);
    const card = (await staffContacts(db, gnAdmin))[0];
    expect(card.branchId).toBe(DEMO_IDS.geeta);
    expect(card.officePhone).toBe("9876543210");
    const person = card.people.find((p) => p.name === "Asha")!;
    await expect(removeKeyContact(db, kpAdmin, person.id)).rejects.toBeInstanceOf(AuthzError);
    await removeKeyContact(db, gnAdmin, person.id);
    expect((await staffContacts(db, gnAdmin))[0].people.find((p) => p.name === "Asha")).toBeUndefined();
  });
  it("staff and family lists are scoped to their branches", async () => {
    expect((await staffContacts(db, gnAdmin)).map((c) => c.branchId)).toEqual([DEMO_IDS.geeta]);
    expect((await staffContacts(db, owner)).length).toBeGreaterThanOrEqual(3);
    expect((await familyContacts(db, stu.branchId)).map((c) => c.branchId)).toEqual([DEMO_IDS.geeta]);
  });
});

describe("calendar and week timetable", () => {
  it("a family sees only its own batches' classes; staff counts are scoped", async () => {
    const month = today.slice(0, 7);
    const mine = await familyCalendar(db, stu, "student", month);
    const theirs = await familyCalendar(db, stu2, "student", month);
    expect(mine.filter((e) => e.kind === "class").length).toBeGreaterThan(0);
    expect(mine.filter((e) => e.kind === "class").map((e) => e.detail).join("|")).not.toBe(theirs.filter((e) => e.kind === "class").map((e) => e.detail).join("|"));
    const gn = await staffCalendar(db, gnAdmin, month);
    const kp = await staffCalendar(db, kpAdmin, month);
    const all = await staffCalendar(db, owner, month);
    const sum = (r: typeof gn) => r.days.reduce((a, d) => a + d.classes, 0);
    expect(sum(gn)).toBeGreaterThan(0);
    expect(sum(gn) + sum(kp)).toBeLessThanOrEqual(sum(all));
    const tm = await staffCalendar(db, commerce, month);
    expect(sum(tm)).toBeLessThan(sum(gn) + sum(all));
    const nobody = makeScope({ id: DEMO_IDS.student, name: "x", role: "student", branchIds: [DEMO_IDS.geeta] });
    expect(await staffCalendar(db, nobody, month)).toEqual({ days: [], events: [] });
  });
  it("the week grid keeps cancelled classes and never crosses scope", async () => {
    const monday = weekStart(today);
    expect(new Date(`${monday}T00:00:00Z`).getUTCDay()).toBe(1);
    const mine = await familyWeek(db, stu, monday);
    const ids = new Set(stu.batchIds);
    for (const o of mine) expect(ids.has(o.batchId)).toBe(true);
    const gn = await staffWeek(db, gnAdmin, monday);
    for (const o of gn) expect(o.branchId).toBe(DEMO_IDS.geeta);
    const t = await staffWeek(db, commerce, monday);
    for (const o of t) expect(o.batchId).toBe(DEMO_IDS.batchKpCommerce12);
    expect(monthBounds("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
  });
});

describe("fee statement", () => {
  it("is bound to the student and the branch scope", async () => {
    const own = (await studentStatement(db, familyScopeOf(stu, DEMO_IDS.student), stu.studentId))!;
    expect(own.studentId).toBe(stu.studentId);
    expect(own.lines.length).toBeGreaterThan(0);
    const last = own.lines[own.lines.length - 1];
    expect(last.balancePaise).toBe(own.totals.balancePaise);
    expect(own.totals.balancePaise).toBe(own.totals.chargedPaise - own.totals.paidPaise + own.totals.refundedPaise);
    // another student of another branch: not visible to this family scope, nor to the wrong branch admin
    expect(await studentStatement(db, familyScopeOf(stu, DEMO_IDS.student), stu2.studentId)).toBeNull();
    expect(await studentStatement(db, kpAdmin, stu.studentId)).toBeNull();
    expect(await studentStatement(db, gnAdmin, stu.studentId)).not.toBeNull();
    expect(await studentStatement(db, owner, stu2.studentId)).not.toBeNull();
    expect(await studentStatement(db, gnAdmin, "not-a-uuid")).toBeNull();
  });
  it("a receipt opens only for the student it belongs to", async () => {
    const withPay = await db.select({ id: s.payments.id, studentId: s.payments.studentId }).from(s.payments).limit(50);
    const mine = withPay.find((p) => p.studentId === stu.studentId) ?? withPay.find((p) => p.studentId === stu2.studentId)!;
    const owner_ = mine.studentId === stu.studentId ? { ctx: stu, uid: DEMO_IDS.student, other: stu2, ouid: DEMO_IDS.student2 } : { ctx: stu2, uid: DEMO_IDS.student2, other: stu, ouid: DEMO_IDS.student };
    expect((await familyReceipt(db, owner_.ctx, owner_.uid, mine.id))?.id).toBe(mine.id);
    expect(await familyReceipt(db, owner_.other, owner_.ouid, mine.id)).toBeNull();
    expect(await familyReceipt(db, owner_.ctx, owner_.uid, "nope")).toBeNull();
  });
});

describe("progress", () => {
  it("follows the context: percentages in range and the parent sees the same child only", async () => {
    const p = await studentProgress(db, stu);
    for (const t of p.tests) {
      expect(t.percent).toBeGreaterThanOrEqual(0);
      expect(t.percent).toBeLessThanOrEqual(100);
    }
    expect(p.attendance).toHaveLength(6);
    const q = await studentProgress(db, stu2);
    expect(q.tests.map((t) => t.testId).filter((id) => p.tests.some((x) => x.testId === id))).toEqual([]);
  });
  it("staff reach a student's context only through staffStudent", async () => {
    expect(await staffStudent(db, gnAdmin, stu.studentId)).not.toBeNull();
    expect(await staffStudent(db, kpAdmin, stu.studentId)).toBeNull();
    expect(await staffStudent(db, math, stu.studentId)).not.toBeNull(); // teaches Class 10 Morning
    expect(await staffStudent(db, commerce, stu.studentId)).toBeNull();
    expect(await staffStudent(db, makeScope({ id: DEMO_IDS.student, name: "x", role: "student", branchIds: [DEMO_IDS.geeta] }), stu.studentId)).toBeNull();
    expect((await studentContextById(db, stu.studentId))?.studentId).toBe(stu.studentId);
    expect((await searchStaffStudents(db, commerce, "Demo Student", 50)).map((x) => x.id)).not.toContain(stu.studentId);
    expect((await searchStaffStudents(db, math, "Demo Student", 50)).map((x) => x.id)).toContain(stu.studentId);
  });
});

describe("teacher remarks", () => {
  it("only a teacher of the student writes; the parent and admins read; the student never does", async () => {
    await expect(addRemark(db, gnAdmin, { studentId: stu.studentId, body: "Admin cannot write" })).rejects.toBeInstanceOf(AuthzError);
    await expect(addRemark(db, commerce, { studentId: stu.studentId, body: "Wrong teacher here" })).rejects.toBeInstanceOf(AuthzError);
    await expect(addRemark(db, math, { studentId: stu2.studentId, body: "Wrong branch student" })).rejects.toBeInstanceOf(AuthzError);
    await expect(addRemark(db, math, { studentId: stu.studentId, body: "x" })).rejects.toBeInstanceOf(UserError);
    const r = await addRemark(db, math, { studentId: stu.studentId, body: "Improving steadily in algebra." });
    // audit-logged, without the remark text
    const log = await db.select().from(s.auditLog).where(eq(s.auditLog.entityId, r.id));
    expect(log.map((l) => l.action)).toContain("remark.add");
    expect(JSON.stringify(log[0].details)).not.toContain("algebra");
    expect((await listRemarks(db, math)).rows.map((x) => x.id)).toContain(r.id);
    expect((await listRemarks(db, physics)).rows.map((x) => x.id)).not.toContain(r.id);
    expect((await listRemarks(db, gnAdmin)).rows.map((x) => x.id)).toContain(r.id);
    expect((await listRemarks(db, kpAdmin)).rows.map((x) => x.id)).not.toContain(r.id);
    expect((await listRemarks(db, math, { studentId: stu2.studentId })).rows).toEqual([]);
    const par = (await parentChildren(db, DEMO_IDS.parent))[0];
    const pctx = (await viewerContext(db, { id: DEMO_IDS.parent, role: "parent" }, par.studentId))!;
    if (pctx.studentId === stu.studentId) expect((await familyRemarks(db, pctx, "parent")).map((x) => x.id)).toContain(r.id);
    expect(await familyRemarks(db, stu, "student")).toEqual([]);
    expect((await familyRemarks(db, stu2, "parent")).map((x) => x.id)).not.toContain(r.id);
    // removal: not by another teacher or the other branch's admin; by the author or the branch admin
    await expect(removeRemark(db, physics, r.id)).rejects.toThrow();
    await expect(removeRemark(db, kpAdmin, r.id)).rejects.toThrow();
    await removeRemark(db, math, r.id);
    expect((await listRemarks(db, gnAdmin)).rows.map((x) => x.id)).not.toContain(r.id);
    const again = await addRemark(db, math, { studentId: stu.studentId, body: "Second remark here" });
    await removeRemark(db, gnAdmin, again.id);
  });
});

describe("homework", () => {
  it("is assigned only to batches the caller works with and counted per batch", async () => {
    const due = addDays(today, 3);
    const base = { batchId: DEMO_IDS.batchGnMaths10, subject: "Maths", title: "R3 Quadratics DPP", details: "", dueOn: due, linkUrl: "https://example.com/dpp.pdf" };
    await expect(createHomework(db, physics, base)).rejects.toBeInstanceOf(AuthzError);
    await expect(createHomework(db, kpAdmin, base)).rejects.toBeInstanceOf(AuthzError);
    await expect(createHomework(db, math, { ...base, dueOn: addDays(today, -1) })).rejects.toBeInstanceOf(UserError);
    await expect(createHomework(db, math, { ...base, linkUrl: "javascript:alert(1)" })).rejects.toBeInstanceOf(UserError);
    const hw = await createHomework(db, math, base);
    const overdue = await db.insert(s.homework).values({ branchId: DEMO_IDS.geeta, batchId: DEMO_IDS.batchGnMaths10, title: "R3 Late one", dueOn: addDays(today, -2), createdBy: DEMO_IDS.teacherMath, createdByName: "T" }).returning();
    const mine = await familyHomework(db, stu, today);
    expect(mine.find((h) => h.id === hw.id)?.done).toBe(false);
    expect(mine.find((h) => h.id === overdue[0].id)?.overdue).toBe(true);
    expect((await familyHomework(db, stu2, today)).map((h) => h.id)).not.toContain(hw.id);
    // marking done: students only, own batch only
    await expect(setHomeworkDone(db, stu, "parent", hw.id, true)).rejects.toBeInstanceOf(AuthzError);
    await expect(setHomeworkDone(db, stu2, "student", hw.id, true)).rejects.toBeInstanceOf(UserError);
    await setHomeworkDone(db, stu, "student", hw.id, true);
    await setHomeworkDone(db, stu, "student", hw.id, true); // idempotent
    expect((await familyHomework(db, stu, today)).find((h) => h.id === hw.id)?.done).toBe(true);
    const staff = await listStaffHomework(db, math, { today });
    const row = staff.rows.find((h) => h.id === hw.id)!;
    expect(row.done).toBe(1);
    expect(row.total).toBeGreaterThanOrEqual(2);
    expect(staff.rows.find((h) => h.id === overdue[0].id)?.overdue).toBe(true);
    expect((await listStaffHomework(db, physics, { today })).rows.map((h) => h.id)).not.toContain(hw.id);
    expect((await listStaffHomework(db, kpAdmin, { today })).rows.map((h) => h.id)).not.toContain(hw.id);
    expect((await listStaffHomework(db, commerce, { today, batchId: DEMO_IDS.batchGnMaths10 })).rows).toEqual([]);
    const pending = await pendingStudents(db, math, hw.id);
    expect(pending!.names).not.toContain("Demo Student");
    expect(await pendingStudents(db, physics, hw.id)).toBeNull();
    await setHomeworkDone(db, stu, "student", hw.id, false);
    expect((await listStaffHomework(db, math, { today })).rows.find((h) => h.id === hw.id)!.done).toBe(0);
    await expect(removeHomework(db, physics, hw.id)).rejects.toBeInstanceOf(UserError);
    await removeHomework(db, math, hw.id);
    expect((await listStaffHomework(db, math, { today })).rows.map((h) => h.id)).not.toContain(hw.id);
  });
  it("a student not enrolled in a batch sees none of its homework", async () => {
    const hw = await db.insert(s.homework).values({ branchId: DEMO_IDS.kalyanpur, batchId: DEMO_IDS.batchKpCommerce12, title: "R3 KP only", dueOn: addDays(today, 2), createdBy: DEMO_IDS.teacherCommerce, createdByName: "C" }).returning();
    expect((await familyHomework(db, stu, today)).map((h) => h.id)).not.toContain(hw[0].id);
    expect((await familyHomework(db, stu2, today)).map((h) => h.id)).toContain(hw[0].id);
  });
});

describe("wins wall", () => {
  const base = { branchId: DEMO_IDS.geeta as string | null, studentName: "Riya Demo Verma", showName: false, exam: "JEE Main 2026", result: "AIR 412", showPublic: false };
  it("admins post inside their branches; the name needs consent to show", async () => {
    await expect(postWin(db, math, base)).rejects.toBeInstanceOf(AuthzError);
    await expect(postWin(db, kpAdmin, base)).rejects.toBeInstanceOf(AuthzError);
    await expect(postWin(db, gnAdmin, { ...base, branchId: null })).rejects.toBeInstanceOf(UserError);
    const hidden = await postWin(db, gnAdmin, base);
    const shown = await postWin(db, gnAdmin, { ...base, studentName: "Aman Demo Gupta", showName: true, showPublic: true });
    const noConsentPublic = await postWin(db, gnAdmin, { ...base, studentName: "Zed Demo", showPublic: true });
    const fam = (await familyWins(db, stu.branchId)).rows;
    expect(fam.find((w) => w.id === hidden.id)!.shownName).toBe("A student");
    expect(fam.find((w) => w.id === shown.id)!.shownName).toBe("Aman Demo Gupta");
    expect(fam.find((w) => w.id === noConsentPublic.id)!.showPublic).toBe(false); // public needs consent
    expect(JSON.stringify(fam)).not.toContain("Riya Demo Verma");
    expect((await familyWins(db, stu2.branchId)).rows.map((w) => w.id)).not.toContain(hidden.id);
    expect((await staffWins(db, kpAdmin)).rows.map((w) => w.id)).not.toContain(hidden.id);
    expect((await staffWins(db, gnAdmin)).rows.find((w) => w.id === hidden.id)!.studentName).toBe("Riya Demo Verma");
    await expect(removeWin(db, kpAdmin, hidden.id)).rejects.toBeInstanceOf(AuthzError);
    await removeWin(db, gnAdmin, hidden.id);
    expect((await staffWins(db, gnAdmin)).rows.map((w) => w.id)).not.toContain(hidden.id);
  });
  it("only the owner posts for every branch and removes such a win", async () => {
    const all = await postWin(db, owner, { ...base, branchId: null, studentName: "Centre Topper", showName: true });
    expect((await familyWins(db, stu.branchId)).rows.map((w) => w.id)).toContain(all.id);
    expect((await familyWins(db, stu2.branchId)).rows.map((w) => w.id)).toContain(all.id);
    await expect(removeWin(db, gnAdmin, all.id)).rejects.toBeInstanceOf(AuthzError);
    await removeWin(db, owner, all.id);
  });
});

describe("document locker", () => {
  const PDF = Buffer.from("%PDF-1.4\n%R3 test\n1 0 obj\n<<>>\nendobj\n");
  const EXE = Buffer.from("MZ\u0090\u0000\u0003\u0000\u0000\u0000");
  const me = { id: DEMO_IDS.student, name: "Demo Student" };
  it("accepts a real PDF and refuses a renamed executable, a wrong name and an unknown category", async () => {
    await expect(uploadDocument(db, stu, me, { category: "id_proof", file: { bytes: EXE, name: "aadhaar.pdf" } })).rejects.toBeInstanceOf(UserError);
    await expect(uploadDocument(db, stu, me, { category: "id_proof", file: { bytes: PDF, name: "aadhaar.png" } })).rejects.toBeInstanceOf(UserError);
    await expect(uploadDocument(db, stu, me, { category: "passport", file: { bytes: PDF, name: "a.pdf" } })).rejects.toBeInstanceOf(UserError);
    await expect(uploadDocument(db, stu, me, { category: "other", file: { bytes: Buffer.alloc(0), name: "a.pdf" } })).rejects.toBeInstanceOf(UserError);
  });
  it("the locker, its links and its moderation are scoped", async () => {
    const d = await uploadDocument(db, stu, me, { category: "marksheet", file: { bytes: PDF, name: "marks.pdf" } });
    expect((await familyDocuments(db, stu)).map((x) => x.id)).toContain(d.id);
    expect((await familyDocuments(db, stu2)).map((x) => x.id)).not.toContain(d.id);
    expect((await staffDocuments(db, gnAdmin)).rows.map((x) => x.id)).toContain(d.id);
    expect((await staffDocuments(db, kpAdmin)).rows.map((x) => x.id)).not.toContain(d.id);
    expect((await staffDocuments(db, math)).rows).toEqual([]);
    // links: the student, the linked parent and the branch admin open it; everyone else gets null
    const par = (await parentChildren(db, DEMO_IDS.parent)).map((k) => k.studentId);
    expect(!!(await documentLink(db, { id: DEMO_IDS.student, role: "student" }, makeScope({ id: DEMO_IDS.student, name: "x", role: "student", branchIds: [DEMO_IDS.geeta] }), d.id))).toBe(true);
    expect(await documentLink(db, { id: DEMO_IDS.student2, role: "student" }, stu2 && makeScope({ id: DEMO_IDS.student2, name: "x", role: "student", branchIds: [DEMO_IDS.kalyanpur] }), d.id)).toBeNull();
    expect(!!(await documentLink(db, { id: DEMO_IDS.parent, role: "parent" }, makeScope({ id: DEMO_IDS.parent, name: "x", role: "parent", branchIds: [] }), d.id))).toBe(par.includes(stu.studentId));
    expect(!!(await documentLink(db, { id: DEMO_IDS.adminGeeta, role: "branch_admin" }, gnAdmin, d.id))).toBe(true);
    expect(await documentLink(db, { id: DEMO_IDS.adminKalyanpur, role: "branch_admin" }, kpAdmin, d.id)).toBeNull();
    expect(await documentLink(db, { id: DEMO_IDS.teacherMath, role: "teacher" }, math, d.id)).toBeNull();
    // moderation: admins of the branch only; a verified document cannot be removed by the family
    await expect(setDocumentStatus(db, kpAdmin, d.id, "verified")).rejects.toBeInstanceOf(UserError);
    await expect(setDocumentStatus(db, math, d.id, "verified")).rejects.toBeInstanceOf(AuthzError);
    await setDocumentStatus(db, gnAdmin, d.id, "verified");
    await expect(removeFamilyDocument(db, stu, me, d.id)).rejects.toBeInstanceOf(UserError);
    await expect(removeFamilyDocument(db, stu2, { id: DEMO_IDS.student2, name: "x" }, d.id)).rejects.toBeInstanceOf(UserError);
    await setDocumentStatus(db, gnAdmin, d.id, "pending");
    await removeFamilyDocument(db, stu, me, d.id);
    expect((await familyDocuments(db, stu)).map((x) => x.id)).not.toContain(d.id);
    await db.delete(s.studentDocuments).where(inArray(s.studentDocuments.id, [d.id]));
  });
});

describe("list page sizes (phase K: the CSV export reads in bigger chunks than the screens)", () => {
  it("homework and remarks pages default to the screen size, honour a larger request up to 250, and keep the cursor chain complete", async () => {
    const rows = Array.from({ length: 130 }, (_, i) => ({ branchId: DEMO_IDS.geeta, batchId: DEMO_IDS.batchGnMaths10, title: `K page ${String(i).padStart(3, "0")}`, dueOn: addDays(today, 5 + i), createdBy: DEMO_IDS.teacherMath, createdByName: "Demo Teacher Maths" }));
    await db.insert(s.homework).values(rows);
    const screen = await listStaffHomework(db, math, { today });
    expect(screen.rows).toHaveLength(20);
    expect(screen.next).not.toBeNull();
    const big = await listStaffHomework(db, math, { today, size: 100000 });
    expect(big.size).toBe(250);
    expect(big.rows.length).toBeGreaterThanOrEqual(130);
    // walking in chunks of 100 visits every row exactly once, newest due date first
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const p: Awaited<ReturnType<typeof listStaffHomework>> = await listStaffHomework(db, math, { today, size: 100, cursor });
      seen.push(...p.rows.map((h) => h.id));
      cursor = p.next;
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual(big.rows.map((h) => h.id));
    const rem = await listRemarks(db, gnAdmin, { size: 100000 });
    expect(rem.size).toBe(250);
  });
});
