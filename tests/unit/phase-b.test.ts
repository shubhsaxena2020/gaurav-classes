/**
 * Phase B: occurrences + exceptions. Generator idempotency, the clash matrix (weekly slot vs every one-off change),
 * cancel / move / extra / substitute / room change, revert, attendance rules, audit, scoping, student view.
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { createStudent, enrolStudent } from "@/server/students";
import { createBatch, setBatchActive } from "@/server/academic";
import { getSheet, saveSheet } from "@/server/attendance";
import { addSlot, findClashes, placementClashes, removeSlot, type ExistingSlot, type PlacedRow } from "@/server/timetable";
import {
  addExtraClass,
  attendanceBlock,
  canPlace,
  cancelOccurrence,
  changeRoom,
  ensureOccurrences,
  listExceptions,
  listOccurrences,
  occurrencesForBatches,
  rescheduleOccurrence,
  revertException,
  substituteTeacher,
} from "@/server/occurrences";
import { homeClasses, todaysClasses, upcomingChanges } from "@/server/family";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, todayIST } from "@/lib/money";

let db: DB;
let owner: Scope;
let adminGeeta: Scope;
let adminKalyanpur: Scope;
let teacherMath: Scope;
let teacherPhysics: Scope;
const today = todayIST();

async function scopeFor(id: string) {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("seed user missing");
  return makeScope(u);
}

/** The n-th Sunday from at least a week away. The demo timetable has no Sunday classes, so these dates start empty. */
function sunday(n: number) {
  let d = addDays(today, 7);
  while ((new Date(`${d}T00:00:00Z`).getUTCDay() || 7) !== 7) d = addDays(d, 1);
  return addDays(d, 7 * n);
}
const SUN = 7;

type Fix = { batchId: string; slotId: string };
let seq = 0;
/** A fresh Geeta batch with one Sunday slot and the given teacher/room/time. */
async function fixture(opts: { teacher: string | null; room: string; start: string; end: string; branchId?: string; sc?: Scope }): Promise<Fix> {
  seq++;
  const sc = opts.sc ?? adminGeeta;
  const branchId = opts.branchId ?? DEMO_IDS.geeta;
  const batch = await createBatch(db, sc, { branchId, programmeId: DEMO_IDS.progJunior, name: `PB Batch ${seq}`, timing: "", startDate: null, endDate: null, capacity: 30, teacherIds: opts.teacher ? [opts.teacher] : [] });
  const slot = await addSlot(db, sc, { batchId: batch.id, weekday: SUN, start: opts.start, end: opts.end, room: opts.room, teacherId: opts.teacher, subject: "PB" });
  return { batchId: batch.id, slotId: slot.id };
}

const occOn = async (batchId: string, date: string) => {
  await ensureOccurrences(db, { from: date, to: date });
  const rows = await db.select().from(s.timetableOccurrences).where(and(eq(s.timetableOccurrences.batchId, batchId), eq(s.timetableOccurrences.date, date)));
  return rows;
};
const one = async (batchId: string, date: string) => {
  const rows = await occOn(batchId, date);
  expect(rows).toHaveLength(1);
  return rows[0];
};
const auditActions = async (entityId: string) => (await db.select().from(s.auditLog).where(eq(s.auditLog.entityId, entityId))).map((a) => a.action);

let TM = "";
let TP = "";
let tn = 0;

beforeAll(async () => {
  db = await createTestDb(true);
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  adminKalyanpur = await scopeFor(DEMO_IDS.adminKalyanpur);
}, 120_000);

// Every test gets its own two teachers, so Sunday fixtures of different tests never clash through a shared teacher.
// TM works at Geeta Nagar; TP at Geeta Nagar and Kakadeo (a teacher at two branches, for the cross-branch rules).
beforeEach(async () => {
  tn++;
  const mk = async (name: string, branches: string[]) => {
    const [u] = await db.insert(s.users).values({ role: "teacher", name, phone: `96${String(10000000 + tn * 10 + branches.length)}`, passwordHash: "x" }).returning();
    await db.insert(s.userBranches).values(branches.map((branchId) => ({ userId: u.id, branchId })));
    return u.id;
  };
  TM = await mk(`PB Math ${tn}`, [DEMO_IDS.geeta]);
  TP = await mk(`PB Physics ${tn}`, [DEMO_IDS.geeta, DEMO_IDS.kakadeo]);
  teacherMath = await scopeFor(TM);
  teacherPhysics = await scopeFor(TP);
});

