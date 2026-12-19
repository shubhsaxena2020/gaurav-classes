/**
 * Phase D: session-level attendance. Sheets attach to occurrences, only exceptions are stored, the monthly summary equals a recomputation from
 * the raw rows, cancelled classes never count, the extra-class toggle, the migration of old per-batch data, and the landing page's query count.
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { createStudent, enrolStudent } from "@/server/students";
import { createBatch } from "@/server/academic";
import {
  attendanceByStudent,
  attendanceOverview,
  attendancePercent,
  getSheet,
  monthlyReport,
  monthOf,
  recentMarks,
  saveSheet,
  type SaveInput,
} from "@/server/attendance";
import { attendanceReport } from "@/server/reports";
import { addExtraClass, cancelOccurrence } from "@/server/occurrences";
import { addDays, todayIST } from "@/lib/money";

let db: DB;
let admin: Scope;
const today = todayIST();
let seq = 0;

async function scopeFor(id: string) {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("seed user missing");
  return makeScope(u);
}

/** A fresh Geeta batch with `n` students who joined on `joinedOn`. */
async function batchWith(n: number, joinedOn = "2025-12-01") {
  seq++;
  const batch = await createBatch(db, admin, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: `PD Batch ${seq}`, timing: "", startDate: null, endDate: null, capacity: 100, teacherIds: [] });
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const st = await createStudent(db, admin, { branchId: DEMO_IDS.geeta, name: `PD${seq} Pupil ${String(i).padStart(2, "0")}`, phone: `9${String(400000000 + seq * 1000 + i)}`, guardianName: "", guardianPhone: "", className: "", school: "" });
    await enrolStudent(db, admin, { studentId: st.id, batchId: batch.id, joinedOn });
    ids.push(st.id);
  }
  return { batchId: batch.id, ids };
}

/** A past class for a batch, inserted directly (the clash rules and the "no past changes" rules are phase B's business). */
async function pastClass(batchId: string, date: string, startMin: number, status: "scheduled" | "cancelled" | "rescheduled" = "scheduled") {
  const [o] = await db.insert(s.timetableOccurrences).values({ slotId: null, batchId, branchId: DEMO_IDS.geeta, date, startMin, endMin: startMin + 45, status }).returning();
  return o;
}

type Tally = { classes: number; present: number; late: number; absent: number; leave: number; medical: number };
/** The summary recomputed from the raw rows with plain JavaScript, independent of the SQL that maintains the table. */
async function recompute(batchId: string, month: string) {
  const sheets = (await db.select().from(s.attendanceSheets).where(eq(s.attendanceSheets.batchId, batchId))).filter((x) => x.counts && x.sheetDate.startsWith(month));
  const exc = sheets.length ? await db.select().from(s.attendanceExceptions).where(inArray(s.attendanceExceptions.sheetId, sheets.map((x) => x.id))) : [];
  const code = new Map(exc.map((e) => [`${e.sheetId}:${e.studentId}`, e.code]));
  const enrolled = await db
    .select({ studentId: s.enrolments.studentId, joinedOn: s.enrolments.joinedOn })
    .from(s.enrolments)
    .innerJoin(s.students, eq(s.students.id, s.enrolments.studentId))
    .where(and(eq(s.enrolments.batchId, batchId), eq(s.enrolments.status, "active"), eq(s.students.active, true)));
  const out = new Map<string, Tally>();
  for (const e of enrolled) {
    const t: Tally = { classes: 0, present: 0, late: 0, absent: 0, leave: 0, medical: 0 };
    for (const sh of sheets) {
      if (e.joinedOn > sh.sheetDate) continue;
      t.classes++;
      t[code.get(`${sh.id}:${e.studentId}`) ?? "present"]++;
    }
    if (t.classes) out.set(e.studentId, t);
  }
  return out;
}
async function stored(batchId: string, month: string) {
  const rows = await db.select().from(s.attendanceMonthly).where(and(eq(s.attendanceMonthly.batchId, batchId), eq(s.attendanceMonthly.month, month)));
  return new Map(rows.map((r) => [r.studentId, { classes: r.classes, present: r.present, late: r.late, absent: r.absent, leave: r.leave, medical: r.medical } as Tally]));
}
const sheetsOf = (batchId: string) => db.select().from(s.attendanceSheets).where(eq(s.attendanceSheets.batchId, batchId));
const excOf = async (batchId: string) => {
  const sh = await sheetsOf(batchId);
  return sh.length ? db.select().from(s.attendanceExceptions).where(inArray(s.attendanceExceptions.sheetId, sh.map((x) => x.id))) : [];
};

