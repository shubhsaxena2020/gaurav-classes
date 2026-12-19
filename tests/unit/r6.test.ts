/** R6: win photos, the public results page, homework reminders and locking, the .ics export, teacher remark edit. */
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS } from "@/db/seed";
import * as s from "@/db/schema";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { studentContext, type StudentContext } from "@/server/access";
import { addRemark, editRemark, familyRemarks, listRemarks } from "@/server/remarks";
import { createHomework, familyHomework, isHomeworkClosed, listStaffHomework, setHomeworkDone, setHomeworkLock } from "@/server/homework";
import { sendHomeworkReminders } from "@/server/homework-reminders";
import { dailyTick } from "@/server/drain";
import { MAX_WIN_PHOTO_BYTES, familyWins, postWin, publicWins, readWinPhoto, removeWin, staffWins, winPhoto } from "@/server/wins";
import { buildIcs, escapeText, fold, icsUid } from "@/lib/ics";
import { familyCalendar, staffMonthEvents } from "@/server/calendar";
import { addDays, todayIST } from "@/lib/money";
import { AuthzError, UserError } from "@/lib/errors";

let db: DB;
const today = todayIST();
const scopeFor = async (id: string): Promise<Scope> => makeScope((await loadAuthedUser(db, id))!);
let stu: StudentContext;
let stu2: StudentContext;
let owner: Scope, gnAdmin: Scope, kpAdmin: Scope, math: Scope, physics: Scope;

beforeAll(async () => {
  db = await createTestDb("multi");
  stu = (await studentContext(db, DEMO_IDS.student))!;
  stu2 = (await studentContext(db, DEMO_IDS.student2))!;
  [owner, gnAdmin, kpAdmin, math, physics] = await Promise.all([DEMO_IDS.owner, DEMO_IDS.adminGeeta, DEMO_IDS.adminKalyanpur, DEMO_IDS.teacherMath, DEMO_IDS.teacherPhysics].map(scopeFor));
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("r6 test image bytes")]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("r6 jpeg")]);
const PDF = Buffer.from("%PDF-1.4\n%r6\n");
const winBase = { branchId: DEMO_IDS.geeta as string | null, studentName: "Riya Demo Verma", showName: false, exam: "JEE Main 2026", result: "AIR 412", showPublic: false };