describe("generator", () => {
  it("is idempotent: running it again, or concurrently, adds nothing", async () => {
    const f = await fixture({ teacher: TM, room: "G-1", start: "06:00", end: "07:00" });
    const from = sunday(0);
    const to = addDays(from, 27);
    await ensureOccurrences(db, { from, to });
    const count = async () => (await db.select({ n: sql<number>`count(*)::int` }).from(s.timetableOccurrences).where(eq(s.timetableOccurrences.slotId, f.slotId)))[0].n;
    expect(await count()).toBe(4); // four Sundays in 28 days
    await ensureOccurrences(db, { from, to });
    await Promise.all([ensureOccurrences(db, { from, to }), ensureOccurrences(db, { from, to }), ensureOccurrences(db, { from: addDays(from, 7), to })]);
    expect(await count()).toBe(4);
  });

  it("never overwrites a changed occurrence when it runs again", async () => {
    const f = await fixture({ teacher: TM, room: "G-2", start: "06:00", end: "07:00" });
    const d = sunday(1);
    const o = await one(f.batchId, d);
    await changeRoom(db, adminGeeta, { occurrenceId: o.id, room: "G-2 new", reasonCode: "" });
    await ensureOccurrences(db, { from: d, to: d });
    expect((await one(f.batchId, d)).room).toBe("G-2 new");
  });

  it("copies the slot, respects a batch start date and skips closed batches and removed slots", async () => {
    const f = await fixture({ teacher: TM, room: "G-3", start: "05:00", end: "05:30" });
    const d0 = sunday(0);
    const o = await one(f.batchId, d0);
    expect([o.startMin, o.endMin, o.room, o.teacherId, o.status, o.source, o.slotId]).toEqual([300, 330, "G-3", TM, "scheduled", "template", f.slotId]);
    // Start date after the first Sunday: no class that day.
    await db.update(s.batches).set({ startDate: addDays(d0, 1) }).where(eq(s.batches.id, f.batchId));
    await db.delete(s.timetableOccurrences).where(eq(s.timetableOccurrences.batchId, f.batchId));
    expect(await occOn(f.batchId, d0)).toHaveLength(0);
    expect(await occOn(f.batchId, addDays(d0, 7))).toHaveLength(1);
    // Closed batch: nothing new.
    await setBatchActive(db, adminGeeta, f.batchId, false);
    expect(await occOn(f.batchId, sunday(3))).toHaveLength(0);
    await setBatchActive(db, adminGeeta, f.batchId, true);
    // Removing the weekly slot drops its untouched upcoming classes and stops new ones.
    await removeSlot(db, adminGeeta, f.slotId);
    expect(await occOn(f.batchId, addDays(d0, 7))).toHaveLength(0);
    expect(await occOn(f.batchId, sunday(5))).toHaveLength(0);
  });
});

