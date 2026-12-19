import { describe, it, expect, beforeAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { createStudent, enrolStudent } from "@/server/students";
import { createBatch } from "@/server/academic";
import { attendanceOverview, attendancePercent, getSheet, monthlyReport, monthRange, myAttendance, saveSheet } from "@/server/attendance";
import { addSlot, findClashes, formatHm, listSlots, listSlotsForBatches, overlaps, parseHm, removeSlot } from "@/server/timetable";
import { addChapter, addItem, contentOverview, fileLinkFor, getLibrary, myProgress, parseYoutubeId, readableItem, removeChapter, saveProgress, setItemPublication, studentLibrary, visibilityOf, type Viewer } from "@/server/content";
import { resolveDemoFile } from "@/server/storage";
import { presignGet } from "@/server/storage/sigv4";
import { makeDemoPdf } from "@/server/storage/pdf";
import { signFileToken, verifyFileToken } from "@/server/storage/token";
import { canAccessPath } from "@/lib/permissions";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, todayIST } from "@/lib/money";

let db: DB;
let owner: Scope;
let adminGeeta: Scope;
let adminKalyanpur: Scope;
let teacherMath: Scope;
let teacherPhysics: Scope;
let teacherCommerce: Scope;
const today = todayIST();
const ITEM = { algebraVideo: "00000000-0000-4000-8000-000000001601", algebraNotes: "00000000-0000-4000-8000-000000001602", draftDpp: "00000000-0000-4000-8000-000000001603", scheduledVideo: "00000000-0000-4000-8000-000000001604", kpNotes: "00000000-0000-4000-8000-000000001605", kpVideo: "00000000-0000-4000-8000-000000001606" };
const CH = { algebra: "00000000-0000-4000-8000-000000001501", partnership: "00000000-0000-4000-8000-000000001503" };

async function scopeFor(id: string) {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("seed user missing");
  return makeScope(u);
}
const viewerOf = (sc: Scope, name = "x"): Viewer => ({ id: sc.userId, name, role: sc.role, branchIds: sc.branchIds });
const studentViewer = (id: string): Viewer => ({ id, name: "Student", role: "student", branchIds: [] });
const pdf = (t = "T") => makeDemoPdf(t, ["a line"]);

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  adminKalyanpur = await scopeFor(DEMO_IDS.adminKalyanpur);
  teacherMath = await scopeFor(DEMO_IDS.teacherMath);
  teacherPhysics = await scopeFor(DEMO_IDS.teacherPhysics);
  teacherCommerce = await scopeFor(DEMO_IDS.teacherCommerce);
});