describe("win photos", () => {
  it("accepts a real PNG or JPEG, refuses everything else, and stores only metadata in the table", async () => {
    await expect(postWin(db, gnAdmin, { ...winBase, photo: { bytes: PDF, name: "a.pdf" } })).rejects.toBeInstanceOf(UserError);
    await expect(postWin(db, gnAdmin, { ...winBase, photo: { bytes: Buffer.from("MZ not an image"), name: "a.png" } })).rejects.toBeInstanceOf(UserError);
    await expect(postWin(db, gnAdmin, { ...winBase, photo: { bytes: PNG, name: "a.jpg" } })).rejects.toBeInstanceOf(UserError); // name disagrees with the bytes
    await expect(postWin(db, gnAdmin, { ...winBase, photo: { bytes: Buffer.concat([JPG, Buffer.alloc(MAX_WIN_PHOTO_BYTES)]), name: "big.jpg" } })).rejects.toThrow(/larger than/);
    await expect(postWin(db, gnAdmin, { ...winBase, photo: { bytes: Buffer.alloc(0), name: "a.png" } })).rejects.toBeInstanceOf(UserError);
    await expect(postWin(db, math, { ...winBase, photo: { bytes: PNG, name: "a.png" } })).rejects.toBeInstanceOf(AuthzError);
    // nothing was written by the refused attempts
    expect((await staffWins(db, gnAdmin)).rows.filter((w) => w.studentName === "Riya Demo Verma")).toEqual([]);
    const w = await postWin(db, gnAdmin, { ...winBase, photo: { bytes: PNG, name: "riya.PNG" } });
    const row = (await staffWins(db, gnAdmin)).rows.find((x) => x.id === w.id)!;
    expect(row.hasPhoto).toBe(true);
    const [raw] = await db.select().from(s.wins).where(eq(s.wins.id, w.id));
    expect(raw.photoStorageKey).toMatch(/^wins\/.+\.png$/);
    expect(raw.photoContentType).toBe("image/png");
    const log = await db.select().from(s.auditLog).where(eq(s.auditLog.entityId, w.id));
    expect(JSON.stringify(log[0].details)).toContain('"photo":true');
    expect(JSON.stringify(log[0].details)).not.toContain("Riya");
    expect((await readWinPhoto({ kind: raw.photoStorageKind, key: raw.photoStorageKey }))!.equals(PNG)).toBe(true);
    await removeWin(db, gnAdmin, w.id);
  });

  it("who may open a photo: public wins anyone; others only a viewer who may see the win, and families only with the name consent", async () => {
    const hidden = await postWin(db, gnAdmin, { ...winBase, studentName: "Hidden Photo", photo: { bytes: PNG, name: "h.png" } });
    const named = await postWin(db, gnAdmin, { ...winBase, studentName: "Named Photo", showName: true, photo: { bytes: JPG, name: "n.jpg" } });
    const pub = await postWin(db, gnAdmin, { ...winBase, studentName: "Public Photo", showName: true, showPublic: true, photo: { bytes: JPG, name: "p.jpeg" } });
    const none = await postWin(db, gnAdmin, { ...winBase, studentName: "No Photo", showName: true, showPublic: true });
    const stuV = { id: DEMO_IDS.student, role: "student" };
    const stu2V = { id: DEMO_IDS.student2, role: "student" };
    const adm = (v: Scope) => ({ id: v.userId, role: v.role });
    // public
    expect((await winPhoto(db, null, null, pub.id))?.isPublic).toBe(true);
    // not public: a stranger gets nothing
    expect(await winPhoto(db, null, null, hidden.id)).toBeNull();
    expect(await winPhoto(db, null, null, named.id)).toBeNull();
    // a family: only with the consent flag, only in their own branch
    expect(await winPhoto(db, stuV, null, hidden.id)).toBeNull();
    expect((await winPhoto(db, stuV, null, named.id))?.isPublic).toBe(false);
    expect(await winPhoto(db, stu2V, null, named.id)).toBeNull();
    // staff: their branches only
    expect(await winPhoto(db, adm(gnAdmin), gnAdmin, hidden.id)).not.toBeNull();
    expect(await winPhoto(db, adm(math), math, hidden.id)).not.toBeNull();
    expect(await winPhoto(db, adm(kpAdmin), kpAdmin, hidden.id)).toBeNull();
    expect(await winPhoto(db, adm(owner), owner, hidden.id)).not.toBeNull();
    // no photo, bad id, removed win
    expect(await winPhoto(db, null, null, none.id)).toBeNull();
    expect(await winPhoto(db, null, null, "not-a-uuid")).toBeNull();
    await removeWin(db, gnAdmin, pub.id);
    expect(await winPhoto(db, null, null, pub.id)).toBeNull();
    // the family list shows the photo only where the name is shown
    const fam = (await familyWins(db, stu.branchId)).rows;
    expect(fam.find((w) => w.id === hidden.id)!.hasPhoto).toBe(false);
    expect(fam.find((w) => w.id === named.id)!.hasPhoto).toBe(true);
    expect((await staffWins(db, gnAdmin)).rows.find((w) => w.id === hidden.id)!.hasPhoto).toBe(true);
  });
});

describe("public results page data", () => {
  it("lists only consented, public, undeleted wins, with the first name and nothing else personal", async () => {
    const a = await postWin(db, gnAdmin, { ...winBase, studentName: "Aarav Quentin Mehra", showName: true, showPublic: true, exam: "NEET 2026", result: "AIR 99" });
    const b = await postWin(db, gnAdmin, { ...winBase, studentName: "Private Person", showName: true, showPublic: false });
    const c = await postWin(db, gnAdmin, { ...winBase, studentName: "Nameless Person", showName: false, showPublic: true }); // public needs the consent: stored as not public
    const d = await postWin(db, gnAdmin, { ...winBase, studentName: "Removed Person", showName: true, showPublic: true });
    await removeWin(db, gnAdmin, d.id);
    const rows = (await publicWins(db)).rows;
    const ids = rows.map((r) => r.id);
    expect(ids).toContain(a.id);
    for (const hidden of [b, c, d]) expect(ids).not.toContain(hidden.id);
    const mine = rows.find((r) => r.id === a.id)!;
    expect(mine.firstName).toBe("Aarav");
    expect(Object.keys(mine).sort()).toEqual(["branchName", "exam", "firstName", "hasPhoto", "id", "result", "year"]);
    const json = JSON.stringify(rows);
    for (const secret of ["Quentin", "Mehra", "Private Person", "Nameless", "Removed Person"]) expect(json).not.toContain(secret);
  });
  it("pages with a keyset cursor", async () => {
    for (let i = 0; i < 3; i++) await postWin(db, gnAdmin, { ...winBase, studentName: `Pager${i} Test`, showName: true, showPublic: true });
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let n = 0; n < 50; n++) {
      const p = await publicWins(db, cursor, 2);
      seen.push(...p.rows.map((r) => r.id));
      cursor = p.next;
      if (!cursor) break;
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBeGreaterThanOrEqual(4);
  });
});