describe("clash matrix: one rule set for weekly slots and every one-off change", () => {
  const base = { branchId: "b1", batchId: "bx", teacherId: "t1" as string | null, room: "R1", startMin: 600, endMin: 660 };
  const other = (o: Partial<PlacedRow> = {}): PlacedRow => ({ id: "e1", branchId: "b1", batchId: "by", batchName: "Other Batch", teacherName: "Ms T", teacherId: "t2", room: "R2", startMin: 600, endMin: 660, ...o });
  const cases: { name: string; cand?: Partial<typeof base>; e?: Partial<PlacedRow>; kinds: string[] }[] = [
    { name: "no overlap", e: { startMin: 660, endMin: 720 }, kinds: [] },
    { name: "touching before", e: { startMin: 540, endMin: 600 }, kinds: [] },
    { name: "partial overlap, nothing shared", e: { startMin: 630, endMin: 700 }, kinds: [] },
    { name: "same batch", e: { batchId: "bx" }, kinds: ["batch"] },
    { name: "same teacher, same branch", e: { teacherId: "t1" }, kinds: ["teacher"] },
    { name: "same teacher, other branch", e: { teacherId: "t1", branchId: "b2" }, kinds: ["teacher"] },
    { name: "same room, same branch", e: { room: "r1" }, kinds: ["room"] },
    { name: "same room name, other branch", e: { room: "R1", branchId: "b2" }, kinds: [] },
    { name: "empty room never clashes", cand: { room: "" }, e: { room: "" }, kinds: [] },
    { name: "candidate without a teacher never clashes on teacher", cand: { teacherId: null }, e: { teacherId: null }, kinds: [] },
    { name: "batch + teacher + room together", e: { batchId: "bx", teacherId: "t1", room: "R1" }, kinds: ["batch", "teacher", "room"] },
  ];
  for (const c of cases) {
    it(`${c.name}: same verdict for a weekly slot and a dated class`, () => {
      const cand = { ...base, ...c.cand };
      const e = other(c.e);
      const dated = placementClashes(cand, e, "Sun 5 Jan 2031").map((x) => x.kind);
      const slot = findClashes({ ...cand, weekday: 7 }, [{ ...e, weekday: 7 } as ExistingSlot]).map((x) => x.kind);
      expect(dated).toEqual(c.kinds);
      expect(slot).toEqual(dated);
    });
  }

  it("never names a batch of another branch", () => {
    const msg = placementClashes({ ...base }, other({ teacherId: "t1", branchId: "b2", batchName: "Secret Batch" }), "x").map((c) => c.message).join(" ");
    expect(msg).not.toContain("Secret Batch");
  });

  // The same verdicts through the database, for each kind of one-off change.
  describe("through the database", () => {
    it("move: batch, teacher (any branch) and room clashes are refused, free time is accepted", async () => {
      const a = await fixture({ teacher: TM, room: "M-1", start: "08:00", end: "09:00" });
      const b = await fixture({ teacher: TM, room: "M-2", start: "10:00", end: "11:00" });
      const d = sunday(0);
      const oa = await one(a.batchId, d);
      // teacher is busy with batch b at 10:00-11:00
      await expect(rescheduleOccurrence(db, adminGeeta, { occurrenceId: oa.id, date: d, start: "10:30", end: "11:30", reasonCode: "other" })).rejects.toThrow(/already teaches/);
      // batch clash: a second class of the same batch overlapping (via a template slot, then a move onto it)
      await addSlot(db, adminGeeta, { batchId: a.batchId, weekday: SUN, start: "13:00", end: "14:00", room: "M-9", teacherId: null, subject: "" });
      await expect(rescheduleOccurrence(db, adminGeeta, { occurrenceId: oa.id, date: d, start: "13:30", end: "14:30", reasonCode: "other" })).rejects.toThrow(/This batch already has a class/);
      // room clash with batch b's room M-2
      await expect(rescheduleOccurrence(db, adminGeeta, { occurrenceId: oa.id, date: d, start: "10:30", end: "11:30", room: "m-2", reasonCode: "other" })).rejects.toThrow(/already teaches|already used/);
      // touching is fine, and the class's own old time is ignored (move 08:00-09:00 to 08:30-09:30)
      await expect(rescheduleOccurrence(db, adminGeeta, { occurrenceId: oa.id, date: d, start: "08:30", end: "09:30", reasonCode: "other" })).resolves.toBeTruthy();
    });

    it("extra class: same rules", async () => {
      const a = await fixture({ teacher: TM, room: "X-1", start: "08:00", end: "09:00" });
      const d = sunday(0);
      await expect(addExtraClass(db, adminGeeta, { batchId: a.batchId, date: d, start: "08:30", end: "09:30", room: "", teacherId: null, reasonCode: "" })).rejects.toThrow(/This batch already has a class/);
      await expect(addExtraClass(db, adminGeeta, { batchId: a.batchId, date: d, start: "21:00", end: "22:00", room: "X-1", teacherId: TM, reasonCode: "" })).resolves.toBeTruthy();
      // another batch, same teacher and room as the extra class just placed
      const b = await fixture({ teacher: TM, room: "X-2", start: "16:00", end: "17:00" });
      await expect(addExtraClass(db, adminGeeta, { batchId: b.batchId, date: d, start: "21:30", end: "22:30", room: "x-1", teacherId: null, reasonCode: "" })).rejects.toThrow(/Room "X-1" is already used/);
      await expect(addExtraClass(db, adminGeeta, { batchId: b.batchId, date: d, start: "21:30", end: "22:30", room: "", teacherId: TM, reasonCode: "" })).rejects.toThrow(/already teaches/);
    });

    it("substitute: the new teacher is checked across branches, the old teacher is freed", async () => {
      const g = await fixture({ teacher: TM, room: "S-1", start: "08:00", end: "09:00" });
      const k = await fixture({ teacher: TP, room: "S-K", start: "08:30", end: "09:30", branchId: DEMO_IDS.kakadeo, sc: owner }); // physics also teaches at Kakadeo
      const d = sunday(0);
      const og = await one(g.batchId, d);
      await expect(substituteTeacher(db, adminGeeta, { occurrenceId: og.id, teacherId: TP, reasonCode: "teacher_leave" })).rejects.toThrow(/another branch/);
      // Physics is busy at Kakadeo; Math is free once the substitution moves the class away from him? Swap k's teacher to Math: Math is busy at g (08:00-09:00) -> clash.
      const ok = await one(k.batchId, d);
      await expect(substituteTeacher(db, owner, { occurrenceId: ok.id, teacherId: TM, reasonCode: "teacher_leave" })).rejects.toThrow(UserError); // math is not a teacher of the Kakadeo branch
    });

    it("room change: only the same branch's rooms clash", async () => {
      const a = await fixture({ teacher: TM, room: "RC-1", start: "08:00", end: "09:00" });
      const b = await fixture({ teacher: TP, room: "RC-2", start: "08:00", end: "09:00" });
      const d = sunday(0);
      const oa = await one(a.batchId, d);
      await expect(changeRoom(db, adminGeeta, { occurrenceId: oa.id, room: "rc-2", reasonCode: "" })).rejects.toThrow(/Room "RC-2" is already used/);
      await expect(changeRoom(db, adminGeeta, { occurrenceId: oa.id, room: "RC-3", reasonCode: "" })).resolves.toBeTruthy();
      void b;
    });

    it("canPlace on a date with no classes yet generates and then checks them", async () => {
      const a = await fixture({ teacher: TM, room: "CP-1", start: "08:00", end: "09:00" });
      const far = sunday(6);
      expect(await db.select().from(s.timetableOccurrences).where(and(eq(s.timetableOccurrences.batchId, a.batchId), eq(s.timetableOccurrences.date, far)))).toHaveLength(0);
      const clashes = await canPlace(db, { date: far, branchId: DEMO_IDS.geeta, batchId: "00000000-0000-4000-8000-0000000000aa", teacherId: TM, room: "", startMin: 8 * 60 + 30, endMin: 9 * 60 + 30 });
      expect(clashes.map((c) => c.kind)).toEqual(["teacher"]);
    });

    it("a weekly slot is refused when it would collide with a one-off class in the next four weeks", async () => {
      const a = await fixture({ teacher: TM, room: "W-1", start: "08:00", end: "09:00" });
      const d = sunday(0);
      await addExtraClass(db, adminGeeta, { batchId: a.batchId, date: d, start: "18:00", end: "19:00", room: "W-X", teacherId: TM, reasonCode: "" });
      const b = await createBatch(db, adminGeeta, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: "PB Weekly Late", timing: "", startDate: null, endDate: null, capacity: 10, teacherIds: [TM] });
      await expect(addSlot(db, adminGeeta, { batchId: b.id, weekday: SUN, start: "18:30", end: "19:30", room: "", teacherId: TM, subject: "" })).rejects.toThrow(/already teaches/);
      await expect(addSlot(db, adminGeeta, { batchId: b.id, weekday: SUN, start: "19:00", end: "20:00", room: "", teacherId: TM, subject: "" })).resolves.toBeTruthy();
    });
  });
});