beforeAll(async () => {
  db = await createTestDb("multi");
  admin = await scopeFor(DEMO_IDS.adminGeeta);
}, 120_000);

describe("percentage rule", () => {
  it("late, leave and medical count as attended; only absent counts against; no classes is null", () => {
    expect(attendancePercent(7, 1, 2)).toBe(80);
    expect(attendancePercent(6, 0, 4)).toBe(60);
    expect(attendancePercent(6, 1, 1, 1, 1)).toBe(90);
    expect(attendancePercent(0, 0, 0, 0, 0)).toBeNull();
    expect(attendancePercent(0, 0, 0, 3, 2)).toBe(100);
  });
});

describe("exceptions-only storage", () => {
  it("row count tracks absentees, not students", async () => {
    const { batchId, ids } = await batchWith(40);
    const r = await saveSheet(db, admin, batchId, "2026-01-05", { absentIds: [ids[0], ids[1]], lateIds: [ids[2]], leaveIds: [ids[3]], medicalIds: [ids[4]] });
    expect(r).toMatchObject({ present: 35, absent: 2, late: 1, leave: 1, medical: 1 });
    const [sheet] = await sheetsOf(batchId);
    expect(sheet.rosterSize).toBe(40);
    expect(await excOf(batchId)).toHaveLength(5); // 5 non-present, not 40
    // Ten more classes, two absentees each: 20 more rows, not 400.
    for (let d = 6; d <= 15; d++) await saveSheet(db, admin, batchId, `2026-01-${String(d).padStart(2, "0")}`, { absentIds: [ids[d], ids[d + 1]], lateIds: [] });
    expect(await sheetsOf(batchId)).toHaveLength(11);
    expect(await excOf(batchId)).toHaveLength(25);
    // Re-saving replaces: back to nobody absent means no rows for that class.
    await saveSheet(db, admin, batchId, "2026-01-05", { absentIds: [], lateIds: [] });
    expect(await excOf(batchId)).toHaveLength(20);
    expect(await sheetsOf(batchId)).toHaveLength(11);
    // The sheet still reads back as everyone present, with the leave and medical codes round-tripping.
    await saveSheet(db, admin, batchId, "2026-01-16", { absentIds: [], lateIds: [], leaveIds: [ids[7]], medicalIds: [ids[8]] });
    const again = await getSheet(db, admin, batchId, "2026-01-16");
    expect(again.saved).toBe(true);
    expect(again.rows.filter((x) => x.status !== "present").map((x) => x.status).sort()).toEqual(["leave", "medical"]);
    expect(again.rows).toHaveLength(40);
  });

  it("marking 40 students is far under 30 seconds", async () => {
    const { batchId, ids } = await batchWith(40);
    const t0 = Date.now();
    await getSheet(db, admin, batchId, "2026-01-05");
    await saveSheet(db, admin, batchId, "2026-01-05", { absentIds: ids.slice(0, 6), lateIds: ids.slice(6, 9) });
    expect(Date.now() - t0).toBeLessThan(30_000);
  });

  it("refuses a student on two lists and a student outside the batch", async () => {
    const { batchId, ids } = await batchWith(3);
    await expect(saveSheet(db, admin, batchId, "2026-01-05", { absentIds: [ids[0]], lateIds: [], leaveIds: [ids[0]] })).rejects.toThrow(/both/);
    const other = (await batchWith(1)).ids[0];
    await expect(saveSheet(db, admin, batchId, "2026-01-05", { absentIds: [], lateIds: [], medicalIds: [other] })).rejects.toThrow(/not in this batch/);
    expect(await sheetsOf(batchId)).toHaveLength(0);
  });
});