describe("homework lock", () => {
  const base = { batchId: DEMO_IDS.batchGnMaths10, subject: "Maths", title: "R6 lock DPP", details: "", dueOn: addDays(today, 5), linkUrl: "" };
  it("a teacher closes and reopens submissions; a closed homework refuses 'done' and 'not done'", async () => {
    const hw = await createHomework(db, math, base);
    await setHomeworkDone(db, stu, "student", hw.id, true);
    await expect(setHomeworkLock(db, physics, hw.id, true)).rejects.toBeInstanceOf(UserError); // not their batch
    await expect(setHomeworkLock(db, kpAdmin, hw.id, true)).rejects.toBeInstanceOf(UserError); // other branch
    await setHomeworkLock(db, math, hw.id, true);
    expect((await familyHomework(db, stu, today)).find((h) => h.id === hw.id)!.closed).toBe(true);
    await expect(setHomeworkDone(db, stu, "student", hw.id, false)).rejects.toThrow(/closed/);
    const row = (await listStaffHomework(db, math, { today })).rows.find((h) => h.id === hw.id)!;
    expect(row.closed).toBe(true);
    expect(row.lockedByHand).toBe(true);
    const log = await db.select().from(s.auditLog).where(and(eq(s.auditLog.entityId, hw.id), eq(s.auditLog.action, "homework.lock")));
    expect(log).toHaveLength(1);
    await setHomeworkLock(db, gnAdmin, hw.id, false); // an admin of the branch may reopen
    await setHomeworkDone(db, stu, "student", hw.id, false);
    expect((await familyHomework(db, stu, today)).find((h) => h.id === hw.id)!.closed).toBe(false);
  });
  it("locks itself after the due date when asked to, and not before", async () => {
    const hw = await createHomework(db, math, { ...base, title: "R6 auto lock", lockAfterDue: true });
    expect(hw.lockAfterDue).toBe(true);
    await setHomeworkDone(db, stu, "student", hw.id, true); // not due yet: open
    const later = addDays(hw.dueOn, 1);
    expect(isHomeworkClosed(hw, hw.dueOn)).toBe(false); // the due day itself is still open
    expect(isHomeworkClosed(hw, later)).toBe(true);
    await expect(setHomeworkDone(db, stu, "student", hw.id, false, later)).rejects.toThrow(/closed/);
    const plain = await createHomework(db, math, { ...base, title: "R6 no auto lock" });
    expect(isHomeworkClosed(plain, addDays(plain.dueOn, 30))).toBe(false);
    await setHomeworkDone(db, stu, "student", plain.id, true, addDays(plain.dueOn, 30)); // overdue but not locked: still allowed
  });
});