describe("cancel", () => {
  it("needs a reason, marks the class cancelled, gives it no attendance sheet, and writes an audit row", async () => {
    const f = await fixture({ teacher: TM, room: "C-1", start: "08:00", end: "09:00" });
    const d = sunday(0);
    const o = await one(f.batchId, d);
    await expect(cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "" })).rejects.toThrow(/reason/);
    await expect(cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "not-a-reason" })).rejects.toThrow(/reason/);
    const r = await cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "teacher_leave", note: "fever" });
    const after = await one(f.batchId, d);
    expect(after.status).toBe("cancelled");
    expect(after.version).toBe(o.version + 1);
    expect(await auditActions(r.exceptionId)).toEqual(["timetable.cancel"]);
    // No attendance sheet: reading says why, saving is refused.
    expect(await attendanceBlock(db, f.batchId, d)).toMatch(/cancelled/);
    const sheet = await getSheet(db, adminGeeta, f.batchId, d);
    expect(sheet.blocked).toMatch(/cancelled/);
    expect(sheet.rows).toEqual([]);
    await expect(cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "other" })).rejects.toThrow(/already cancelled/);
  });

  it("a cancelled class today cannot be marked; reverting it opens the sheet again", async () => {
    // A class today (extra class with no clash) so saveSheet's "no future date" rule does not get in the way.
    seq++;
    const batch = await createBatch(db, adminGeeta, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: `PB Today ${seq}`, timing: "", startDate: null, endDate: null, capacity: 10, teacherIds: [] });
    const st = await createStudent(db, adminGeeta, { branchId: DEMO_IDS.geeta, name: `PB Pupil ${seq}`, phone: `9${String(300000000 + seq)}`, guardianName: "", guardianPhone: "", className: "", school: "" });
    await enrolStudent(db, adminGeeta, { studentId: st.id, batchId: batch.id, joinedOn: addDays(today, -3) });
    const x = await addExtraClass(db, adminGeeta, { batchId: batch.id, date: today, start: "23:00", end: "23:30", room: "", teacherId: null, reasonCode: "" });
    const c = await cancelOccurrence(db, adminGeeta, { occurrenceId: x.occurrenceId, reasonCode: "weather" });
    await expect(saveSheet(db, adminGeeta, batch.id, today, { absentIds: [], lateIds: [] })).rejects.toThrow(/cancelled/);
    expect((await db.select().from(s.attendanceSheets).where(and(eq(s.attendanceSheets.batchId, batch.id), eq(s.attendanceSheets.sheetDate, today)))).length).toBe(0);
    await revertException(db, adminGeeta, c.exceptionId);
    const saved = await saveSheet(db, adminGeeta, batch.id, today, { absentIds: [], lateIds: [] });
    expect(saved.present).toBe(1);
    // Saving the sheet completes the class; it can then no longer be cancelled.
    expect((await one(batch.id, today)).status).toBe("completed");
    await expect(cancelOccurrence(db, adminGeeta, { occurrenceId: x.occurrenceId, reasonCode: "other" })).rejects.toThrow(/Attendance was already marked/);
  });

  it("past classes cannot be changed", async () => {
    const f = await fixture({ teacher: null, room: "", start: "04:00", end: "04:30" });
    const past = addDays(today, -7);
    const [o] = await db.insert(s.timetableOccurrences).values({ slotId: null, batchId: f.batchId, branchId: DEMO_IDS.geeta, date: past, startMin: 240, endMin: 270 }).returning();
    await expect(cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "other" })).rejects.toThrow(/in the past/);
  });
});

