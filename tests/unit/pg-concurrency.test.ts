/**
 * Concurrency against a REAL Postgres server (many genuine connections, real row locks).
 * Runs only when TEST_PG_URL points at a Postgres server where we may create a scratch database,
 * e.g. TEST_PG_URL=postgres://postgres:postgres@localhost:5432/postgres. CI sets it; locally use docker.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/db/schema";
import type { DB } from "@/db";
import { migrations } from "@/db/migrations.generated";
import { seed, DEMO_IDS } from "@/db/seed";
import { makeScope, type Scope } from "@/server/scope";
import { loadAuthedUser } from "@/server/auth-core";
import { createStudent, enrolStudent } from "@/server/students";
import { createBatch } from "@/server/academic";
import { closeCashDay, getCashDay, getLedger, recordPayment, refundPayment, saveFeePlan } from "@/server/fees";
import { addDays, todayIST } from "@/lib/money";
import { addSlot } from "@/server/timetable";
import { cancelOccurrence, ensureOccurrences, rescheduleOccurrence, revertException } from "@/server/occurrences";
import { publishClosure, revertClosure } from "@/server/closures";
import { applyBulk, previewBulk, revertBulk } from "@/server/bulk";
import { getSheet, saveSheet } from "@/server/attendance";
import { linkParent } from "@/server/parents";
import { issueStudentLogin } from "@/server/student-login";
import { createCorrectionRequest, createLeaveRequest, decideRequest, withdrawRequest } from "@/server/requests";
import { getTestForStaff, saveAnswer, startAttempt, submitAttempt } from "@/server/tests";
import { DEMO_TEST_IDS } from "@/db/seed-phase67";
import { submitFeedback } from "@/server/feedback";
import { addUnit } from "@/server/syllabus";
import { rebuildCollectionsDaily, rebuildTestStats, reconcileSummaries } from "@/server/summaries";

const url = process.env.TEST_PG_URL;

describe.skipIf(!url)("real Postgres: concurrency guarantees", () => {
  let admin: ReturnType<typeof postgres>;
  let client: ReturnType<typeof postgres>;
  let dbName = "";
  let db: DB;
  let owner: Scope;
  let gn: Scope;
  let n = 0;

  async function enrolment(totalRupees: number, branchId = DEMO_IDS.geeta) {
    n++;
    const scope = branchId === DEMO_IDS.geeta ? gn : owner;
    const plan = await saveFeePlan(db, scope, { branchId, name: `PG plan ${n}`, totalPaise: totalRupees * 100, gstPercent: 0, instalments: 1, firstDueDays: 0, gapDays: 30 });
    const batch = await createBatch(db, scope, { branchId, programmeId: DEMO_IDS.progJunior, name: `PG batch ${n}`, timing: "", startDate: null, endDate: null, capacity: 100, teacherIds: [] });
    const st = await createStudent(db, scope, { branchId, name: `PG Student ${n}`, phone: `9${String(700000000 + n)}`, guardianName: "", guardianPhone: "", className: "", school: "" });
    const e = await enrolStudent(db, scope, { studentId: st.id, batchId: batch.id, fee: { feePlanId: plan.id, discountPaise: 0, discountReason: "" } });
    return { enrolmentId: e.id, batchId: batch.id };
  }

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} });
    dbName = `gc_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    await admin.unsafe(`create database ${dbName}`);
    const u = new URL(url!);
    u.pathname = `/${dbName}`;
    client = postgres(u.toString(), { max: 16, prepare: false, onnotice: () => {} });
    for (const m of migrations) for (const stmt of m.statements) await client.unsafe(stmt);
    db = drizzle(client, { schema });
    await seed(db, { multiBranch: true });
    const o = await loadAuthedUser(db, DEMO_IDS.owner);
    const g = await loadAuthedUser(db, DEMO_IDS.adminGeeta);
    owner = makeScope(o!);
    gn = makeScope(g!);
  }, 120_000);

  afterAll(async () => {
    await client?.end({ timeout: 5 });
    if (dbName) await admin.unsafe(`drop database if exists ${dbName} with (force)`);
    await admin?.end({ timeout: 5 });
  });

  it("receipt numbers are unique and gap-free per branch across 60 simultaneous payments", async () => {
    const enrs: string[] = [];
    for (let i = 0; i < 6; i++) enrs.push((await enrolment(100000)).enrolmentId);
    const [{ m }] = await db.select({ m: sql<number>`coalesce(max(${schema.payments.receiptNo}), 0)::int` }).from(schema.payments).where(eq(schema.payments.branchId, DEMO_IDS.geeta));
    const rows = await Promise.all(Array.from({ length: 60 }, (_, i) => recordPayment(db, gn, { enrolmentId: enrs[i % 6], amountPaise: 10000, mode: "cash" })));
    const nums = rows.map((r) => r.receiptNo).sort((a, b) => a - b);
    expect(new Set(nums).size).toBe(60);
    expect(nums).toEqual(Array.from({ length: 60 }, (_, i) => m + 1 + i));
  });

  it("occurrences: parallel generator runs add each class once; two admins moving two classes onto one teacher slot: exactly one wins; double cancel: one", async () => {
    n++;
    const mkBatch = async (name: string) => (await createBatch(db, gn, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name, timing: "", startDate: null, endDate: null, capacity: 10, teacherIds: [DEMO_IDS.teacherMath] })).id;
    const b1 = await mkBatch(`PG occ A ${n}`);
    const b2 = await mkBatch(`PG occ B ${n}`);
    await addSlot(db, gn, { batchId: b1, weekday: 7, start: "03:00", end: "04:00", room: "", teacherId: DEMO_IDS.teacherMath, subject: "" });
    await addSlot(db, gn, { batchId: b2, weekday: 7, start: "05:00", end: "06:00", room: "", teacherId: DEMO_IDS.teacherMath, subject: "" });
    const from = addDays(todayIST(), 1);
    const to = addDays(from, 27);
    await Promise.all(Array.from({ length: 8 }, () => ensureOccurrences(db, { from, to })));
    const rows = await db.select().from(schema.timetableOccurrences).where(sql`${schema.timetableOccurrences.batchId} in (${b1}, ${b2})`);
    expect(rows.length).toBe(8); // 4 Sundays x 2 slots
    const sun = rows.filter((r) => r.batchId === b1).sort((a, b) => a.date.localeCompare(b.date))[0].date;
    const a = rows.find((r) => r.batchId === b1 && r.date === sun)!;
    const b = rows.find((r) => r.batchId === b2 && r.date === sun)!;
    const moves = await Promise.allSettled([
      rescheduleOccurrence(db, gn, { occurrenceId: a.id, date: sun, start: "20:00", end: "21:00", reasonCode: "other" }),
      rescheduleOccurrence(db, gn, { occurrenceId: b.id, date: sun, start: "20:30", end: "21:30", reasonCode: "other" }),
    ]);
    expect(moves.filter((m) => m.status === "fulfilled")).toHaveLength(1);
    const other = rows.find((r) => r.batchId === b1 && r.date !== sun)!;
    const cancels = await Promise.allSettled(Array.from({ length: 6 }, () => cancelOccurrence(db, gn, { occurrenceId: other.id, reasonCode: "other" })));
    expect(cancels.filter((c) => c.status === "fulfilled")).toHaveLength(1);
    // Undo runs through postgres.js too (a raw Date parameter once broke it there while PGlite accepted it).
    const won = cancels.find((c) => c.status === "fulfilled") as PromiseFulfilledResult<{ exceptionId: string }>;
    await revertException(db, gn, won.value.exceptionId);
    const [back] = await db.select().from(schema.timetableOccurrences).where(eq(schema.timetableOccurrences.id, other.id));
    expect(back.status).toBe("scheduled");
  });

  it("one form token submitted 12 times at once records exactly one payment", async () => {
    const { enrolmentId } = await enrolment(10000);
    const res = await Promise.all(Array.from({ length: 12 }, () => recordPayment(db, gn, { enrolmentId, amountPaise: 25000, mode: "cash", idempotencyKey: "pg-form-token" })));
    expect(new Set(res.map((r) => r.id)).size).toBe(1);
    expect(res.filter((r) => !r.replayed)).toHaveLength(1);
    expect((await getLedger(db, gn, enrolmentId))!.paidPaise).toBe(25000);
  });

  it("over-payment is blocked under real parallelism: 20 x Rs 300 against Rs 1,000 lets exactly 3 through", async () => {
    const { enrolmentId } = await enrolment(1000);
    const res = await Promise.allSettled(Array.from({ length: 20 }, () => recordPayment(db, gn, { enrolmentId, amountPaise: 30000, mode: "upi", reference: "x" })));
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    const l = (await getLedger(db, gn, enrolmentId))!;
    expect(l.paidPaise).toBe(90000);
    expect(l.balancePaise).toBe(10000);
  });

  it("refunds on one payment cannot exceed it under parallelism", async () => {
    const { enrolmentId } = await enrolment(1000);
    const p = await recordPayment(db, gn, { enrolmentId, amountPaise: 50000, mode: "cash" });
    const res = await Promise.allSettled(Array.from({ length: 12 }, () => refundPayment(db, gn, { paymentId: p.id, amountPaise: 20000, reason: "race" })));
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect((await getLedger(db, gn, enrolmentId))!.refundedPaise).toBe(40000);
  });

  it("the last seat of a batch cannot be sold twice", async () => {
    n++;
    const batch = await createBatch(db, gn, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: `PG seats ${n}`, timing: "", startDate: null, endDate: null, capacity: 3, teacherIds: [] });
    const ids: string[] = [];
    for (let i = 0; i < 10; i++) ids.push((await createStudent(db, gn, { branchId: DEMO_IDS.geeta, name: `Seat ${n}-${i}`, phone: `9${String(600000000 + n * 100 + i)}`, guardianName: "", guardianPhone: "", className: "", school: "" })).id);
    const res = await Promise.allSettled(ids.map((studentId) => enrolStudent(db, gn, { studentId, batchId: batch.id })));
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(3);
  });

  it("a cash close racing with payments stays consistent: the closed total equals the cash actually stored for that day", async () => {
    const day = addDays(todayIST(), -200);
    const { enrolmentId } = await enrolment(100000);
    await recordPayment(db, gn, { enrolmentId, amountPaise: 10000, mode: "cash", receivedOn: day });
    const jobs: Promise<unknown>[] = Array.from({ length: 15 }, () => recordPayment(db, gn, { enrolmentId, amountPaise: 1000, mode: "cash", receivedOn: day }).catch(() => "blocked"));
    jobs.splice(7, 0, closeCashDay(db, gn, { branchId: DEMO_IDS.geeta, date: day, countedPaise: 0 }));
    await Promise.all(jobs);
    const stored = await getCashDay(db, gn, DEMO_IDS.geeta, day);
    expect(stored.close).not.toBeNull();
    expect(stored.close!.expectedPaise).toBe(stored.expectedCashPaise);
    const [{ c }] = await db.select({ c: sql<number>`count(*)::int` }).from(schema.cashCloses).where(and(eq(schema.cashCloses.branchId, DEMO_IDS.geeta), eq(schema.cashCloses.closeDate, day)));
    expect(c).toBe(1);
  });

  it("20 simultaneous bookings of one timetable slot: exactly one wins (advisory lock, real connections)", async () => {
    const input = { batchId: DEMO_IDS.batchGnFoundation9, weekday: 7, start: "10:00", end: "11:00", room: "PG Room", teacherId: DEMO_IDS.teacherMath, subject: "" };
    const res = await Promise.allSettled(Array.from({ length: 20 }, () => addSlot(db, gn, input)));
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rows = await db.select().from(schema.timetableSlots).where(and(eq(schema.timetableSlots.weekday, 7), eq(schema.timetableSlots.room, "PG Room")));
    expect(rows).toHaveLength(1);
  });

  it("many simultaneous saves of one attendance sheet leave exactly one session with one mark per student", async () => {
    const teacher = makeScope((await loadAuthedUser(db, DEMO_IDS.teacherMath))!);
    const sheet = await getSheet(db, teacher, DEMO_IDS.batchGnFoundation9, todayIST());
    const ids = sheet.rows.map((r) => r.studentId);
    await Promise.all(Array.from({ length: 12 }, (_, i) => saveSheet(db, teacher, DEMO_IDS.batchGnFoundation9, todayIST(), { absentIds: [ids[i]], lateIds: [] })));
    const sessions = await db.select().from(schema.attendanceSheets).where(and(eq(schema.attendanceSheets.batchId, DEMO_IDS.batchGnFoundation9), eq(schema.attendanceSheets.sheetDate, todayIST())));
    expect(sessions).toHaveLength(1);
    const marks = await db.select().from(schema.attendanceExceptions).where(eq(schema.attendanceExceptions.sheetId, sessions[0].id));
    expect(marks).toHaveLength(1); // last writer wins; never a mix: exactly one absentee row
    expect(marks[0].code).toBe("absent");
    const month = await db.select().from(schema.attendanceMonthly).where(and(eq(schema.attendanceMonthly.batchId, DEMO_IDS.batchGnFoundation9), eq(schema.attendanceMonthly.month, todayIST().slice(0, 7))));
    expect(month.reduce((a, r) => a + r.absent, 0)).toBe(1);
  });

  it("20 simultaneous starts of one test by one student make exactly one attempt; 15 simultaneous submits score it once", async () => {
    const ctx = { studentId: DEMO_IDS.stuAarav, branchId: DEMO_IDS.geeta, name: "x", phone: "", batchIds: [DEMO_IDS.batchGnMaths10] };
    const started = await Promise.all(Array.from({ length: 20 }, () => startAttempt(db, ctx, DEMO_TEST_IDS.geometry)));
    expect(new Set(started.map((a) => a.id)).size).toBe(1);
    const rows = await db.select().from(schema.attempts).where(and(eq(schema.attempts.testId, DEMO_TEST_IDS.geometry), eq(schema.attempts.studentId, DEMO_IDS.stuAarav)));
    expect(rows).toHaveLength(1);
    const teacher = makeScope((await loadAuthedUser(db, DEMO_IDS.teacherMath))!);
    const qs = (await getTestForStaff(db, teacher, DEMO_TEST_IDS.geometry)).questions;
    const answers = { [qs[0].id]: { options: [1] }, [qs[1].id]: { value: "5" } };
    await Promise.all(Array.from({ length: 12 }, (_, i) => saveAnswer(db, ctx, rows[0].id, qs[2].id, { options: [i % 2] })));
    const res = await Promise.all(Array.from({ length: 15 }, () => submitAttempt(db, ctx, rows[0].id, answers)));
    expect(res.filter((r) => !r.already).length).toBeGreaterThanOrEqual(1);
    const [done] = await db.select().from(schema.attempts).where(eq(schema.attempts.id, rows[0].id));
    expect(done.submittedAt).not.toBeNull();
    expect(done.correct).toBe(2);
    const marks = await db.select().from(schema.attemptAnswers).where(eq(schema.attemptAnswers.attemptId, rows[0].id));
    expect(marks.length).toBeGreaterThanOrEqual(2);
    const [{ c }] = await db.select({ c: sql<number>`count(*)::int` }).from(schema.auditLog).where(and(eq(schema.auditLog.action, "attempt.submit"), eq(schema.auditLog.entityId, rows[0].id)));
    expect(c).toBe(1);
  });

  it("notifications: 12 simultaneous WhatsApp taps on one family have one winner; 6 simultaneous notices and 6 simultaneous cancels each write exactly their rows", async () => {
    const { createAnnouncement } = await import("@/server/announcements");
    const { listFamilies, markWhatsappSent } = await import("@/server/notifications");
    const batch = await createBatch(db, gn, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: "PG notify batch", timing: "", startDate: null, endDate: null, capacity: 50, teacherIds: [] });
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const st = await createStudent(db, gn, { branchId: DEMO_IDS.geeta, name: `PG Notify ${i}`, phone: `9${String(710000000 + i)}`, guardianName: "G", guardianPhone: `9${String(720000000 + i)}`, className: "", school: "" });
      await enrolStudent(db, gn, { studentId: st.id, batchId: batch.id, joinedOn: addDays(todayIST(), -5) });
      ids.push(st.id);
    }
    // Six notices at once: every one has exactly 5 student rows, none lost or doubled.
    const rows = await Promise.all(Array.from({ length: 6 }, (_, i) => createAnnouncement(db, gn, { target: "batch", batchId: batch.id, title: `PG notice ${i}`, body: "Same time, many writers." })));
    for (const a of rows) {
      const [ev] = await db.select().from(schema.notificationEvents).where(eq(schema.notificationEvents.announcementId, a.id));
      const rs = await db.select().from(schema.notificationRecipients).where(eq(schema.notificationRecipients.eventId, ev.id));
      expect(rs.filter((r) => r.role === "student")).toHaveLength(5);
    }
    // Twelve taps on one family: exactly one succeeds.
    const [ev] = await db.select().from(schema.notificationEvents).where(eq(schema.notificationEvents.announcementId, rows[0].id));
    const taps = await Promise.allSettled(Array.from({ length: 12 }, () => markWhatsappSent(db, gn, ev.id, ids[0])));
    expect(taps.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect((await listFamilies(db, gn, ev.id)).rows.map((r) => r.studentId)).not.toContain(ids[0]);
    // Six classes cancelled at once (different batches): one event each with the right number of rows.
    const classes = await Promise.all(
      Array.from({ length: 6 }, async (_, i) => {
        const b = await createBatch(db, gn, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: `PG notify cancel ${i}`, timing: "", startDate: null, endDate: null, capacity: 50, teacherIds: [] });
        const st = await createStudent(db, gn, { branchId: DEMO_IDS.geeta, name: `PG Cancel ${i}`, phone: `9${String(730000000 + i)}`, guardianName: "", guardianPhone: "", className: "", school: "" });
        await enrolStudent(db, gn, { studentId: st.id, batchId: b.id, joinedOn: addDays(todayIST(), -5) });
        await addSlot(db, gn, { batchId: b.id, weekday: 7, start: `0${i + 1}:00`, end: `0${i + 1}:30`, room: `PGN-${i}`, teacherId: null, subject: "PGN" });
        return b.id;
      }),
    );
    let d = addDays(todayIST(), 7);
    while ((new Date(`${d}T00:00:00Z`).getUTCDay() || 7) !== 7) d = addDays(d, 1);
    await ensureOccurrences(db, { from: d, to: d });
    const occs = await db.select().from(schema.timetableOccurrences).where(and(eq(schema.timetableOccurrences.date, d), sql`${schema.timetableOccurrences.batchId} in (${sql.join(classes.map((c) => sql`${c}::uuid`), sql`, `)})`));
    expect(occs).toHaveLength(6);
    const done = await Promise.all(occs.map((o) => cancelOccurrence(db, gn, { occurrenceId: o.id, reasonCode: "holiday" })));
    for (const c of done) {
      const evs = await db.select().from(schema.notificationEvents).where(eq(schema.notificationEvents.exceptionId, c.exceptionId));
      expect(evs).toHaveLength(1);
      expect((await db.select().from(schema.notificationRecipients).where(eq(schema.notificationRecipients.eventId, evs[0].id))).filter((r) => r.role === "student")).toHaveLength(1);
    }
  });

  it("closures and bulk changes under real parallelism: a closure racing the generator leaves no live class; the same preview applied by 5 admins at once changes each class once; undo restores", async () => {
    n++;
    const t = DEMO_IDS.teacherMath;
    const mk = async (hour: number) => {
      const b = await createBatch(db, gn, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: `PG closure ${n}-${hour}`, timing: "", startDate: null, endDate: null, capacity: 50, teacherIds: [t] });
      const st = await createStudent(db, gn, { branchId: DEMO_IDS.geeta, name: `PG Closure ${n}-${hour}`, phone: `9${String(740000000 + n * 100 + hour)}`, guardianName: "", guardianPhone: "", className: "", school: "" });
      await enrolStudent(db, gn, { studentId: st.id, batchId: b.id, joinedOn: addDays(todayIST(), -5) });
      for (const wd of [6, 7]) await addSlot(db, gn, { batchId: b.id, weekday: wd, start: `${String(hour).padStart(2, "0")}:00`, end: `${String(hour).padStart(2, "0")}:30`, room: `PGC-${n}-${hour}-${wd}`, teacherId: t, subject: "PGC" });
      return b.id;
    };
    const bs = [await mk(1), await mk(2), await mk(4)];
    let d = addDays(todayIST(), 21);
    while ((new Date(`${d}T00:00:00Z`).getUTCDay() || 7) !== 6) d = addDays(d, 1); // a Saturday; the closure covers Saturday and Sunday
    const closure = { branchId: DEMO_IDS.geeta as string | null, dateFrom: d, dateTo: addDays(d, 1), title: `PG closure ${n}`, kind: "holiday" as const };
    const live = () =>
      db
        .select()
        .from(schema.timetableOccurrences)
        .where(and(sql`${schema.timetableOccurrences.batchId} in (${sql.join(bs.map((b) => sql`${b}::uuid`), sql`, `)})`, sql`${schema.timetableOccurrences.date} between ${d}::date and ${addDays(d, 1)}::date`));
    // Publish while 8 readers generate the same classes: afterwards every class in range is cancelled, once, with one exception.
    const [pub] = await Promise.all([publishClosure(db, gn, closure), ...Array.from({ length: 8 }, () => ensureOccurrences(db, { from: d, to: addDays(d, 1) }))]);
    const rows = await live();
    expect(rows).toHaveLength(6);
    expect(rows.every((r) => r.status === "cancelled")).toBe(true);
    const exc = await db.select().from(schema.timetableExceptions).where(sql`${schema.timetableExceptions.occurrenceId} in (${sql.join(rows.map((r) => sql`${r.id}::uuid`), sql`, `)})`);
    expect(exc).toHaveLength(6);
    expect(pub.cancelled).toBeGreaterThanOrEqual(6);
    await revertClosure(db, gn, pub.closureId);
    expect((await live()).every((r) => r.status === "scheduled")).toBe(true);
    // The same closure published 6 times at once: the first cancels, the rest find nothing left to cancel; undoing the first restores everything.
    const many = await Promise.allSettled(Array.from({ length: 6 }, () => publishClosure(db, gn, closure)));
    expect(many.every((m) => m.status === "fulfilled")).toBe(true);
    const values = many.map((m) => (m as PromiseFulfilledResult<{ cancelled: number; closureId: string }>).value);
    expect(values.filter((v) => v.cancelled > 0)).toHaveLength(1);
    expect((await live()).every((r) => r.status === "cancelled")).toBe(true);
    await revertClosure(db, gn, values.find((v) => v.cancelled > 0)!.closureId);
    expect((await live()).every((r) => r.status === "scheduled")).toBe(true);
    // Bulk: five admins press Apply on one preview at once. Exactly one wins; each class moved once.
    const input = { branchId: DEMO_IDS.geeta, mode: "shift" as const, teacherId: t, batchId: bs[0], dateFrom: addDays(d, 14), dateTo: addDays(d, 15), dayOffset: 2, reasonCode: "teacher_leave" };
    const prev = await previewBulk(db, gn, input);
    expect(prev.total).toBe(2);
    const applies = await Promise.allSettled(Array.from({ length: 5 }, () => applyBulk(db, gn, { ...input, expectedDigest: prev.digest })));
    expect(applies.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    const won = applies.find((a) => a.status === "fulfilled") as PromiseFulfilledResult<{ bulkId: string }>;
    const movedAway = () => db.select().from(schema.timetableOccurrences).where(and(eq(schema.timetableOccurrences.batchId, bs[0]), eq(schema.timetableOccurrences.status, "rescheduled")));
    expect((await movedAway()).filter((m) => m.date >= input.dateFrom && m.date <= input.dateTo)).toHaveLength(2);
    expect(await db.select().from(schema.timetableExceptions).where(eq(schema.timetableExceptions.bulkId, won.value.bulkId))).toHaveLength(2);
    // Two simultaneous undos: one restores, the other is refused.
    const undos = await Promise.allSettled([revertBulk(db, gn, won.value.bulkId), revertBulk(db, gn, won.value.bulkId)]);
    expect(undos.filter((u) => u.status === "fulfilled")).toHaveLength(1);
    expect((await movedAway()).filter((m) => m.date >= input.dateFrom && m.date <= input.dateTo)).toHaveLength(0);
  });

  it("phase F: simultaneous drains never run a job twice; a push is sent once per device; enqueue and retention are idempotent under a race", async () => {
    const { enqueue, drain, registerJob } = await import("@/server/jobs");
    const { drainAll } = await import("@/server/drain");
    const { setPushTransport, saveSubscription } = await import("@/server/push");
    const { runRetention } = await import("@/server/retention");
    // 1. Ten simultaneous enqueues of one key leave one job.
    const raced = await Promise.all(Array.from({ length: 10 }, () => enqueue(db, { kind: "pg-race", key: "pg-same-key" })));
    expect(raced.filter(Boolean)).toHaveLength(1);
    expect(await db.select().from(schema.jobs).where(eq(schema.jobs.key, "pg-same-key"))).toHaveLength(1);
    // 2. 60 jobs, 8 drains at once (each claims 5 at a time): every job body runs exactly once.
    const ran = new Map<string, number>();
    registerJob("pg-count", async (_d, job) => {
      ran.set(job.key!, (ran.get(job.key!) ?? 0) + 1);
      await new Promise((r) => setTimeout(r, 15));
    });
    for (let i = 0; i < 60; i++) await enqueue(db, { kind: "pg-count", key: `pg-count-${i}` });
    await Promise.all(Array.from({ length: 8 }, () => drain(db, { limit: 5, budgetMs: 20_000 })));
    expect(ran.size).toBe(60);
    expect([...ran.values()].every((n) => n === 1)).toBe(true);
    const rows = await db.select().from(schema.jobs).where(eq(schema.jobs.kind, "pg-count"));
    expect(rows.every((r) => r.status === "done" && r.attempts === 1)).toBe(true);
    // 3. A push job drained by 6 workers at once: each device is pushed exactly once.
    process.env.VAPID_PUBLIC_KEY = "k";
    process.env.VAPID_PRIVATE_KEY = "k";
    process.env.VAPID_SUBJECT = "mailto:t@example.com";
    const pushed: string[] = [];
    setPushTransport(async (t) => {
      pushed.push(t.endpoint);
      await new Promise((r) => setTimeout(r, 20));
      return { ok: true };
    });
    const { createAnnouncement } = await import("@/server/announcements");
    const e = await enrolment(1000);
    const { issueStudentLogin } = await import("@/server/student-login");
    await issueStudentLogin(db, gn, (await db.select({ s: schema.enrolments.studentId }).from(schema.enrolments).where(eq(schema.enrolments.id, e.enrolmentId)))[0].s, "Secret@123");
    const users = await db.select({ id: schema.students.userId }).from(schema.students).innerJoin(schema.enrolments, eq(schema.enrolments.studentId, schema.students.id)).where(eq(schema.enrolments.batchId, e.batchId));
    const uid = users[0].id!;
    const eps: string[] = [];
    for (let i = 0; i < 5; i++) {
      const ep = `https://fcm.googleapis.com/fcm/send/pg-device-${i}`;
      eps.push(ep);
      await saveSubscription(db, uid, { endpoint: ep, keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" } });
    }
    await createAnnouncement(db, gn, { target: "batch", branchId: DEMO_IDS.geeta, batchId: e.batchId, title: "Race push", body: "Sent once please", pinned: false });
    await Promise.all(Array.from({ length: 6 }, () => drainAll(db, { limit: 5 })));
    expect(pushed.filter((p) => eps.includes(p)).sort()).toEqual([...eps].sort());
    const dels = await db.select().from(schema.pushDeliveries);
    expect(dels.filter((d) => eps.length && d.status === "sent").length).toBeGreaterThanOrEqual(5);
    setPushTransport();
    // 4. Two retention runs at once over the same expired rows: together they remove each row once and neither fails.
    const [ev] = await db.insert(schema.notificationEvents).values({ kind: "announcement", branchId: DEMO_IDS.geeta, title: "Old race", body: "", createdAt: new Date(Date.now() - 400 * 86_400_000) }).returning();
    await db.insert(schema.notificationRecipients).values(Array.from({ length: 30 }, () => ({ eventId: ev.id, role: "parent" as const, userId: null, studentId: crypto.randomUUID(), branchId: DEMO_IDS.geeta })));
    const rs = await Promise.all([runRetention(db, { chunk: 7 }), runRetention(db, { chunk: 7 }), runRetention(db, { chunk: 7 })]);
    const removed = rs.reduce((a, r) => a + r.removed.notification_recipients, 0);
    expect(removed).toBeLessThanOrEqual(30);
    while ((await runRetention(db, { chunk: 7 })).again) { /* finish the rest */ }
    expect(await db.select().from(schema.notificationRecipients).where(eq(schema.notificationRecipients.eventId, ev.id))).toHaveLength(0);
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    delete process.env.VAPID_SUBJECT;
  }, 120_000);

  it("phase G: parallel imports never duplicate a student, a seat or a slot, and a timetable is never half applied", async () => {
    const { confirmImport, createImport, getImport, runImportChunk, runImportFor } = await import("@/server/imports");
    const up = (kind: string, text: string, scope = gn, branch: string = DEMO_IDS.geeta) => createImport(db, scope, { kind, branchId: branch, fileName: "x.csv", bytes: new TextEncoder().encode(text) });
    const csv = (...l: string[]) => l.join("\n") + "\n";
    // 1. The same 1,200-row file imported twice at once (two imports, six runners each) and a third time afterwards: one row per student.
    const file = csv("name,phone", ...Array.from({ length: 1200 }, (_, i) => `Race Student ${i},${String(9400000000 + i)}`));
    const a = (await up("students", file)).id;
    const b = (await up("students", file)).id;
    await confirmImport(db, gn, a);
    await confirmImport(db, gn, b);
    await Promise.all([...Array.from({ length: 6 }, () => runImportFor(db, a, 60_000)), ...Array.from({ length: 6 }, () => runImportFor(db, b, 60_000))]);
    const [{ n, d }] = await db.select({ n: sql<number>`count(*)::int`, d: sql<number>`count(distinct phone)::int` }).from(schema.students).where(sql`${schema.students.phone} like '94%' and ${schema.students.branchId} = ${DEMO_IDS.geeta}`);
    expect(n).toBe(1200);
    expect(d).toBe(1200);
    const ja = (await getImport(db, gn, a))!;
    const jb = (await getImport(db, gn, b))!;
    expect(ja.status).toBe("done");
    expect(jb.status).toBe("done");
    expect(ja.resultT!.created + jb.resultT!.created).toBe(1200);
    expect(ja.resultT!.skipped + jb.resultT!.skipped).toBe(1200);
    // 2. Six runners on one import: every chunk is applied by exactly one of them.
    const c = (await up("students", csv("name,phone", ...Array.from({ length: 1100 }, (_, i) => `Solo Student ${i},${String(9410000000 + i)}`)))).id;
    await confirmImport(db, gn, c);
    const states = await Promise.all(Array.from({ length: 6 }, () => runImportFor(db, c, 60_000)));
    expect(states.some((x) => x.state === "finished" || x.state === "stopped")).toBe(true);
    const jc = (await getImport(db, gn, c))!;
    expect(jc.status).toBe("done");
    expect(jc.chunks.reduce((t, x) => t + x.rows, 0)).toBe(1100);
    expect(jc.resultT!.created).toBe(1100);
    // 3. Enrolments: the import and the Enrol button race for the last two seats of a 3-seat batch.
    const batch = await createBatch(db, gn, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: `PG seats ${Date.now()}`, timing: "", startDate: null, endDate: null, capacity: 3, teacherIds: [] });
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push((await createStudent(db, gn, { branchId: DEMO_IDS.geeta, name: `Seat Racer ${i}`, phone: String(9420000000 + i), guardianName: "", guardianPhone: "", className: "", school: "" })).id);
    await enrolStudent(db, gn, { studentId: ids[5], batchId: batch.id });
    const e = (await up("enrolments", csv("student_phone,batch", ...[0, 1].map((i) => `${9420000000 + i},${batch.name}`)))).id;
    await confirmImport(db, gn, e);
    await Promise.allSettled([runImportFor(db, e, 30_000), enrolStudent(db, gn, { studentId: ids[2], batchId: batch.id }), enrolStudent(db, gn, { studentId: ids[3], batchId: batch.id })]);
    const active = await db.select().from(schema.enrolments).where(and(eq(schema.enrolments.batchId, batch.id), eq(schema.enrolments.status, "active")));
    expect(active.length).toBe(3);
    // 4. Timetable: an import of three slots races a form booking that clashes with the last one. Either the import wins (all three) and the form is refused,
    // or the form wins and the import applies nothing. Never two of three.
    const tb = await createBatch(db, gn, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: `PG tt ${Date.now()}`, timing: "", startDate: null, endDate: null, capacity: 5, teacherIds: [DEMO_IDS.teacherMath] });
    const tb2 = await createBatch(db, gn, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: `PG tt2 ${Date.now()}`, timing: "", startDate: null, endDate: null, capacity: 5, teacherIds: [DEMO_IDS.teacherMath] });
    for (let round = 0; round < 3; round++) {
      const day = 1 + round; // Monday..Wednesday, 01:00-04:00: nothing else is scheduled then
      const t = (await up("timetable", csv("batch,day,start,end,teacher_phone", `${tb.name},${day},01:00,02:00,9000000011`, `${tb.name},${day},02:00,03:00,9000000011`, `${tb.name},${day},03:00,04:00,9000000011`))).id;
      await confirmImport(db, gn, t);
      const [imp, form] = await Promise.allSettled([runImportChunk(db, t), addSlot(db, gn, { batchId: tb2.id, weekday: day, start: "03:30", end: "04:30", room: "", teacherId: DEMO_IDS.teacherMath, subject: "" })]);
      expect(imp.status).toBe("fulfilled");
      const mine = await db.select().from(schema.timetableSlots).where(and(eq(schema.timetableSlots.batchId, tb.id), eq(schema.timetableSlots.weekday, day)));
      const theirs = await db.select().from(schema.timetableSlots).where(and(eq(schema.timetableSlots.batchId, tb2.id), eq(schema.timetableSlots.weekday, day)));
      if (form.status === "fulfilled") {
        expect(mine.length).toBe(0); // the form got in first: the import applied nothing
        expect((await getImport(db, gn, t))!.status).toBe("failed");
      } else {
        expect(mine.length).toBe(3); // the import got in first: all three
        expect(theirs.length).toBe(0);
      }
    }
  }, 180_000);

  it("phase H: two approvers deciding one request at once leave exactly one decision; a decision racing a withdrawal or a saved sheet ends consistent", async () => {
    n++;
    const teacherId = (await db.insert(schema.users).values({ role: "teacher", name: `PGH T${n}`, phone: `98${String(20000000 + n)}`, passwordHash: "x" }).returning())[0].id;
    await db.insert(schema.userBranches).values({ userId: teacherId, branchId: DEMO_IDS.geeta });
    const batch = await createBatch(db, gn, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: `PGH batch ${n}`, timing: "", startDate: null, endDate: null, capacity: 50, teacherIds: [teacherId] });
    const mk = async (tag: string) => {
      const st = await createStudent(db, gn, { branchId: DEMO_IDS.geeta, name: `PGH ${n} ${tag}`, phone: `9${String(800000000 + n * 100 + tag.charCodeAt(0))}`, guardianName: "", guardianPhone: "", className: "", school: "" });
      await enrolStudent(db, gn, { studentId: st.id, batchId: batch.id, joinedOn: addDays(todayIST(), -60) });
      return st.id;
    };
    const stu = await mk("a");
    await mk("b");
    await issueStudentLogin(db, gn, stu, "Secret@123");
    const userId = (await db.select({ u: schema.students.userId }).from(schema.students).where(eq(schema.students.id, stu)))[0].u!;
    const me = { id: userId, name: "PGH student", role: "student" as const };
    await linkParent(db, gn, stu, { name: "PGH parent", phone: `93${String(20000000 + n)}`, password: "Secret@123" });
    const today = todayIST();
    const klass = async (date: string, absent: string[]) => {
      const [o] = await db.insert(schema.timetableOccurrences).values({ slotId: null, batchId: batch.id, branchId: DEMO_IDS.geeta, date, startMin: 600, endMin: 645, status: "scheduled" }).returning();
      return saveSheet(db, gn, batch.id, date, { absentIds: absent, lateIds: [], occurrenceId: o.id });
    };
    const decisions = (id: string) => db.select().from(schema.auditLog).where(and(eq(schema.auditLog.entityId, id), sql`${schema.auditLog.action} in ('service.approve', 'service.reject', 'service.close')`));
    const code = async (sheetId: string) => (await db.select().from(schema.attendanceExceptions).where(and(eq(schema.attendanceExceptions.sheetId, sheetId), eq(schema.attendanceExceptions.studentId, stu))))[0]?.code ?? "present";

    // 1. Ten deciders (owner, branch admin, the teacher; a mix of approve and reject) race for one leave request: one winner.
    const s1 = await klass(addDays(today, -2), [stu]);
    const teacherScope = makeScope((await loadAuthedUser(db, teacherId))!);
    for (let round = 0; round < 3; round++) {
      const req = await createLeaveRequest(db, me, { from: addDays(today, -2), to: addDays(today, 1), kind: "medical", reason: `Race round ${round}` });
      const who = [owner, gn, teacherScope];
      const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => decideRequest(db, who[i % 3], req.id, i % 4 === 0 ? { action: "reject", note: "No, sorry" } : { action: "approve", note: "Yes" })));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      for (const r of results) if (r.status === "rejected") expect(String((r.reason as Error).message)).toMatch(/already decided/);
      const row = (await db.select().from(schema.serviceRequests).where(eq(schema.serviceRequests.id, req.id)))[0];
      expect(["approved", "rejected"]).toContain(row.status);
      expect(await decisions(req.id)).toHaveLength(1);
      // Exactly one "your request was decided" message per request, and the effect matches the single decision.
      const evs = await db
        .select()
        .from(schema.notificationRecipients)
        .innerJoin(schema.notificationEvents, eq(schema.notificationEvents.id, schema.notificationRecipients.eventId))
        .where(and(eq(schema.notificationRecipients.userId, userId), eq(schema.notificationEvents.kind, "request_decided")));
      expect(evs.length).toBe(round + 1);
      if (row.status === "approved") {
        expect(await code(s1.sheetId)).toBe("medical");
        await db.update(schema.attendanceExceptions).set({ code: "absent" }).where(eq(schema.attendanceExceptions.sheetId, s1.sheetId)); // back to absent for the next round
        await db.delete(schema.attendancePremarks).where(eq(schema.attendancePremarks.studentId, stu));
      } else {
        expect(await code(s1.sheetId)).toBe("absent");
        expect(await db.select().from(schema.attendancePremarks).where(eq(schema.attendancePremarks.requestId, req.id))).toHaveLength(0);
      }
    }

    // 2. Approve racing a withdrawal: whichever wins, the other is refused, and the effect exists only if the approval won.
    for (let round = 0; round < 4; round++) {
      await db.delete(schema.attendancePremarks).where(eq(schema.attendancePremarks.studentId, stu));
      await db.update(schema.attendanceExceptions).set({ code: "absent" }).where(eq(schema.attendanceExceptions.sheetId, s1.sheetId));
      const req = await createLeaveRequest(db, me, { from: addDays(today, -2), to: addDays(today, -2), kind: "leave", reason: `Withdraw race ${round}` });
      const [a, w] = await Promise.allSettled([decideRequest(db, gn, req.id, { action: "approve" }), withdrawRequest(db, me, req.id)]);
      expect([a.status, w.status].filter((x) => x === "fulfilled")).toHaveLength(1);
      const status = (await db.select().from(schema.serviceRequests).where(eq(schema.serviceRequests.id, req.id)))[0].status;
      expect(status).toBe(a.status === "fulfilled" ? "approved" : "withdrawn");
      expect(await code(s1.sheetId)).toBe(a.status === "fulfilled" ? "leave" : "absent");
    }

    // 3. Approve racing the teacher saving the same class: the student ends on leave however they interleave, and the summary agrees with the sheet.
    for (let round = 0; round < 4; round++) {
      await db.delete(schema.attendancePremarks).where(eq(schema.attendancePremarks.studentId, stu));
      const date = addDays(today, -10 - round);
      const [occ] = await db.insert(schema.timetableOccurrences).values({ slotId: null, batchId: batch.id, branchId: DEMO_IDS.geeta, date, startMin: 600, endMin: 645, status: "scheduled" }).returning();
      const req = await createLeaveRequest(db, me, { from: date, to: date, kind: "medical", reason: `Save race ${round}` });
      const [d, sv] = await Promise.allSettled([decideRequest(db, gn, req.id, { action: "approve" }), saveSheet(db, gn, batch.id, date, { absentIds: [stu], lateIds: [], occurrenceId: occ.id })]);
      expect(d.status).toBe("fulfilled");
      expect(sv.status).toBe("fulfilled");
      const [sheet] = await db.select().from(schema.attendanceSheets).where(and(eq(schema.attendanceSheets.batchId, batch.id), eq(schema.attendanceSheets.sheetDate, date)));
      expect(await code(sheet.id)).toBe("medical");
      const [m] = await db.select().from(schema.attendanceMonthly).where(and(eq(schema.attendanceMonthly.batchId, batch.id), eq(schema.attendanceMonthly.studentId, stu), eq(schema.attendanceMonthly.month, date.slice(0, 7))));
      const sheetsOfMonth = await db.select().from(schema.attendanceSheets).where(and(eq(schema.attendanceSheets.batchId, batch.id), sql`to_char(${schema.attendanceSheets.sheetDate}, 'YYYY-MM') = ${date.slice(0, 7)}`));
      expect(m.classes).toBe(sheetsOfMonth.length);
      const exc = await db
        .select()
        .from(schema.attendanceExceptions)
        .where(and(eq(schema.attendanceExceptions.studentId, stu), sql`${schema.attendanceExceptions.sheetId} in (${sql.join(sheetsOfMonth.map((x) => sql`${x.id}::uuid`), sql`, `)})`));
      expect(m.absent).toBe(exc.filter((e) => e.code === "absent").length);
      expect(m.medical).toBe(exc.filter((e) => e.code === "medical").length);
    }

    // 4. Six simultaneous correction requests for one class: the unique index leaves one open request.
    await db.delete(schema.attendancePremarks).where(eq(schema.attendancePremarks.studentId, stu));
    const sheet4 = await klass(addDays(today, -5), [stu]);
    const made = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => createCorrectionRequest(db, me, { sheetId: sheet4.sheetId, to: "present", reason: `Duplicate ${i} of the same ask` })));
    expect(made.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    for (const x of made) if (x.status === "rejected") expect(String((x.reason as Error).message)).toMatch(/already have a waiting/);
  }, 240_000);

  it("phase I: the summary tables stay exact under simultaneous payments, refunds, submits and even a rebuild running in the middle", async () => {
    const e = await enrolment(1_000_000);
    const pays = await Promise.all(Array.from({ length: 40 }, (_, i) => recordPayment(db, gn, { enrolmentId: e.enrolmentId, amountPaise: 1000 + i, mode: i % 2 ? "upi" : "cash", receivedOn: todayIST() })));
    expect((await reconcileSummaries(db)).collections.differing).toBe(0);
    // Refunds racing payments, and a rebuild started while they are in flight: nothing is lost or counted twice.
    const work = [
      ...pays.slice(0, 10).map((p) => refundPayment(db, gn, { paymentId: p.id, amountPaise: 500, reason: "pg race" })),
      ...Array.from({ length: 10 }, (_, i) => recordPayment(db, gn, { enrolmentId: e.enrolmentId, amountPaise: 700 + i, mode: "bank", receivedOn: todayIST() })),
      rebuildCollectionsDaily(db),
      rebuildTestStats(db),
    ];
    const done = await Promise.allSettled(work);
    expect(done.filter((d) => d.status === "rejected").map((d) => String(((d as PromiseRejectedResult).reason?.cause?.message ?? (d as PromiseRejectedResult).reason?.message)).slice(0, 150))).toEqual([]);
    const rec = await reconcileSummaries(db);
    expect(rec.collections.differing).toBe(0);
    expect(rec.tests.differing).toBe(0);
    expect(rec.ok).toBe(true);
    const [cd] = await db.execute(sql`select coalesce(sum(received_paise), 0)::bigint as v from collections_daily where day = ${todayIST()}::date and branch_id = ${DEMO_IDS.geeta}::uuid and mode = 'bank'`).then((r) => r as unknown as { v: string }[]);
    expect(Number(cd.v)).toBeGreaterThanOrEqual(10 * 700 + 45);
  }, 120_000);

  it("phase J: one rating per student and class under 12 simultaneous submits, and units added at once get distinct positions", async () => {
    n++;
    const batch = await createBatch(db, gn, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: `PG J batch ${n}`, timing: "", startDate: null, endDate: null, capacity: 100, teacherIds: [] });
    const st = await createStudent(db, gn, { branchId: DEMO_IDS.geeta, name: `PG J Student ${n}`, phone: `9${String(800000000 + n)}`, guardianName: "", guardianPhone: "", className: "", school: "" });
    await enrolStudent(db, gn, { studentId: st.id, batchId: batch.id, joinedOn: addDays(todayIST(), -10) });
    const [sh] = await db.insert(schema.attendanceSheets).values({ branchId: DEMO_IDS.geeta, batchId: batch.id, sheetDate: todayIST(), counts: true, rosterSize: 1, markedByName: "T" }).returning();
    const ctx = { studentId: st.id, branchId: DEMO_IDS.geeta, name: st.name, phone: "", batchIds: [batch.id] };
    const tries = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => submitFeedback(db, ctx, { sheetId: sh.id, rating: 1 + (i % 5) })));
    expect(tries.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    for (const x of tries) if (x.status === "rejected") expect((x.reason as Error).message).toMatch(/already rated/);
    expect(await db.select().from(schema.sessionFeedback).where(eq(schema.sessionFeedback.sheetId, sh.id))).toHaveLength(1);
    const units = await Promise.all(Array.from({ length: 10 }, (_, i) => addUnit(db, gn, { batchId: batch.id, subject: "Maths", title: `Unit ${i}`, targetDate: todayIST() })));
    expect(new Set(units.map((u) => u.position)).size).toBe(10);
  }, 60_000);
});