describe("monthly summary", () => {
  it("equals the value recomputed from the raw rows, through saves, re-saves, late joiners and an excluded class", async () => {
    const { batchId, ids } = await batchWith(6, "2025-12-01");
    // A student who joins on the 12th only counts the classes from then on.
    const late = await createStudent(db, admin, { branchId: DEMO_IDS.geeta, name: `PD Joiner ${seq}`, phone: `9${String(499000000 + seq)}`, guardianName: "", guardianPhone: "", className: "", school: "" });
    await enrolStudent(db, admin, { studentId: late.id, batchId, joinedOn: "2026-01-12" });
    const days = Array.from({ length: 14 }, (_, i) => `2026-01-${String(i + 5).padStart(2, "0")}`);
    const plan: SaveInput[] = days.map((_, i) => ({
      absentIds: i % 3 === 0 ? [ids[0], ids[1]] : i % 5 === 0 ? [ids[2]] : [],
      lateIds: i % 4 === 0 ? [ids[3]] : [],
      leaveIds: i === 2 ? [ids[4]] : [],
      medicalIds: i === 6 || i === 7 ? [ids[5], ids[4]] : [],
    }));
    for (let i = 0; i < days.length; i++) await saveSheet(db, admin, batchId, days[i], plan[i]);
    // Re-save two of them with different marks, and mark one class as not counting.
    await saveSheet(db, admin, batchId, days[0], { absentIds: [], lateIds: [ids[0]] });
    await saveSheet(db, admin, batchId, days[3], { absentIds: [ids[5]], lateIds: [] });
    await saveSheet(db, admin, batchId, days[8], { absentIds: [], lateIds: [], leaveIds: [late.id] }); // the 13th: the joiner is on the roster
    await db.update(s.attendanceSheets).set({ counts: false }).where(and(eq(s.attendanceSheets.batchId, batchId), eq(s.attendanceSheets.sheetDate, days[10])));
    await saveSheet(db, admin, batchId, days[11], { absentIds: [ids[1]], lateIds: [] });
    const want = await recompute(batchId, "2026-01");
    const got = await stored(batchId, "2026-01");
    expect(got).toEqual(want);
    expect(want.size).toBe(7);
    // The report reads the same numbers, and the percentage follows the rule.
    const rep = await monthlyReport(db, admin, batchId, "2026-01");
    for (const r of rep.rows) {
      const t = want.get(r.studentId)!;
      expect(r.total).toBe(t.classes);
      expect(r.percent).toBe(attendancePercent(t.present, t.late, t.absent, t.leave, t.medical));
      expect(r.present + r.late + r.absent + r.leave + r.medical).toBe(r.total);
    }
    expect(want.get(late.id)!.classes).toBeLessThan(want.get(ids[0])!.classes);
    // Per-student view and the batch-wide report agree with it too.
    const one = await attendanceByStudent(db, ids[0], "2026-01");
    expect(one).toHaveLength(1);
    expect(one[0]).toMatchObject({ batchId, classes: want.get(ids[0])!.classes, absent: want.get(ids[0])!.absent });
    const all = await attendanceReport(db, admin, { month: "2026-01" });
    expect(all.rows.filter((r) => r.batchId === batchId)).toHaveLength(7);
  });

  it("a month with no sheets has no rows, and other months stay separate", async () => {
    const { batchId, ids } = await batchWith(2);
    await saveSheet(db, admin, batchId, "2026-02-27", { absentIds: [ids[0]], lateIds: [] });
    await saveSheet(db, admin, batchId, "2026-03-02", { absentIds: [], lateIds: [] });
    expect(await stored(batchId, "2026-02")).toEqual(await recompute(batchId, "2026-02"));
    expect((await stored(batchId, "2026-03")).get(ids[0])).toMatchObject({ classes: 1, absent: 0 });
    expect((await monthlyReport(db, admin, batchId, "2026-04")).rows).toEqual([]);
  });
});