describe("move (reschedule)", () => {
  it("cancels the original with a link, creates the new class, and revert restores the original", async () => {
    const f = await fixture({ teacher: TM, room: "RS-1", start: "08:00", end: "09:00" });
    const d = sunday(0);
    const nd = sunday(1);
    const o = await one(f.batchId, d);
    const r = await rescheduleOccurrence(db, adminGeeta, { occurrenceId: o.id, date: nd, start: "15:00", end: "16:00", reasonCode: "exam" });
    const orig = await one(f.batchId, d);
    expect(orig.status).toBe("rescheduled");
    const moved = (await db.select().from(s.timetableOccurrences).where(eq(s.timetableOccurrences.id, r.newOccurrenceId)))[0];
    expect([moved.date, moved.startMin, moved.endMin, moved.room, moved.teacherId, moved.status, moved.source, moved.movedFromId, moved.slotId]).toEqual([nd, 900, 960, "RS-1", TM, "scheduled", "exception", o.id, null]);
    // Sheets: none on the original date, allowed on the new one.
    expect(await attendanceBlock(db, f.batchId, d)).toMatch(/moved/);
    expect(await attendanceBlock(db, f.batchId, nd)).toBeNull();
    expect(await auditActions(r.exceptionId)).toEqual(["timetable.reschedule"]);
    // Template generation does not recreate the original or duplicate the moved class.
    await ensureOccurrences(db, { from: d, to: nd });
    expect(await occOn(f.batchId, d)).toHaveLength(1);
    expect(await occOn(f.batchId, nd)).toHaveLength(2); // the Sunday template class of that week and the moved class
    // Revert.
    await revertException(db, adminGeeta, r.exceptionId);
    const back = await one(f.batchId, d);
    expect([back.status, back.startMin, back.room, back.teacherId]).toEqual(["scheduled", 480, "RS-1", TM]);
    expect((await db.select().from(s.timetableOccurrences).where(eq(s.timetableOccurrences.id, r.newOccurrenceId))).length).toBe(0);
    expect(await auditActions(r.exceptionId)).toEqual(["timetable.reschedule", "timetable.revert"]);
    await expect(revertException(db, adminGeeta, r.exceptionId)).rejects.toThrow(/already undone/);
  });

  it("validates date and time, and refuses a no-op or the past", async () => {
    const f = await fixture({ teacher: null, room: "", start: "08:00", end: "09:00" });
    const o = await one(f.batchId, sunday(0));
    await expect(rescheduleOccurrence(db, adminGeeta, { occurrenceId: o.id, date: "2026-02-31", start: "10:00", end: "11:00", reasonCode: "other" })).rejects.toThrow(/valid date/);
    await expect(rescheduleOccurrence(db, adminGeeta, { occurrenceId: o.id, date: addDays(today, -1), start: "10:00", end: "11:00", reasonCode: "other" })).rejects.toThrow(/today or a later/);
    await expect(rescheduleOccurrence(db, adminGeeta, { occurrenceId: o.id, date: sunday(0), start: "11:00", end: "10:00", reasonCode: "other" })).rejects.toThrow(/end after/);
    await expect(rescheduleOccurrence(db, adminGeeta, { occurrenceId: o.id, date: sunday(0), start: "08:00", end: "09:00", reasonCode: "other" })).rejects.toThrow(/already has/);
    await expect(rescheduleOccurrence(db, adminGeeta, { occurrenceId: o.id, date: sunday(0), start: "10:00", end: "11:00", reasonCode: "" })).rejects.toThrow(/reason/);
  });
});