// ---------------------------------------------------------------------------------------------
describe("attendance percentage", () => {
  it("counts late as attended and returns null with no classes", () => {
    expect(attendancePercent(7, 1, 2)).toBe(80);
    expect(attendancePercent(6, 0, 4)).toBe(60);
    expect(attendancePercent(2, 0, 1)).toBe(66.7);
    expect(attendancePercent(0, 0, 0)).toBeNull();
    expect(monthRange("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
  });

  it("matches a hand-computed fixture over a month and flags students under 75%", async () => {
    const batch = await createBatch(db, adminGeeta, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: "Fixture Batch", timing: "", startDate: null, endDate: null, capacity: 10, teacherIds: [DEMO_IDS.teacherMath] });
    const mk = async (n: string) => {
      const st = await createStudent(db, adminGeeta, { branchId: DEMO_IDS.geeta, name: `Fixture ${n}`, phone: `9${String(700000000 + Number(n.charCodeAt(0)))}`, guardianName: "", guardianPhone: "", className: "", school: "" });
      await enrolStudent(db, adminGeeta, { studentId: st.id, batchId: batch.id, joinedOn: "2025-12-01" });
      return st.id;
    };
    await mk("A");
    const [B, C] = [await mk("B"), await mk("C")];
    // 10 classes in January 2026. B: 1 late, 2 absent (80%). C: 4 absent (60%). A: always present (100%).
    const days = Array.from({ length: 10 }, (_, i) => `2026-01-${String(i + 5).padStart(2, "0")}`);
    for (let i = 0; i < days.length; i++) {
      const absent: string[] = [];
      const late: string[] = [];
      if (i === 0 || i === 1) absent.push(B);
      if (i === 2) late.push(B);
      if (i >= 3 && i <= 6) absent.push(C);
      await saveSheet(db, adminGeeta, batch.id, days[i], { absentIds: absent, lateIds: late });
    }
    const rep = await monthlyReport(db, adminGeeta, batch.id, "2026-01");
    expect(rep.sessions).toBe(10);
    const by = Object.fromEntries(rep.rows.map((r) => [r.name, r]));
    expect(by["Fixture A"]).toMatchObject({ present: 10, late: 0, absent: 0, percent: 100, low: false });
    expect(by["Fixture B"]).toMatchObject({ present: 7, late: 1, absent: 2, total: 10, percent: 80, low: false });
    expect(by["Fixture C"]).toMatchObject({ present: 6, absent: 4, percent: 60, low: true });
    expect(rep.lowCount).toBe(1);
    // Another month has no classes at all.
    expect((await monthlyReport(db, adminGeeta, batch.id, "2026-02")).rows).toEqual([]);
  });

  it("the seeded demo data shows Diya under 75% and the demo student fine", async () => {
    const [{ last }] = await db.select({ last: sql<string>`max(sheet_date)::text` }).from(s.attendanceSheets).where(eq(s.attendanceSheets.batchId, DEMO_IDS.batchGnMaths10));
    const month = last.slice(0, 7);
    const rep = await monthlyReport(db, teacherMath, DEMO_IDS.batchGnMaths10, month);
    expect(rep.sessions).toBeGreaterThan(0);
    const mine = await myAttendance(db, DEMO_IDS.student, month);
    expect(mine[0]?.batchId).toBe(DEMO_IDS.batchGnMaths10);
    expect(mine[0]?.percent).toBeGreaterThan(75);
    const ov = await attendanceOverview(db, teacherMath);
    expect(ov.map((o) => o.batch.name)).toEqual(expect.arrayContaining(["Class 10 Morning", "Class 12 Science Evening", "Class 9 Foundation"]));
  });
});

describe("marking a sheet", () => {
  it("defaults all 40 students to present and saves absentees and late in one go", async () => {
    const sheet = await getSheet(db, teacherMath, DEMO_IDS.batchGnFoundation9, today);
    expect(sheet.rows).toHaveLength(40);
    expect(sheet.rows.every((r) => r.status === "present")).toBe(true);
    expect(sheet.saved).toBe(false);
    const ids = sheet.rows.map((r) => r.studentId);
    const r = await saveSheet(db, teacherMath, DEMO_IDS.batchGnFoundation9, today, { absentIds: [ids[3], ids[10], ids[11]], lateIds: [ids[20]] });
    expect(r).toMatchObject({ present: 36, absent: 3, late: 1 });
    const again = await getSheet(db, teacherMath, DEMO_IDS.batchGnFoundation9, today);
    expect(again.saved).toBe(true);
    expect(again.rows.filter((x) => x.status === "absent")).toHaveLength(3);
    // Re-saving replaces, never duplicates.
    await saveSheet(db, teacherMath, DEMO_IDS.batchGnFoundation9, today, { absentIds: [], lateIds: [] });
    const sheets = await db.select().from(s.attendanceSheets).where(eq(s.attendanceSheets.batchId, DEMO_IDS.batchGnFoundation9));
    expect(sheets).toHaveLength(1);
    expect(sheets[0].rosterSize).toBe(40);
    expect(await db.select().from(s.attendanceExceptions).where(eq(s.attendanceExceptions.sheetId, sheets[0].id))).toHaveLength(0);
  });

  it("audit rows hold counts, never names", async () => {
    const rows = await db.select().from(s.auditLog).where(eq(s.auditLog.action, "attendance.save"));
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows.map((r) => r.details))).not.toMatch(/Demo Pupil|Fixture/);
  });

  it("refuses future dates, strangers, double marks, and old edits by teachers", async () => {
    await expect(saveSheet(db, teacherMath, DEMO_IDS.batchGnFoundation9, addDays(today, 1), { absentIds: [], lateIds: [] })).rejects.toThrow(UserError);
    const sheet = await getSheet(db, teacherMath, DEMO_IDS.batchGnFoundation9, today);
    const other = (await getSheet(db, teacherMath, DEMO_IDS.batchGnMaths10, today)).rows[0].studentId;
    await expect(saveSheet(db, teacherMath, DEMO_IDS.batchGnFoundation9, today, { absentIds: [other], lateIds: [] })).rejects.toThrow(UserError);
    const id0 = sheet.rows[0].studentId;
    await expect(saveSheet(db, teacherMath, DEMO_IDS.batchGnFoundation9, today, { absentIds: [id0], lateIds: [id0] })).rejects.toThrow(UserError);
    await expect(saveSheet(db, teacherMath, DEMO_IDS.batchGnFoundation9, addDays(today, -20), { absentIds: [], lateIds: [] })).rejects.toThrow(AuthzError);
    await expect(saveSheet(db, adminGeeta, DEMO_IDS.batchGnFoundation9, addDays(today, -20), { absentIds: [], lateIds: [] })).resolves.toBeTruthy();
  });

  it("a teacher can only mark batches they teach", async () => {
    await expect(getSheet(db, teacherPhysics, DEMO_IDS.batchGnMaths10, today)).rejects.toThrow(AuthzError);
    await expect(saveSheet(db, teacherPhysics, DEMO_IDS.batchGnFoundation9, today, { absentIds: [], lateIds: [] })).rejects.toThrow(AuthzError);
    await expect(getSheet(db, teacherCommerce, DEMO_IDS.batchGnMaths10, today)).rejects.toThrow(AuthzError);
    // Physics teaches only the science batch.
    expect((await attendanceOverview(db, teacherPhysics)).map((o) => o.batch.name)).toEqual(["Class 12 Science Evening"]);
  });

  it("students and parents have no marking access", async () => {
    const stu = await scopeFor(DEMO_IDS.student);
    await expect(getSheet(db, stu, DEMO_IDS.batchGnMaths10, today)).rejects.toThrow(AuthzError);
    expect(canAccessPath("student", "/attendance")).toBe(false);
    expect(canAccessPath("parent", "/content")).toBe(false);
    expect(canAccessPath("teacher", "/attendance")).toBe(true);
    expect(canAccessPath("teacher", "/timetable")).toBe(true);
    expect(canAccessPath("student", "/learn/item/x")).toBe(true);
    expect(canAccessPath("student", "/content")).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
describe("timetable clash detection", () => {
  it("pure rules: overlap is strict, other-branch details stay hidden", () => {
    expect(parseHm("07:30")).toBe(450);
    expect(parseHm("24:00")).toBeNull();
    expect(parseHm("7:5")).toBeNull();
    expect(formatHm(450)).toBe("07:30");
    expect(overlaps({ startMin: 60, endMin: 120 }, { startMin: 120, endMin: 180 })).toBe(false);
    expect(overlaps({ startMin: 60, endMin: 121 }, { startMin: 120, endMin: 180 })).toBe(true);
    const base = { branchId: "b1", batchId: "x", weekday: 1, startMin: 600, endMin: 660, room: "R1", teacherId: "t1" };
    const other = { id: "s1", branchId: "b2", batchId: "y", batchName: "Secret Batch", teacherName: "T", room: "R1", teacherId: "t1", weekday: 1, startMin: 630, endMin: 700 };
    const c = findClashes(base, [other]);
    expect(c.map((x) => x.kind)).toEqual(["teacher"]); // room differs by branch, so only the teacher clash
    expect(c[0].message).not.toContain("Secret Batch");
  });

  it("detects batch, teacher and room clashes and allows touching slots", async () => {
    // Seeded: Class 10 Morning, Maths teacher, Mon 07:00-09:00 in Room A.
    const base = { batchId: DEMO_IDS.batchGnMaths10, weekday: 1, room: "Room Z", teacherId: DEMO_IDS.teacherMath, subject: "Extra" };
    await expect(addSlot(db, adminGeeta, { ...base, start: "08:00", end: "09:30" })).rejects.toThrow(/This batch already has a class/);
    // Same teacher, other batch, overlapping: Foundation 9 is Mon 17:00-18:30 with Maths teacher.
    await expect(addSlot(db, adminGeeta, { ...base, batchId: DEMO_IDS.batchGnFoundation9, start: "17:30", end: "18:00" })).rejects.toThrow(/already teaches Class 9 Foundation/);
    // Same room, other batch and teacher (Science 12 Mon 16:00-17:30 uses Lab 1 with Physics).
    await expect(addSlot(db, adminGeeta, { ...base, batchId: DEMO_IDS.batchGnScience12, teacherId: DEMO_IDS.teacherPhysics, room: "room a", start: "07:30", end: "08:00" })).rejects.toThrow(/Room "Room A" is already used/);
    // Touching boundaries are fine: Room A is free 09:00-10:00 and the batch has no class then.
    await expect(addSlot(db, adminGeeta, { ...base, room: "Room A", start: "09:00", end: "10:00" })).resolves.toBeTruthy();
    // Different weekday is fine.
    await expect(addSlot(db, adminGeeta, { ...base, weekday: 7, start: "08:00", end: "09:30" })).resolves.toBeTruthy();
  });

  it("detects a teacher double-booked across two branches without naming the other branch's batch", async () => {
    await db.insert(s.batchTeachers).values({ batchId: DEMO_IDS.batchKdBank, teacherId: DEMO_IDS.teacherPhysics });
    // Physics teaches Geeta Science 12 on Mon 16:00-17:30.
    let msg = "";
    try {
      await addSlot(db, owner, { batchId: DEMO_IDS.batchKdBank, weekday: 1, start: "16:30", end: "17:00", room: "Kd Room", teacherId: DEMO_IDS.teacherPhysics, subject: "x" });
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/another branch/);
    expect(msg).not.toContain("Class 12 Science");
    // The Kakadeo branch admin (no Kakadeo admin exists) is irrelevant: a Geeta admin cannot even target Kakadeo's batch.
    await expect(addSlot(db, adminGeeta, { batchId: DEMO_IDS.batchKdBank, weekday: 2, start: "10:00", end: "11:00", room: "", teacherId: null, subject: "" })).rejects.toThrow(UserError);
  });

  it("two simultaneous bookings of one slot: exactly one wins", async () => {
    const input = { batchId: DEMO_IDS.batchGnFoundation9, weekday: 6, start: "11:00", end: "12:00", room: "Room Q", teacherId: DEMO_IDS.teacherMath, subject: "" };
    const res = await Promise.allSettled([addSlot(db, adminGeeta, input), addSlot(db, adminGeeta, input), addSlot(db, owner, input)]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("validates times, teacher assignment and who may edit", async () => {
    await expect(addSlot(db, adminGeeta, { batchId: DEMO_IDS.batchGnMaths10, weekday: 3, start: "10:00", end: "09:00", room: "", teacherId: null, subject: "" })).rejects.toThrow(/end after/);
    await expect(addSlot(db, adminGeeta, { batchId: DEMO_IDS.batchGnMaths10, weekday: 3, start: "ten", end: "11:00", room: "", teacherId: null, subject: "" })).rejects.toThrow(/times like/);
    await expect(addSlot(db, adminGeeta, { batchId: DEMO_IDS.batchGnMaths10, weekday: 9, start: "10:00", end: "11:00", room: "", teacherId: null, subject: "" })).rejects.toThrow(UserError);
    await expect(addSlot(db, adminGeeta, { batchId: DEMO_IDS.batchGnMaths10, weekday: 3, start: "15:00", end: "16:00", room: "", teacherId: DEMO_IDS.teacherPhysics, subject: "" })).rejects.toThrow(/not assigned/);
    await expect(addSlot(db, teacherMath, { batchId: DEMO_IDS.batchGnMaths10, weekday: 3, start: "15:00", end: "16:00", room: "", teacherId: null, subject: "" })).rejects.toThrow(AuthzError);
  });

  it("a removed slot frees its time", async () => {
    const row = await addSlot(db, adminGeeta, { batchId: DEMO_IDS.batchGnFoundation9, weekday: 7, start: "13:00", end: "14:00", room: "", teacherId: null, subject: "" });
    await expect(addSlot(db, adminGeeta, { batchId: DEMO_IDS.batchGnFoundation9, weekday: 7, start: "13:30", end: "14:30", room: "", teacherId: null, subject: "" })).rejects.toThrow(UserError);
    await removeSlot(db, adminGeeta, row.id);
    await expect(addSlot(db, adminGeeta, { batchId: DEMO_IDS.batchGnFoundation9, weekday: 7, start: "13:30", end: "14:30", room: "", teacherId: null, subject: "" })).resolves.toBeTruthy();
    await expect(removeSlot(db, adminKalyanpur, row.id)).rejects.toThrow(UserError);
  });
});

// ---------------------------------------------------------------------------------------------
describe("content visibility for students", () => {
  it("a student sees published items only; draft and scheduled stay hidden", async () => {
    const lib = await studentLibrary(db, DEMO_IDS.student, DEMO_IDS.batchGnMaths10);
    const ids = lib!.chapters.flatMap((c) => c.items.map((i) => i.id));
    expect(ids.sort()).toEqual([ITEM.algebraVideo, ITEM.algebraNotes].sort());
    expect(lib!.chapters.map((c) => c.title)).toEqual(["Algebra"]); // Geometry has only a scheduled item, so the chapter is not shown
    const me = studentViewer(DEMO_IDS.student);
    const sc = await scopeFor(DEMO_IDS.student);
    expect(await readableItem(db, me, sc, ITEM.draftDpp)).toBeNull();
    expect(await readableItem(db, me, sc, ITEM.scheduledVideo)).toBeNull();
    expect(await fileLinkFor(db, me, sc, ITEM.draftDpp, "inline")).toBeNull();
    expect(await readableItem(db, me, sc, ITEM.algebraVideo)).not.toBeNull();
  });

  it("staff see drafts and scheduled items with their state", async () => {
    const lib = await getLibrary(db, teacherMath, DEMO_IDS.batchGnMaths10);
    const all = lib.chapters.flatMap((c) => c.items);
    expect(Object.fromEntries(all.map((i) => [i.id, i.visibility]))).toMatchObject({ [ITEM.algebraVideo]: "live", [ITEM.draftDpp]: "draft", [ITEM.scheduledVideo]: "scheduled" });
  });

  it("the scheduled item goes live exactly when its time arrives", async () => {
    const after = new Date(Date.now() + 4 * 24 * 3600_000);
    const lib = await studentLibrary(db, DEMO_IDS.student, DEMO_IDS.batchGnMaths10, after);
    expect(lib!.chapters.flatMap((c) => c.items).map((i) => i.id)).toContain(ITEM.scheduledVideo);
    expect(visibilityOf({ status: "published", publishAt: new Date(1000) }, new Date(999))).toBe("scheduled");
    expect(visibilityOf({ status: "published", publishAt: new Date(1000) }, new Date(1000))).toBe("live");
    expect(visibilityOf({ status: "draft", publishAt: null })).toBe("draft");
  });

  it("publishing and unpublishing flips what the student sees", async () => {
    const me = studentViewer(DEMO_IDS.student);
    const sc = await scopeFor(DEMO_IDS.student);
    await setItemPublication(db, teacherMath, ITEM.draftDpp, { mode: "now" });
    expect(await readableItem(db, me, sc, ITEM.draftDpp)).not.toBeNull();
    await setItemPublication(db, teacherMath, ITEM.draftDpp, { mode: "draft" });
    expect(await readableItem(db, me, sc, ITEM.draftDpp)).toBeNull();
    await setItemPublication(db, teacherMath, ITEM.draftDpp, { mode: "schedule", at: new Date(Date.now() + 3600_000) });
    expect(await readableItem(db, me, sc, ITEM.draftDpp)).toBeNull();
    await setItemPublication(db, teacherMath, ITEM.draftDpp, { mode: "draft" });
    await expect(setItemPublication(db, teacherMath, ITEM.draftDpp, { mode: "schedule", at: null })).rejects.toThrow(UserError);
  });
});

describe("batch isolation for content and signed URLs", () => {
  it("a student of batch A cannot read, link or list a batch B item", async () => {
    const a = studentViewer(DEMO_IDS.student); // Class 10 Morning, Geeta
    const sc = await scopeFor(DEMO_IDS.student);
    expect(await readableItem(db, a, sc, ITEM.kpNotes)).toBeNull();
    expect(await readableItem(db, a, sc, ITEM.kpVideo)).toBeNull();
    expect(await fileLinkFor(db, a, sc, ITEM.kpNotes, "inline")).toBeNull();
    expect(await fileLinkFor(db, a, sc, ITEM.kpNotes, "attachment")).toBeNull();
    expect(await studentLibrary(db, DEMO_IDS.student, DEMO_IDS.batchKpCommerce12)).toBeNull();
    await expect(saveProgress(db, DEMO_IDS.student, ITEM.kpVideo, 30, false)).rejects.toThrow(AuthzError);
    // ...while the enrolled student of batch B can.
    const b = studentViewer(DEMO_IDS.student2);
    const sc2 = await scopeFor(DEMO_IDS.student2);
    expect(await readableItem(db, b, sc2, ITEM.kpNotes)).not.toBeNull();
    expect(await studentLibrary(db, DEMO_IDS.student2, DEMO_IDS.batchGnMaths10)).toBeNull();
  });

  it("a signed link is bound to its file, its user and its expiry", async () => {
    const b = studentViewer(DEMO_IDS.student2);
    const sc2 = await scopeFor(DEMO_IDS.student2);
    const link = await fileLinkFor(db, b, sc2, ITEM.kpNotes, "inline");
    expect(link!.url).toMatch(/^\/api\/files\//);
    const token = link!.url.replace("/api/files/", "");
    const ok = resolveDemoFile(token, DEMO_IDS.student2);
    expect(ok.status).toBe(200);
    if (ok.status === 200) expect(ok.blob.bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    // Batch A's student presenting batch B's link: refused.
    expect(resolveDemoFile(token, DEMO_IDS.student).status).toBe(403);
    // Past the 10 minute expiry: refused.
    expect(resolveDemoFile(token, DEMO_IDS.student2, Date.now() + 11 * 60_000).status).toBe(410);
    expect(resolveDemoFile(token, DEMO_IDS.student2, Date.now() + 9 * 60_000).status).toBe(200);
    // Tampering with the payload (swap the key for another batch's file) breaks the signature.
    const [payload, sig] = token.split(".");
    const forged = JSON.parse(Buffer.from(payload, "base64url").toString());
    forged.k = "demo/algebra-notes.pdf";
    const fakeToken = `${Buffer.from(JSON.stringify(forged)).toString("base64url")}.${sig}`;
    expect(resolveDemoFile(fakeToken, DEMO_IDS.student2).status).toBe(400);
    expect(resolveDemoFile("garbage", DEMO_IDS.student2).status).toBe(400);
    // A link minted directly with a past clock is expired.
    const old = signFileToken({ key: "demo/accounts-notes.pdf", userId: DEMO_IDS.student2, disposition: "inline", now: Date.now() - 3600_000 });
    expect(verifyFileToken(old)).toEqual({ ok: false, reason: "expired" });
    expect(resolveDemoFile(old, DEMO_IDS.student2).status).toBe(410);
  });

  it("downloads need the item's download flag for students", async () => {
    const me = studentViewer(DEMO_IDS.student);
    const sc = await scopeFor(DEMO_IDS.student);
    await db.update(s.contentItems).set({ allowDownload: false }).where(eq(s.contentItems.id, ITEM.algebraNotes));
    expect(await fileLinkFor(db, me, sc, ITEM.algebraNotes, "attachment")).toBeNull();
    expect(await fileLinkFor(db, me, sc, ITEM.algebraNotes, "inline")).not.toBeNull();
    await db.update(s.contentItems).set({ allowDownload: true }).where(eq(s.contentItems.id, ITEM.algebraNotes));
    expect(await fileLinkFor(db, me, sc, ITEM.algebraNotes, "attachment")).not.toBeNull();
  });

  it("staff scoping: other branches and non-teaching teachers are refused", async () => {
    await expect(getLibrary(db, adminKalyanpur, DEMO_IDS.batchGnMaths10)).rejects.toThrow(AuthzError);
    await expect(getLibrary(db, teacherPhysics, DEMO_IDS.batchGnMaths10)).rejects.toThrow(AuthzError);
    expect((await contentOverview(db, adminKalyanpur)).map((o) => o.batch.id)).toEqual([DEMO_IDS.batchKpCommerce12]);
    const me = viewerOf(adminKalyanpur);
    expect(await readableItem(db, me, adminKalyanpur, ITEM.algebraNotes)).toBeNull();
    expect(await fileLinkFor(db, me, adminKalyanpur, ITEM.algebraNotes, "inline")).toBeNull();
    const tp = viewerOf(teacherPhysics);
    expect(await readableItem(db, tp, teacherPhysics, ITEM.algebraNotes)).toBeNull();
    expect(await readableItem(db, viewerOf(teacherMath), teacherMath, ITEM.draftDpp)).not.toBeNull();
  });
});

describe("adding content", () => {
  it("a teacher cannot add chapters or items to a batch they do not teach", async () => {
    await expect(addChapter(db, teacherPhysics, DEMO_IDS.batchGnMaths10, "Sneaky chapter")).rejects.toThrow(AuthzError);
    await expect(addItem(db, teacherPhysics, DEMO_IDS.batchGnMaths10, { chapterId: CH.algebra, type: "video", title: "Sneaky", lang: "en", source: "M7lc1UVf-VE", allowDownload: false, publish: "now" })).rejects.toThrow(AuthzError);
    await expect(addChapter(db, teacherCommerce, DEMO_IDS.batchGnMaths10, "Cross-branch")).rejects.toThrow(AuthzError);
    await expect(addChapter(db, adminKalyanpur, DEMO_IDS.batchGnMaths10, "Other branch admin")).rejects.toThrow(AuthzError);
    const stu = await scopeFor(DEMO_IDS.student);
    await expect(addChapter(db, stu, DEMO_IDS.batchGnMaths10, "Student chapter")).rejects.toThrow(AuthzError);
    const sneaky = await db.select().from(s.contentItems).where(eq(s.contentItems.title, "Sneaky"));
    expect(sneaky).toHaveLength(0);
  });

  it("a teacher adds a video, a link and an uploaded PDF to their own batch", async () => {
    const ch = await addChapter(db, teacherMath, DEMO_IDS.batchGnMaths10, "Mensuration");
    const v = await addItem(db, teacherMath, DEMO_IDS.batchGnMaths10, { chapterId: ch.id, type: "video", title: "Surface area", lang: "hi", source: "https://youtu.be/M7lc1UVf-VE?t=5", allowDownload: false, publish: "now" });
    expect(v).toMatchObject({ storageKind: "youtube", storageRef: "M7lc1UVf-VE", status: "published", lang: "hi" });
    const l = await addItem(db, teacherMath, DEMO_IDS.batchGnMaths10, { chapterId: ch.id, type: "link", title: "Live class", lang: "en", source: "https://meet.example.com/abc", allowDownload: false, publish: "draft" });
    expect(l.status).toBe("draft");
    const f = await addItem(db, teacherMath, DEMO_IDS.batchGnMaths10, { chapterId: ch.id, type: "notes", title: "Mensuration notes", lang: "en", source: "", file: { bytes: pdf("Mensuration"), name: "m.pdf" }, allowDownload: true, publish: "now" });
    expect(f.storageKind).toBe("demo");
    const me = studentViewer(DEMO_IDS.student);
    const sc = await scopeFor(DEMO_IDS.student);
    const link = await fileLinkFor(db, me, sc, f.id, "inline");
    expect(link).not.toBeNull();
    const token = link!.url.replace("/api/files/", "");
    const got = resolveDemoFile(token, DEMO_IDS.student);
    expect(got.status).toBe(200);
    // A draft link is not visible; the scheduled one needs a time.
    expect(await readableItem(db, me, sc, l.id)).toBeNull();
    await expect(addItem(db, teacherMath, DEMO_IDS.batchGnMaths10, { chapterId: ch.id, type: "video", title: "Later", lang: "en", source: "M7lc1UVf-VE", allowDownload: false, publish: "schedule", publishAt: null })).rejects.toThrow(UserError);
    await removeChapter(db, teacherMath, ch.id);
    expect(await readableItem(db, me, sc, v.id)).toBeNull(); // removing a chapter removes its items too
  });

  it("rejects renamed executables, oversize files, bad ids and foreign chapters", async () => {
    const ch = await addChapter(db, teacherMath, DEMO_IDS.batchGnMaths10, "Validation");
    const base = { chapterId: ch.id, lang: "en" as const, source: "", allowDownload: false, publish: "draft" as const };
    const exe = Buffer.concat([Buffer.from("MZ\x90\x00"), Buffer.alloc(2000)]);
    await expect(addItem(db, teacherMath, DEMO_IDS.batchGnMaths10, { ...base, type: "notes", title: "notes.pdf", file: { bytes: exe, name: "notes.pdf" } })).rejects.toThrow(/real PDF/);
    await expect(addItem(db, teacherMath, DEMO_IDS.batchGnMaths10, { ...base, type: "notes", title: "Big", file: { bytes: Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(3 * 1024 * 1024)]), name: "b.pdf" } })).rejects.toThrow(/larger than/);
    await expect(addItem(db, teacherMath, DEMO_IDS.batchGnMaths10, { ...base, type: "notes", title: "Nothing" })).rejects.toThrow(/Choose a PDF/);
    await expect(addItem(db, teacherMath, DEMO_IDS.batchGnMaths10, { ...base, type: "video", title: "Bad id", source: "not a video" })).rejects.toThrow(/YouTube/);
    await expect(addItem(db, teacherMath, DEMO_IDS.batchGnMaths10, { ...base, type: "link", title: "Http", source: "http://insecure.example.com" })).rejects.toThrow(/https/);
    await expect(addItem(db, teacherMath, DEMO_IDS.batchGnMaths10, { ...base, type: "link", title: "Js", source: "javascript:alert(1)" })).rejects.toThrow(UserError);
    // A chapter of another batch cannot be used.
    await expect(addItem(db, teacherMath, DEMO_IDS.batchGnMaths10, { ...base, type: "video", title: "Misfiled", source: "M7lc1UVf-VE", chapterId: CH.partnership })).rejects.toThrow(/chapter of this batch/);
  });

  it("parses the common YouTube link shapes", () => {
    for (const u of ["M7lc1UVf-VE", "https://www.youtube.com/watch?v=M7lc1UVf-VE&t=3", "https://youtu.be/M7lc1UVf-VE", "https://www.youtube.com/embed/M7lc1UVf-VE", "https://m.youtube.com/shorts/M7lc1UVf-VE", "https://www.youtube.com/live/M7lc1UVf-VE"]) expect(parseYoutubeId(u)).toBe("M7lc1UVf-VE");
    for (const u of ["", "short", "https://evil.example.com/watch?v=M7lc1UVf-VE", "https://www.youtube.com/watch"]) expect(parseYoutubeId(u)).toBeNull();
  });
});

describe("progress, resume and the access log", () => {
  it("saves and resumes the position, completion sticks, and the log stores ids only", async () => {
    await saveProgress(db, DEMO_IDS.student, ITEM.algebraVideo, 125, false);
    expect(await myProgress(db, DEMO_IDS.student, ITEM.algebraVideo)).toEqual({ seconds: 125, completed: false });
    await saveProgress(db, DEMO_IDS.student, ITEM.algebraVideo, 300, true);
    await saveProgress(db, DEMO_IDS.student, ITEM.algebraVideo, 40, false); // rewatching does not un-complete it
    expect(await myProgress(db, DEMO_IDS.student, ITEM.algebraVideo)).toEqual({ seconds: 40, completed: true });
    const lib = await studentLibrary(db, DEMO_IDS.student, DEMO_IDS.batchGnMaths10);
    expect(lib!.chapters[0].items.find((i) => i.id === ITEM.algebraVideo)).toMatchObject({ seconds: 40, completed: true });
    // Progress of one student is not another's.
    expect(await myProgress(db, DEMO_IDS.student2, ITEM.algebraVideo)).toEqual({ seconds: 0, completed: false });
    // Unpublished items accept no progress.
    await expect(saveProgress(db, DEMO_IDS.student, ITEM.draftDpp, 5, false)).rejects.toThrow(AuthzError);
  });

  it("logs student views and downloads (not staff previews) with a hashed IP", async () => {
    const me = studentViewer(DEMO_IDS.student);
    const sc = await scopeFor(DEMO_IDS.student);
    const count = async () => (await db.select().from(s.contentAccessLog).where(eq(s.contentAccessLog.itemId, ITEM.algebraNotes))).length;
    const before = await count();
    await fileLinkFor(db, me, sc, ITEM.algebraNotes, "inline", "203.0.113.9");
    await fileLinkFor(db, me, sc, ITEM.algebraNotes, "attachment", "203.0.113.9");
    expect((await count()) - before).toBe(2);
    await fileLinkFor(db, viewerOf(teacherMath), teacherMath, ITEM.algebraNotes, "inline", "203.0.113.10");
    expect((await count()) - before).toBe(2); // the teacher's preview is not logged
    const rows = await db.select().from(s.contentAccessLog).where(eq(s.contentAccessLog.itemId, ITEM.algebraNotes));
    expect(rows.every((r) => r.userId === DEMO_IDS.student && !r.ipHash.includes("203.0.113"))).toBe(true);
    const lib = await getLibrary(db, teacherMath, DEMO_IDS.batchGnMaths10);
    const row = lib.chapters.flatMap((c) => c.items).find((i) => i.id === ITEM.algebraNotes)!;
    expect(row.views).toBeGreaterThanOrEqual(1);
    expect(row.viewers).toBe(1);
  });
});

describe("branch isolation for all phase 4-5 tables", () => {
  it("timetable, attendance and content never cross branches", async () => {
    // Timetable: the Kalyanpur admin only sees Kalyanpur slots; a teacher only their batches.
    expect((await listSlots(db, adminKalyanpur)).every((x) => x.branchId === DEMO_IDS.kalyanpur)).toBe(true);
    expect(await listSlots(db, adminKalyanpur, { branchId: DEMO_IDS.geeta })).toEqual([]);
    expect((await listSlots(db, teacherPhysics)).every((x) => x.batchId === DEMO_IDS.batchGnScience12 || x.batchId === DEMO_IDS.batchKdBank)).toBe(true);
    expect((await listSlots(db, owner)).some((x) => x.branchId === DEMO_IDS.geeta)).toBe(true);
    expect((await listSlotsForBatches(db, [DEMO_IDS.batchKpCommerce12])).length).toBeGreaterThan(0);
    // Attendance: no sheet, report or save across branches.
    await expect(getSheet(db, adminKalyanpur, DEMO_IDS.batchGnMaths10, today)).rejects.toThrow(AuthzError);
    await expect(monthlyReport(db, adminKalyanpur, DEMO_IDS.batchGnMaths10, today.slice(0, 7))).rejects.toThrow(AuthzError);
    await expect(saveSheet(db, adminKalyanpur, DEMO_IDS.batchGnMaths10, today, { absentIds: [], lateIds: [] })).rejects.toThrow(AuthzError);
    expect((await attendanceOverview(db, adminKalyanpur)).every((o) => o.batch.branchId === DEMO_IDS.kalyanpur)).toBe(true);
    // Student attendance and progress rows carry their own branch id.
    const sheetRows = await db.select().from(s.attendanceSheets);
    const batchBr = new Map((await db.select().from(s.batches)).map((b) => [b.id, b.branchId]));
    expect(sheetRows.every((x) => batchBr.get(x.batchId) === x.branchId)).toBe(true);
    const monthly = await db.select().from(s.attendanceMonthly);
    expect(monthly.every((m) => batchBr.get(m.batchId) === m.branchId)).toBe(true);
    const progress = await db.select().from(s.contentProgress);
    const items = await db.select().from(s.contentItems);
    const ib = new Map(items.map((i) => [i.id, i.branchId]));
    expect(progress.every((p) => ib.get(p.itemId) === p.branchId)).toBe(true);
    const logs = await db.select().from(s.contentAccessLog);
    expect(logs.every((l) => ib.get(l.itemId) === l.branchId)).toBe(true);
    const chs = await db.select().from(s.chapters);
    const batchBranch = new Map((await db.select().from(s.batches)).map((b) => [b.id, b.branchId]));
    expect(chs.every((c) => batchBranch.get(c.batchId) === c.branchId)).toBe(true);
    expect(items.every((i) => batchBranch.get(i.batchId) === i.branchId)).toBe(true);
  });
});

describe("R2 request signing", () => {
  it("reproduces AWS's published S3 presigned-URL example signature", () => {
    const url = presignGet({ accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1", host: "examplebucket.s3.amazonaws.com", path: "/test.txt", expiresSeconds: 86400, now: new Date("2013-05-24T00:00:00Z") });
    expect(url).toContain("X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");
  });

  it("builds a 10 minute R2 link with the bucket in the path", () => {
    const url = new URL(presignGet({ accessKeyId: "k", secretAccessKey: "s", region: "auto", host: "acct.r2.cloudflarestorage.com", path: "/bucket/batch/b1/f.pdf", expiresSeconds: 600, extra: { "response-content-disposition": 'inline; filename="x.pdf"' } }));
    expect(url.host).toBe("acct.r2.cloudflarestorage.com");
    expect(url.pathname).toBe("/bucket/batch/b1/f.pdf");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("600");
    expect(url.searchParams.get("response-content-disposition")).toContain("inline");
  });
});