describe("cancelled classes never count", () => {
  it("they have no sheet and stay out of the denominator, while the month still says how many were left out", async () => {
    const { batchId, ids } = await batchWith(4);
    const dates = ["2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06"];
    const kept = [];
    for (const d of dates) kept.push(await pastClass(batchId, d, 600));
    const cancelled = [await pastClass(batchId, "2026-03-09", 600, "cancelled"), await pastClass(batchId, "2026-03-10", 600, "cancelled")];
    const moved = await pastClass(batchId, "2026-03-11", 600, "rescheduled");
    for (let i = 0; i < kept.length; i++) await saveSheet(db, admin, batchId, dates[i], { absentIds: i === 0 ? [ids[0]] : [], lateIds: [], occurrenceId: kept[i].id });
    for (const c of [...cancelled, moved]) {
      const sheet = await getSheet(db, admin, batchId, c.date, c.id);
      expect(sheet.blocked).toBeTruthy();
      expect(sheet.rows).toEqual([]);
      await expect(saveSheet(db, admin, batchId, c.date, { absentIds: [], lateIds: [], occurrenceId: c.id })).rejects.toThrow(/cancelled|moved/);
    }
    expect(await sheetsOf(batchId)).toHaveLength(5);
    const rep = await monthlyReport(db, admin, batchId, "2026-03");
    expect(rep.sessions).toBe(5);
    expect(rep.cancelled).toBe(3); // two cancelled and one moved away: explained, not counted
    const r0 = rep.rows.find((r) => r.studentId === ids[0])!;
    expect(r0.total).toBe(5);
    expect(r0.percent).toBe(80); // 4 of 5, not 4 of 8
    expect(rep.rows.find((r) => r.studentId === ids[1])!.percent).toBe(100);
  });

  it("cancelling a class that already has a sheet is refused, and a cancelled class today cannot be marked", async () => {
    const { batchId } = await batchWith(2, addDays(today, -3));
    const x = await addExtraClass(db, admin, { batchId, date: today, start: "23:20", end: "23:50", room: "", teacherId: null, reasonCode: "" });
    await saveSheet(db, admin, batchId, today, { absentIds: [], lateIds: [], occurrenceId: x.occurrenceId });
    await expect(cancelOccurrence(db, admin, { occurrenceId: x.occurrenceId, reasonCode: "other" })).rejects.toThrow(/Attendance was already marked/);
    const y = await addExtraClass(db, admin, { batchId, date: today, start: "22:00", end: "22:30", room: "", teacherId: null, reasonCode: "" });
    await cancelOccurrence(db, admin, { occurrenceId: y.occurrenceId, reasonCode: "weather" });
    await expect(saveSheet(db, admin, batchId, today, { absentIds: [], lateIds: [], occurrenceId: y.occurrenceId })).rejects.toThrow(/cancelled/);
    expect(await sheetsOf(batchId)).toHaveLength(1);
  });
});

describe("one sheet per class", () => {
  it("two classes of one batch on one day have two sheets and the picker moves on to the unmarked one", async () => {
    const { batchId, ids } = await batchWith(3, addDays(today, -3));
    const a = await addExtraClass(db, admin, { batchId, date: today, start: "20:00", end: "20:30", room: "", teacherId: null, reasonCode: "" });
    const b = await addExtraClass(db, admin, { batchId, date: today, start: "21:00", end: "21:30", room: "", teacherId: null, reasonCode: "" });
    const first = await getSheet(db, admin, batchId, today);
    expect(first.occurrenceId).toBe(a.occurrenceId);
    expect(first.classes.map((c) => c.id)).toEqual([a.occurrenceId, b.occurrenceId]);
    await saveSheet(db, admin, batchId, today, { absentIds: [ids[0]], lateIds: [] }); // no class named: the first unmarked one
    const next = await getSheet(db, admin, batchId, today);
    expect(next.occurrenceId).toBe(b.occurrenceId);
    expect(next.classes.map((c) => c.marked)).toEqual([true, false]);
    await saveSheet(db, admin, batchId, today, { absentIds: [ids[1]], lateIds: [] });
    const sheets = await sheetsOf(batchId);
    expect(sheets.map((x) => x.occurrenceId).sort()).toEqual([a.occurrenceId, b.occurrenceId].sort());
    // Reading each class shows its own marks.
    expect((await getSheet(db, admin, batchId, today, a.occurrenceId)).rows.find((r) => r.studentId === ids[0])!.status).toBe("absent");
    expect((await getSheet(db, admin, batchId, today, b.occurrenceId)).rows.find((r) => r.studentId === ids[0])!.status).toBe("present");
    expect((await monthlyReport(db, admin, batchId, monthOf(today))).sessions).toBe(2);
    // A class id from another day is refused.
    await expect(getSheet(db, admin, batchId, addDays(today, -1), a.occurrenceId)).rejects.toThrow(/not on this date/);
  });

  it("saving completes only that class", async () => {
    const { batchId } = await batchWith(1, addDays(today, -3));
    const a = await addExtraClass(db, admin, { batchId, date: today, start: "18:00", end: "18:30", room: "", teacherId: null, reasonCode: "" });
    const b = await addExtraClass(db, admin, { batchId, date: today, start: "19:00", end: "19:30", room: "", teacherId: null, reasonCode: "" });
    await saveSheet(db, admin, batchId, today, { absentIds: [], lateIds: [], occurrenceId: b.occurrenceId });
    const st = async (id: string) => (await db.select().from(s.timetableOccurrences).where(eq(s.timetableOccurrences.id, id)))[0].status;
    expect(await st(b.occurrenceId)).toBe("completed");
    expect(await st(a.occurrenceId)).toBe("extra");
  });
});