describe("extra class", () => {
  it("adds a one-off class and revert removes it", async () => {
    const f = await fixture({ teacher: TM, room: "EX-1", start: "08:00", end: "09:00" });
    const d = sunday(0);
    const r = await addExtraClass(db, adminGeeta, { batchId: f.batchId, date: d, start: "12:00", end: "13:00", room: "EX-2", teacherId: TM, subject: "Doubt class", reasonCode: "exam" });
    const rows = await occOn(f.batchId, d);
    const extra = rows.find((x) => x.id === r.occurrenceId)!;
    expect([extra.status, extra.source, extra.slotId, extra.subject]).toEqual(["extra", "exception", null, "Doubt class"]);
    expect(await auditActions(r.exceptionId)).toEqual(["timetable.extra"]);
    await revertException(db, adminGeeta, r.exceptionId);
    expect((await occOn(f.batchId, d)).map((x) => x.id)).not.toContain(r.occurrenceId);
    await expect(addExtraClass(db, adminGeeta, { batchId: f.batchId, date: d, start: "12:00", end: "13:00", room: "", teacherId: TP, reasonCode: "" })).rejects.toThrow(/not assigned/);
    await expect(addExtraClass(db, adminKalyanpur, { batchId: f.batchId, date: d, start: "12:00", end: "13:00", room: "", teacherId: null, reasonCode: "" })).rejects.toThrow(/Batch not found/);
  });
});

describe("substitute and room change: revert restores", () => {
  it("swaps the teacher and back", async () => {
    const f = await fixture({ teacher: TM, room: "SB-1", start: "08:00", end: "09:00" });
    const d = sunday(0);
    const o = await one(f.batchId, d);
    // physics teaches at Geeta too
    const r = await substituteTeacher(db, adminGeeta, { occurrenceId: o.id, teacherId: TP, reasonCode: "teacher_leave" });
    expect((await one(f.batchId, d)).teacherId).toBe(TP);
    // The original teacher is free for that time now.
    expect((await canPlace(db, { date: d, branchId: DEMO_IDS.geeta, batchId: "00000000-0000-4000-8000-0000000000aa", teacherId: TM, room: "", startMin: 480, endMin: 540 })).map((c) => c.kind)).toEqual([]);
    await expect(substituteTeacher(db, adminGeeta, { occurrenceId: o.id, teacherId: TP, reasonCode: "other" })).rejects.toThrow(/already takes/);
    await expect(substituteTeacher(db, adminGeeta, { occurrenceId: o.id, teacherId: DEMO_IDS.parent, reasonCode: "other" })).rejects.toThrow(/teacher of this branch/);
    await revertException(db, adminGeeta, r.exceptionId);
    expect((await one(f.batchId, d)).teacherId).toBe(TM);
  });

  it("changes the room and back; only the newest change on a class can be undone", async () => {
    const f = await fixture({ teacher: TM, room: "RM-1", start: "08:00", end: "09:00" });
    const d = sunday(0);
    const o = await one(f.batchId, d);
    const a = await changeRoom(db, adminGeeta, { occurrenceId: o.id, room: "RM-2", reasonCode: "room_unavailable" });
    const b = await substituteTeacher(db, adminGeeta, { occurrenceId: o.id, teacherId: TP, reasonCode: "illness" });
    await expect(revertException(db, adminGeeta, a.exceptionId)).rejects.toThrow(/later change/);
    await revertException(db, adminGeeta, b.exceptionId);
    await revertException(db, adminGeeta, a.exceptionId);
    const back = await one(f.batchId, d);
    expect([back.room, back.teacherId]).toEqual(["RM-1", TM]);
    const list = await listExceptions(db, adminGeeta, {});
    expect(list.filter((x) => [a.exceptionId, b.exceptionId].includes(x.id)).every((x) => x.status === "reverted" && !x.revertable)).toBe(true);
  });

  it("refuses to revert a cancel when the slot has been taken meanwhile", async () => {
    const a = await fixture({ teacher: TM, room: "RV-1", start: "08:00", end: "09:00" });
    const d = sunday(0);
    const o = await one(a.batchId, d);
    const c = await cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "weather" });
    const b = await createBatch(db, adminGeeta, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: "PB Thief", timing: "", startDate: null, endDate: null, capacity: 10, teacherIds: [TM] });
    await addExtraClass(db, adminGeeta, { batchId: b.id, date: d, start: "08:00", end: "09:00", room: "RV-1", teacherId: TM, reasonCode: "" });
    await expect(revertException(db, adminGeeta, c.exceptionId)).rejects.toThrow(/Clash/);
    expect((await one(a.batchId, d)).status).toBe("cancelled");
  });

  it("cannot be changed once attendance was marked", async () => {
    seq++;
    const batch = await createBatch(db, adminGeeta, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: `PB Marked ${seq}`, timing: "", startDate: null, endDate: null, capacity: 10, teacherIds: [] });
    const st = await createStudent(db, adminGeeta, { branchId: DEMO_IDS.geeta, name: `PB Pupil ${seq}`, phone: `9${String(300000000 + seq)}`, guardianName: "", guardianPhone: "", className: "", school: "" });
    await enrolStudent(db, adminGeeta, { studentId: st.id, batchId: batch.id, joinedOn: addDays(today, -3) });
    // An occurrence exists for today, a sheet is saved for it, and a later change is refused.
    const [o] = await db.insert(s.timetableOccurrences).values({ slotId: null, batchId: batch.id, branchId: DEMO_IDS.geeta, date: today, startMin: 1300, endMin: 1330, source: "exception", status: "extra" }).returning();
    await saveSheet(db, adminGeeta, batch.id, today, { absentIds: [], lateIds: [] });
    await expect(changeRoom(db, adminGeeta, { occurrenceId: o.id, room: "Z", reasonCode: "" })).rejects.toThrow(/already (been )?marked/);
  });
});