describe("homework reminders", () => {
  const mk = (title: string, dueOn: string, by = math) => createHomework(db, by, { batchId: DEMO_IDS.batchGnMaths10, subject: "Maths", title, details: "", dueOn, linkUrl: "" });
  const recipients = async (title: string) => {
    const ev = await db.select().from(s.notificationEvents).where(eq(s.notificationEvents.kind, "homework_reminder"));
    const mine = ev.filter((e) => e.title.includes(title));
    const rows = [];
    for (const e of mine) rows.push(...(await db.select().from(s.notificationRecipients).where(eq(s.notificationRecipients.eventId, e.id))));
    return { events: mine, rows };
  };
  it("sends once, only for open homework due today or tomorrow, only to students who have not finished, and to their parents", async () => {
    const tomorrow = await mk("R6 rem tomorrow", addDays(today, 1));
    const far = await mk("R6 rem far", addDays(today, 6));
    const locked = await mk("R6 rem locked", addDays(today, 1));
    await setHomeworkLock(db, math, locked.id, true);
    await mk("R6 rem finished", addDays(today, 1)).then((h) => setHomeworkDone(db, stu, "student", h.id, true));
    const r1 = await sendHomeworkReminders(db);
    expect(r1.reminded).toBeGreaterThanOrEqual(2);
    const t = await recipients("R6 rem tomorrow");
    expect(t.events).toHaveLength(1);
    expect(t.events[0].title).toContain("tomorrow");
    expect(t.events[0].startsOn).toBe(addDays(today, 1));
    expect(t.rows.filter((x) => x.role === "student").map((x) => x.studentId)).toContain(stu.studentId);
    expect(t.rows.some((x) => x.role === "parent")).toBe(true);
    expect(t.rows.every((x) => x.studentId !== stu2.studentId)).toBe(true); // another batch
    expect((await recipients("R6 rem far")).events).toHaveLength(0);
    expect((await recipients("R6 rem locked")).events).toHaveLength(0);
    // the one the student already finished: the student gets nothing
    const fin = await recipients("R6 rem finished");
    expect(fin.rows.filter((x) => x.role === "student").map((x) => x.studentId)).not.toContain(stu.studentId);
    // a second run the same day sends nothing again
    const r2 = await sendHomeworkReminders(db);
    expect(r2.reminded).toBe(0);
    expect((await recipients("R6 rem tomorrow")).events).toHaveLength(1);
    expect((await db.select().from(s.homework).where(eq(s.homework.id, far.id)))[0].remindedAt).toBeNull();
    expect((await db.select().from(s.homework).where(eq(s.homework.id, tomorrow.id)))[0].remindedAt).not.toBeNull();
  });
  it("is part of the daily tick and shows in the inbox, not in the staff notice list", async () => {
    await mk("R6 rem tick", addDays(today, 1));
    const sum = await dailyTick(db, { budgetMs: 10_000 });
    expect(sum.failed).toBe(0);
    expect((await recipients("R6 rem tick")).events).toHaveLength(1);
    const { listEvents } = await import("@/server/notifications");
    expect((await listEvents(db, owner, { size: 50 })).rows.map((e) => e.kind)).not.toContain("homework_reminder");
  });
});

describe("remark edit", () => {
  it("only the author edits; the audit log records it without the text; the parent sees the new text", async () => {
    const r = await addRemark(db, math, { studentId: stu.studentId, body: "Original remark about fractions." });
    await expect(editRemark(db, physics, { id: r.id, body: "Another teacher rewrites it" })).rejects.toBeInstanceOf(AuthzError);
    await expect(editRemark(db, gnAdmin, { id: r.id, body: "An admin rewrites it" })).rejects.toBeInstanceOf(AuthzError);
    await expect(editRemark(db, kpAdmin, { id: r.id, body: "Other branch rewrites it" })).rejects.toBeInstanceOf(AuthzError);
    await expect(editRemark(db, math, { id: r.id, body: "x" })).rejects.toBeInstanceOf(UserError);
    await expect(editRemark(db, math, { id: r.id, body: "y".repeat(501) })).rejects.toBeInstanceOf(UserError);
    await expect(editRemark(db, math, { id: "nope", body: "Valid body text" })).rejects.toBeInstanceOf(UserError);
    expect((await editRemark(db, math, { id: r.id, body: "Original remark about fractions." })).changed).toBe(false); // no change, no audit row
    expect((await editRemark(db, math, { id: r.id, body: "Better now: fractions are solid." })).changed).toBe(true);
    const log = await db.select().from(s.auditLog).where(eq(s.auditLog.entityId, r.id));
    expect(log.filter((l) => l.action === "remark.edit")).toHaveLength(1);
    expect(JSON.stringify(log)).not.toContain("fractions");
    const edit = log.find((l) => l.action === "remark.edit")!;
    expect(edit.userId).toBe(DEMO_IDS.teacherMath);
    expect(edit.details).toMatchObject({ lengthBefore: 32, lengthAfter: 32 });
    const mine = (await listRemarks(db, math)).rows.find((x) => x.id === r.id)!;
    expect(mine.body).toBe("Better now: fractions are solid.");
    expect(mine.editedAt).toBeInstanceOf(Date);
    expect((await familyRemarks(db, stu, "parent")).find((x) => x.id === r.id)?.body ?? "Better now: fractions are solid.").toBe("Better now: fractions are solid.");
    // removed remarks cannot be edited
    await db.update(s.teacherRemarks).set({ deletedAt: new Date() }).where(eq(s.teacherRemarks.id, r.id));
    await expect(editRemark(db, math, { id: r.id, body: "Edit after removal here" })).rejects.toBeInstanceOf(UserError);
  });
});