describe("extra classes and the attendance toggle", () => {
  it("an extra class counts by default; one created with the toggle off keeps its sheet but stays out of the percentage", async () => {
    const { batchId, ids } = await batchWith(2, addDays(today, -3));
    const counted = await addExtraClass(db, admin, { batchId, date: today, start: "17:00", end: "17:30", room: "", teacherId: null, reasonCode: "" });
    const free = await addExtraClass(db, admin, { batchId, date: today, start: "17:40", end: "18:10", room: "", teacherId: null, reasonCode: "", countsForAttendance: false });
    const flags = Object.fromEntries((await db.select().from(s.timetableOccurrences).where(inArray(s.timetableOccurrences.id, [counted.occurrenceId, free.occurrenceId]))).map((o) => [o.id, o.countsForAttendance]));
    expect(flags).toEqual({ [counted.occurrenceId]: true, [free.occurrenceId]: false });
    expect((await getSheet(db, admin, batchId, today, free.occurrenceId)).counts).toBe(false);
    await saveSheet(db, admin, batchId, today, { absentIds: [], lateIds: [], occurrenceId: counted.occurrenceId });
    await saveSheet(db, admin, batchId, today, { absentIds: [ids[0]], lateIds: [], occurrenceId: free.occurrenceId });
    const month = monthOf(today);
    const rep = await monthlyReport(db, admin, batchId, month);
    expect(rep.sessions).toBe(1);
    expect(rep.notCounted).toBe(1);
    const r0 = rep.rows.find((r) => r.studentId === ids[0])!;
    expect(r0).toMatchObject({ total: 1, absent: 0, percent: 100 }); // the absence in the excluded class does not touch the percentage
    expect(await stored(batchId, month)).toEqual(await recompute(batchId, month));
    // The excluded sheet is still stored, with its absentee.
    const sheets = await sheetsOf(batchId);
    expect(sheets).toHaveLength(2);
    expect((await excOf(batchId)).map((e) => e.studentId)).toEqual([ids[0]]);
  });
});

describe("student views", () => {
  it("leave and medical show up with the right codes and do not lower the percentage", async () => {
    const { batchId, ids } = await batchWith(2);
    const days = ["2026-04-06", "2026-04-07", "2026-04-08", "2026-04-09"];
    await saveSheet(db, admin, batchId, days[0], { absentIds: [ids[0]], lateIds: [] });
    await saveSheet(db, admin, batchId, days[1], { absentIds: [], lateIds: [ids[0]] });
    await saveSheet(db, admin, batchId, days[2], { absentIds: [], lateIds: [], leaveIds: [ids[0]] });
    await saveSheet(db, admin, batchId, days[3], { absentIds: [], lateIds: [], medicalIds: [ids[0]] });
    const [mine] = await attendanceByStudent(db, ids[0], "2026-04");
    expect(mine).toMatchObject({ classes: 4, present: 0, late: 1, absent: 1, leave: 1, medical: 1, percent: 75 });
    const recent = await recentMarks(db, ids[0], 4);
    expect(recent.map((r) => r.status)).toEqual(["medical", "leave", "late", "absent"]);
    const other = await recentMarks(db, ids[1], 4);
    expect(other.every((r) => r.status === "present")).toBe(true);
  });
});