describe("who may do what", () => {
  it("branch isolation: another branch's admin cannot see or change a class", async () => {
    const f = await fixture({ teacher: TM, room: "ISO-1", start: "08:00", end: "09:00" });
    const o = await one(f.batchId, sunday(0));
    await expect(cancelOccurrence(db, adminKalyanpur, { occurrenceId: o.id, reasonCode: "other" })).rejects.toThrow(/Class not found/);
    await expect(changeRoom(db, adminKalyanpur, { occurrenceId: o.id, room: "Q", reasonCode: "" })).rejects.toThrow(/Class not found/);
    const seen = await listOccurrences(db, adminKalyanpur, { from: sunday(0), to: sunday(0) });
    expect(seen.every((x) => x.branchId === DEMO_IDS.kalyanpur)).toBe(true);
    const ex = await cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "other" });
    await expect(revertException(db, adminKalyanpur, ex.exceptionId)).rejects.toThrow(/Change not found/);
  });

  it("a teacher may change their own classes but not arrange a substitute or touch another teacher's class", async () => {
    const mine = await fixture({ teacher: TM, room: "T-1", start: "08:00", end: "09:00" });
    const theirs = await fixture({ teacher: TP, room: "T-2", start: "10:00", end: "11:00" });
    const d = sunday(0);
    const om = await one(mine.batchId, d);
    const ot = await one(theirs.batchId, d);
    await expect(substituteTeacher(db, teacherMath, { occurrenceId: om.id, teacherId: TP, reasonCode: "other" })).rejects.toThrow(AuthzError);
    await expect(cancelOccurrence(db, teacherMath, { occurrenceId: ot.id, reasonCode: "other" })).rejects.toThrow(AuthzError);
    const c = await cancelOccurrence(db, teacherMath, { occurrenceId: om.id, reasonCode: "illness" });
    // Teachers see only their own classes and changes, and can undo only their own changes.
    const seen = await listOccurrences(db, teacherMath, { from: d, to: d });
    expect(seen.map((x) => x.id)).toContain(om.id);
    expect(seen.map((x) => x.id)).not.toContain(ot.id);
    const theirCancel = await cancelOccurrence(db, adminGeeta, { occurrenceId: ot.id, reasonCode: "other" });
    await expect(revertException(db, teacherMath, theirCancel.exceptionId)).rejects.toThrow(/Change not found|your own/);
    await expect(revertException(db, teacherMath, c.exceptionId)).resolves.toBeTruthy();
  });

  it("students and parents get nothing from the staff functions", async () => {
    const student = makeScope((await loadAuthedUser(db, DEMO_IDS.student))!);
    const f = await fixture({ teacher: null, room: "", start: "08:00", end: "09:00" });
    const o = await one(f.batchId, sunday(0));
    await expect(cancelOccurrence(db, student, { occurrenceId: o.id, reasonCode: "other" })).rejects.toThrow(/Class not found|only change/);
    expect(await listOccurrences(db, student, { from: sunday(0), to: sunday(0) })).toEqual([]);
    expect(await listExceptions(db, student, {})).toEqual([]);
  });
});