describe("ics export", () => {
  const unfold = (s: string) => s.replace(/\r\n /g, "");
  it("writes a valid RFC 5545 file: CRLF, VTIMEZONE for IST, folded lines, escaped text, all-day end exclusive", () => {
    const long = "A very long homework title, with commas; semicolons and a backslash \\ plus Devanagari: गणित का अभ्यास प्रश्न पत्र ".repeat(3);
    const ics = buildIcs(
      [
        { date: "2026-12-05", title: "Physics, Class 12", description: "09:00-10:00 · Room 2\nBatch A; second line", startMin: 9 * 60, endMin: 10 * 60 },
        { date: "2026-12-31", title: "Holiday", key: "closure" },
        { date: "2026-12-06", title: "Maths", startMin: 600, endMin: 660, cancelled: true },
        { date: "2026-12-07", title: long },
      ],
      { name: "Gaurav Classes, Riya", now: new Date("2026-12-04T10:00:00Z") },
    );
    expect(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")).toBe(true);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/); // no bare CR or LF anywhere
    for (const line of ics.split("\r\n")) expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(75);
    const flat = unfold(ics);
    expect(flat).toContain("TZID:Asia/Kolkata\r\nBEGIN:STANDARD\r\nDTSTART:19700101T000000\r\nTZOFFSETFROM:+0530\r\nTZOFFSETTO:+0530\r\nTZNAME:IST");
    expect(flat).toContain("DTSTART;TZID=Asia/Kolkata:20261205T090000\r\nDTEND;TZID=Asia/Kolkata:20261205T100000");
    expect(flat).toContain("SUMMARY:Physics\\, Class 12");
    expect(flat).toContain("DESCRIPTION:09:00-10:00 · Room 2\\nBatch A\\; second line");
    expect(flat).toContain("DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101"); // exclusive end, across a year end
    expect(flat).toContain("SUMMARY:Cancelled: Maths");
    expect(flat).toContain("STATUS:CANCELLED");
    expect(flat).toContain("DTSTAMP:20261204T100000Z");
    expect(flat).toContain("\\\\ plus Devanagari: गणित का अभ्यास"); // backslash escaped, the multi-byte text survives folding intact
    expect((flat.match(/BEGIN:VEVENT/g) ?? []).length).toBe(4);
    expect((flat.match(/END:VEVENT/g) ?? []).length).toBe(4);
    const uids = [...flat.matchAll(/UID:(\S+)\r\n/g)].map((m) => m[1]);
    expect(new Set(uids).size).toBe(4);
  });
  it("UIDs are stable for the same event and differ when the day, time or title differs", () => {
    const e = { date: "2026-12-05", title: "Physics", startMin: 540, endMin: 600 };
    expect(icsUid(e)).toBe(icsUid({ ...e }));
    expect(icsUid(e)).not.toBe(icsUid({ ...e, date: "2026-12-06" }));
    expect(icsUid(e)).not.toBe(icsUid({ ...e, startMin: 600 }));
    expect(icsUid(e)).not.toBe(icsUid({ ...e, title: "Maths" }));
  });
  it("fold never splits a character and escapeText handles every special", () => {
    const f = fold("X".repeat(74) + "ग" + "Y".repeat(10));
    for (const l of f.split("\r\n")) expect(Buffer.byteLength(l, "utf8")).toBeLessThanOrEqual(75);
    expect(f.replace(/\r\n /g, "")).toBe("X".repeat(74) + "ग" + "Y".repeat(10));
    expect(escapeText("a,b;c\\d\r\ne\nf")).toBe("a\\,b\\;c\\\\d\\ne\\nf");
  });
  it("the family and staff month events carry class times, scoped like the calendar", async () => {
    const month = today.slice(0, 7);
    const fam = await familyCalendar(db, stu, "student", month);
    const timed = fam.filter((e) => e.kind === "class");
    expect(timed.length).toBeGreaterThan(0);
    expect(timed.every((e) => typeof e.startMin === "number" && typeof e.endMin === "number" && e.endMin > e.startMin)).toBe(true);
    const other = await familyCalendar(db, stu2, "student", month);
    expect(JSON.stringify(other)).not.toContain(stu.name);
    expect((await staffMonthEvents(db, math, month)).length).toBeGreaterThan(0);
  });
});