describe("landing page", () => {
  it("runs the same number of queries for 3 batches and for 30", async () => {
    let n = 0;
    const counted = new Proxy(db, {
      get(t, p, r) {
        if (p === "select" || p === "execute" || p === "selectDistinct") n++;
        return Reflect.get(t, p, r);
      },
    }) as DB;
    const teacher = await scopeFor(DEMO_IDS.teacherMath);
    const before = (await attendanceOverview(counted, teacher)).length;
    const small = n;
    expect(before).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < 30; i++) await batchWith(0);
    n = 0;
    const big = (await attendanceOverview(counted, admin)).length;
    expect(big).toBeGreaterThan(30);
    expect(n).toBe(small); // a fixed number of queries, whatever the number of batches
    expect(n).toBeLessThanOrEqual(4);
  });

  it("marks today, counts low students from the summary, and narrows by name", async () => {
    const { batchId, ids } = await batchWith(2, addDays(today, -3));
    await saveSheet(db, admin, batchId, today, { absentIds: [ids[0]], lateIds: [] });
    const rows = await attendanceOverview(db, admin);
    const mine = rows.find((r) => r.batch.id === batchId)!;
    expect(mine).toMatchObject({ markedToday: true, sessions: 1, lowCount: 1 });
    const { attendanceOverviewPage } = await import("@/server/attendance");
    const found = await attendanceOverviewPage(db, admin, today, { q: `pd batch ${seq}`, limit: 5 });
    expect(found.rows.map((r) => r.batch.id)).toContain(batchId);
    expect(found.total).toBeGreaterThanOrEqual(1);
    expect((await attendanceOverviewPage(db, admin, today, { limit: 3 })).rows).toHaveLength(3);
  });
});

describe("migration 0008: old per-batch data moves forward and stays readable", () => {
  const backfill = () => {
    const text = readFileSync("drizzle/0008_phase_d_attendance.sql", "utf8");
    return text
      .slice(text.indexOf("-- BACKFILL"))
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  };
  const run = async () => {
    for (const stmt of backfill()) await db.execute(sql.raw(stmt));
  };

  it("copies old sheets (keeping ids), keeps only non-present marks, attaches to the class, rebuilds the summary, and is safe to run twice", async () => {
    const { batchId, ids } = await batchWith(4);
    const occ = await pastClass(batchId, "2026-05-04", 540);
    const mk = async (date: string, marks: ("present" | "absent" | "late")[]) => {
      const [sess] = await db.insert(s.attendanceSessions).values({ branchId: DEMO_IDS.geeta, batchId, sessionDate: date, markedBy: DEMO_IDS.teacherMath, markedByName: "Old Teacher" }).returning();
      await db.insert(s.attendanceMarks).values(marks.map((status, i) => ({ sessionId: sess.id, studentId: ids[i], branchId: DEMO_IDS.geeta, status })));
      return sess;
    };
    const s1 = await mk("2026-05-04", ["absent", "present", "late", "present"]);
    const s2 = await mk("2026-05-05", ["present", "present", "absent", "absent"]);
    await run();
    await run();
    const sheets = await sheetsOf(batchId);
    expect(sheets.map((x) => x.id).sort()).toEqual([s1.id, s2.id].sort());
    const a = sheets.find((x) => x.id === s1.id)!;
    expect(a).toMatchObject({ occurrenceId: occ.id, rosterSize: 4, markedByName: "Old Teacher", counts: true });
    expect(sheets.find((x) => x.id === s2.id)!.occurrenceId).toBeNull(); // no class generated for that day: an unscheduled sheet, still counted
    const exc = await excOf(batchId);
    expect(exc).toHaveLength(4); // sheet 1: one absent, one late; sheet 2: two absent; the present marks are not carried over
    expect(exc.filter((e) => e.sheetId === s1.id).map((e) => `${e.studentId === ids[0] ? "A" : "L"}`).sort()).toEqual(["A", "L"]);
    expect((await db.select().from(s.timetableOccurrences).where(eq(s.timetableOccurrences.id, occ.id)))[0].status).toBe("completed");
    expect(await stored(batchId, "2026-05")).toEqual(await recompute(batchId, "2026-05"));
    expect((await stored(batchId, "2026-05")).get(ids[0])).toMatchObject({ classes: 2, absent: 1, present: 1 });
    // The old tables are untouched and still readable.
    expect(await db.select().from(s.attendanceMarks).where(eq(s.attendanceMarks.sessionId, s1.id))).toHaveLength(4);
    expect(await db.select().from(s.attendanceSessions).where(eq(s.attendanceSessions.batchId, batchId))).toHaveLength(2);
    // The new screens read the migrated sheets.
    const sheet = await getSheet(db, admin, batchId, "2026-05-04");
    expect(sheet.saved).toBe(true);
    expect(sheet.rows.map((r) => r.status)).toEqual(expect.arrayContaining(["absent", "late", "present"]));
  });
});