describe("what students and parents see", () => {
  it("shows cancelled, moved, extra, substitute and room changes with badges, and live=false for cancelled classes", async () => {
    const f = await fixture({ teacher: TM, room: "V-1", start: "08:00", end: "09:00" });
    const d0 = sunday(0);
    const d1 = sunday(1);
    const d2 = sunday(2);
    const d3 = sunday(3);
    const o0 = await one(f.batchId, d0);
    const o1 = await one(f.batchId, d1);
    const o2 = await one(f.batchId, d2);
    const o3 = await one(f.batchId, d3);
    await cancelOccurrence(db, adminGeeta, { occurrenceId: o0.id, reasonCode: "holiday" });
    await rescheduleOccurrence(db, adminGeeta, { occurrenceId: o1.id, date: d1, start: "14:00", end: "15:00", reasonCode: "exam" });
    await substituteTeacher(db, adminGeeta, { occurrenceId: o2.id, teacherId: TP, reasonCode: "teacher_leave" });
    await changeRoom(db, adminGeeta, { occurrenceId: o3.id, room: "V-9", reasonCode: "room_unavailable" });
    await addExtraClass(db, adminGeeta, { batchId: f.batchId, date: d3, start: "18:00", end: "19:00", room: "", teacherId: null, subject: "Revision", reasonCode: "" });
    const rows = await occurrencesForBatches(db, [f.batchId], d0, d3);
    const by = (id: string) => rows.find((r) => r.id === id)!;
    expect(by(o0.id).live).toBe(false);
    expect(by(o0.id).badges[0]).toMatchObject({ kind: "cancelled" });
    expect(by(o0.id).badges[0].text).toContain("Holiday");
    expect(by(o1.id).live).toBe(false);
    expect(by(o1.id).badges[0].text).toMatch(/^Moved to .* 14:00-15:00/);
    const movedNew = rows.find((r) => r.date === d1 && r.startMin === 840)!;
    expect(movedNew.live).toBe(true);
    expect(movedNew.badges.map((b) => b.kind)).toEqual(["moved"]);
    expect(by(o2.id).badges.map((b) => b.kind)).toEqual(["substitute"]);
    expect(by(o3.id).badges.map((b) => b.kind)).toEqual(["room"]);
    expect(rows.find((r) => r.subject === "Revision")!.badges.map((b) => b.kind)).toEqual(["extra"]);
  });

  it("todaysClasses (student home) reads occurrences: a cancelled class for today is badged, not silently dropped", async () => {
    const kid = { studentId: DEMO_IDS.stuDemo, branchId: DEMO_IDS.geeta, name: "x", phone: "x", batchIds: [DEMO_IDS.batchGnMaths10] };
    const monday = (() => { let d = addDays(today, 1); while ((new Date(`${d}T00:00:00Z`).getUTCDay() || 7) !== 1) d = addDays(d, 1); return d; })();
    const at = new Date(`${monday}T05:00:00Z`);
    const before = await todaysClasses(db, kid, at);
    expect(before.map((c) => c.batchName)).toEqual(["Class 10 Morning"]);
    const o = await one(DEMO_IDS.batchGnMaths10, monday);
    await cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "weather" });
    const after = await todaysClasses(db, kid, at);
    expect(after).toHaveLength(1);
    expect(after[0].live).toBe(false);
    expect(after[0].badges[0].kind).toBe("cancelled");
  });

  it("homeClasses (one read) returns exactly what todaysClasses and upcomingChanges return separately", async () => {
    const kid = { studentId: DEMO_IDS.stuDemo, branchId: DEMO_IDS.geeta, name: "x", phone: "x", batchIds: [DEMO_IDS.batchGnMaths10] };
    const monday = (() => { let d = addDays(today, 14); while ((new Date(`${d}T00:00:00Z`).getUTCDay() || 7) !== 1) d = addDays(d, 1); return d; })();
    const at = new Date(`${monday}T05:00:00Z`);
    // a cancelled class later in the week, so the "changes" list is not empty
    const wed = await one(DEMO_IDS.batchGnMaths10, addDays(monday, 2));
    await cancelOccurrence(db, adminGeeta, { occurrenceId: wed.id, reasonCode: "weather" });
    const one_ = await homeClasses(db, kid, at);
    expect(one_.classes.map((c) => c.id)).toEqual((await todaysClasses(db, kid, at)).map((c) => c.id));
    expect(one_.changes.map((c) => c.id)).toEqual((await upcomingChanges(db, kid, at)).map((c) => c.id));
    expect(one_.changes.map((c) => c.id)).toContain(wed.id);
  });
});

describe("audit and listing", () => {
  it("every kind of change leaves exactly one audit row with ids only, and the change list marks the newest as revertable", async () => {
    const f = await fixture({ teacher: TM, room: "AU-1", start: "08:00", end: "09:00" });
    const d = sunday(0);
    const o = await one(f.batchId, d);
    const a = await changeRoom(db, adminGeeta, { occurrenceId: o.id, room: "AU-2", reasonCode: "room_unavailable", note: "AC broken" });
    const b = await cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "weather" });
    const rows = await db.select().from(s.auditLog).where(sql`${s.auditLog.entityId} in (${a.exceptionId}, ${b.exceptionId})`);
    expect(rows.map((r) => r.action).sort()).toEqual(["timetable.cancel", "timetable.room"]);
    for (const r of rows) {
      expect(JSON.stringify(r.details)).not.toContain("AC broken");
      expect(r.branchId).toBe(DEMO_IDS.geeta);
      expect(r.userName).toBe(adminGeeta.userName);
    }
    const list = await listExceptions(db, adminGeeta, {});
    const la = list.find((x) => x.id === a.exceptionId)!;
    const lb = list.find((x) => x.id === b.exceptionId)!;
    expect(lb.revertable).toBe(true);
    expect(la.revertable).toBe(false);
    expect(la.note).toBe("AC broken");
  });
});
