/**
 * Hand-built fixture for WP-05 (M-07). Every expected number in h05-metrics.test.ts is worked out by hand from THIS data, in the test file,
 * never by calling the code under test. "today" is 2026-12-20 (IST). Money is paise.
 */
import type { DB } from "@/db";
import * as s from "@/db/schema";

export const TODAY = "2026-12-20";
export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const ID = {
  b1: id(1), b2: id(2), prog: id(3),
  owner: id(10), admin1: id(11), teacherA: id(12), teacherB: id(13), teacherC: id(14), parent: id(15),
  M1: id(20), P1: id(21), X1: id(22),
  S1: id(30), S2: id(31), S3: id(32), S4: id(33), S5: id(34), S6: id(35), S7: id(36),
  eS1: id(40), eS2: id(41), eS3: id(42), eS4: id(43), eS5: id(44), eS6: id(45), eS7: id(46),
};

export async function seedFixture(db: DB) {
  await db.insert(s.branches).values([{ id: ID.b1, name: "Main", code: "MAIN" }, { id: ID.b2, name: "Other", code: "OTH" }]);
  await db.insert(s.programmes).values({ id: ID.prog, name: "Class 10" });
  const u = (i: string, role: "super_admin" | "branch_admin" | "teacher" | "parent", n: number) => ({ id: i, role, name: `User ${n}`, phone: `90000000${n}`, passwordHash: "x" });
  await db.insert(s.users).values([u(ID.owner, "super_admin", 10), u(ID.admin1, "branch_admin", 11), u(ID.teacherA, "teacher", 12), u(ID.teacherB, "teacher", 13), u(ID.teacherC, "teacher", 14), u(ID.parent, "parent", 15)]);
  await db.insert(s.batches).values([
    { id: ID.M1, branchId: ID.b1, programmeId: ID.prog, name: "Math 10", capacity: 4 },
    { id: ID.P1, branchId: ID.b1, programmeId: ID.prog, name: "Physics 10", capacity: 2 },
    { id: ID.X1, branchId: ID.b2, programmeId: ID.prog, name: "Other 10", capacity: 10 },
  ]);
  await db.insert(s.batchTeachers).values([{ batchId: ID.M1, teacherId: ID.teacherA }, { batchId: ID.P1, teacherId: ID.teacherB }]);
  const st = (i: string, name: string, n: number, branchId: string, active = true) => ({ id: i, branchId, name, phone: `80000000${n}`, active });
  await db.insert(s.students).values([
    st(ID.S1, "Asha", 1, ID.b1), st(ID.S2, "Bilal", 2, ID.b1), st(ID.S3, "Chitra", 3, ID.b1), st(ID.S4, "Dev", 4, ID.b1),
    st(ID.S5, "Esha", 5, ID.b1, false), st(ID.S6, "Farid", 6, ID.b1), st(ID.S7, "Gita", 7, ID.b2),
  ]);
  const en = (i: string, studentId: string, batchId: string, branchId: string, joinedOn: string, total: number, status: "active" | "dropped" = "active") => ({ id: i, studentId, batchId, branchId, joinedOn, totalFeePaise: total, status });
  await db.insert(s.enrolments).values([
    en(ID.eS1, ID.S1, ID.M1, ID.b1, "2026-10-01", 30000), en(ID.eS2, ID.S2, ID.M1, ID.b1, "2026-12-15", 20000), en(ID.eS3, ID.S3, ID.M1, ID.b1, "2026-09-01", 10000),
    en(ID.eS4, ID.S4, ID.P1, ID.b1, "2026-11-01", 40000), en(ID.eS5, ID.S5, ID.P1, ID.b1, "2026-11-01", 50000), en(ID.eS6, ID.S6, ID.M1, ID.b1, "2026-11-01", 9000, "dropped"),
    en(ID.eS7, ID.S7, ID.X1, ID.b2, "2026-10-01", 99900),
  ]);
  const fi = (n: number, enrolmentId: string, branchId: string, seq: number, dueOn: string, amountPaise: number) => ({ id: id(100 + n), enrolmentId, branchId, seq, dueOn, amountPaise });
  await db.insert(s.feeInstalments).values([
    fi(1, ID.eS1, ID.b1, 1, "2026-11-01", 10000), fi(2, ID.eS1, ID.b1, 2, "2026-12-01", 10000), fi(3, ID.eS1, ID.b1, 3, "2027-01-01", 10000),
    fi(4, ID.eS2, ID.b1, 1, "2026-12-20", 10000), fi(5, ID.eS2, ID.b1, 2, "2027-01-20", 10000),
    fi(6, ID.eS3, ID.b1, 1, "2026-10-01", 10000),
    fi(7, ID.eS4, ID.b1, 1, "2026-11-15", 20000), fi(8, ID.eS4, ID.b1, 2, "2026-12-15", 20000),
    fi(9, ID.eS5, ID.b1, 1, "2026-11-01", 50000), fi(10, ID.eS6, ID.b1, 1, "2026-11-01", 9000), fi(11, ID.eS7, ID.b2, 1, "2026-11-01", 99900),
  ]);
  const pay = (n: number, enrolmentId: string, studentId: string, amountPaise: number, mode: "cash" | "upi", receivedOn: string, no: number) => ({ id: id(200 + n), branchId: ID.b1, enrolmentId, studentId, amountPaise, mode, receivedOn, receiptNo: no });
  await db.insert(s.payments).values([
    pay(1, ID.eS1, ID.S1, 10000, "cash", "2026-11-02", 1), pay(2, ID.eS1, ID.S1, 5000, "upi", "2026-12-05", 2), pay(3, ID.eS3, ID.S3, 10000, "cash", "2026-10-01", 3),
    pay(4, ID.eS5, ID.S5, 7000, "cash", "2026-12-12", 4), pay(5, ID.eS5, ID.S5, 2500, "cash", "2026-11-30", 5), pay(6, ID.eS5, ID.S5, 1500, "cash", "2026-12-31", 6),
  ]);
  await db.insert(s.refunds).values({ id: id(300), branchId: ID.b1, paymentId: id(201), enrolmentId: ID.eS1, amountPaise: 1000, mode: "cash", reason: "adjustment", refundedOn: "2026-12-06" });

  // Attendance. M1 counted sheets 12-14..12-19; one uncounted sheet 12-10. P1 counted 12-17..12-19. X1 (other branch) 12-17..12-19.
  const sheet = (n: number, batchId: string, branchId: string, date: string, counts = true) => ({ id: id(400 + n), branchId, batchId, sheetDate: date, counts });
  await db.insert(s.attendanceSheets).values([
    sheet(1, ID.M1, ID.b1, "2026-12-14"), sheet(2, ID.M1, ID.b1, "2026-12-15"), sheet(3, ID.M1, ID.b1, "2026-12-16"), sheet(4, ID.M1, ID.b1, "2026-12-17"), sheet(5, ID.M1, ID.b1, "2026-12-18"), sheet(6, ID.M1, ID.b1, "2026-12-19"),
    sheet(7, ID.M1, ID.b1, "2026-12-10", false),
    sheet(11, ID.P1, ID.b1, "2026-12-17"), sheet(12, ID.P1, ID.b1, "2026-12-18"), sheet(13, ID.P1, ID.b1, "2026-12-19"),
    sheet(21, ID.X1, ID.b2, "2026-12-17"), sheet(22, ID.X1, ID.b2, "2026-12-18"), sheet(23, ID.X1, ID.b2, "2026-12-19"),
  ]);
  const ex = (sheetN: number, studentId: string, code: "absent" | "late" | "leave" | "medical") => ({ sheetId: id(400 + sheetN), studentId, code });
  await db.insert(s.attendanceExceptions).values([
    ex(4, ID.S1, "absent"), ex(5, ID.S1, "absent"), ex(6, ID.S1, "absent"),
    ex(1, ID.S2, "absent"), ex(2, ID.S2, "absent"), ex(3, ID.S2, "late"),
    ex(5, ID.S3, "leave"), ex(6, ID.S3, "absent"),
    ex(1, ID.S6, "absent"), ex(2, ID.S6, "absent"), ex(3, ID.S6, "absent"), ex(4, ID.S6, "absent"), ex(5, ID.S6, "absent"), ex(6, ID.S6, "absent"),
    ex(12, ID.S4, "absent"), ex(13, ID.S4, "absent"), ex(12, ID.S5, "absent"), ex(13, ID.S5, "absent"),
    ex(21, ID.S7, "absent"), ex(22, ID.S7, "absent"), ex(23, ID.S7, "absent"),
  ]);

  // Tests. T0 old (M1, 10 marks), T1 (M1, 20 marks), T2 draft (M1), T3 (P1, 10 marks).
  const test = (n: number, batchId: string, title: string, status: "draft" | "published") => ({ id: id(500 + n), branchId: ID.b1, batchId, title, status, startsAt: new Date("2026-11-01T00:00:00Z"), endsAt: new Date("2026-12-31T00:00:00Z"), durationMin: 30 });
  await db.insert(s.tests).values([test(0, ID.M1, "Old quiz", "published"), test(1, ID.M1, "Algebra 1", "published"), test(2, ID.M1, "Draft", "draft"), test(3, ID.P1, "Motion", "published")]);
  const tq = (n: number, testId: string, marks: number) => ({ id: id(600 + n), testId, branchId: ID.b1, ord: n, type: "numeric" as const, body: "q", answer: { value: "1" }, marks });
  await db.insert(s.testQuestions).values([tq(1, id(500), 10), tq(2, id(501), 10), tq(3, id(501), 10), tq(4, id(502), 10), tq(5, id(503), 10)]);
  const at = (n: number, testId: string, studentId: string, batchId: string, submitted: string, hundredths: number) => ({ id: id(700 + n), testId, studentId, batchId, branchId: ID.b1, startedAt: new Date(submitted), deadlineAt: new Date(submitted), submittedAt: new Date(submitted), scoreHundredths: hundredths });
  await db.insert(s.attempts).values([
    at(1, id(501), ID.S1, ID.M1, "2026-12-18T10:00:00Z", 1600),  // 80%
    at(2, id(501), ID.S2, ID.M1, "2026-12-19T19:00:00Z", 600),   // 30%, 00:30 IST on 12-20
    at(3, id(500), ID.S3, ID.M1, "2026-11-10T05:00:00Z", 900),   // 90%, previous window
    at(4, id(502), ID.S1, ID.M1, "2026-12-19T05:00:00Z", 50),    // draft test: excluded
    at(5, id(503), ID.S4, ID.P1, "2026-12-19T18:29:00Z", 300),   // 30%, 23:59 IST on 12-19
    at(6, id(503), ID.S5, ID.P1, "2026-12-19T05:00:00Z", 200),   // inactive student: excluded
  ]);
}

/** Apply drizzle/harness/h05_fee_reminder_log.sql (multi-statement) to a PGlite or postgres.js database. */
export async function applyH05Migration(db: DB) {
  const { readFileSync } = await import("node:fs");
  const text = readFileSync("drizzle/harness/h05_fee_reminder_log.sql", "utf8");
  const client = (db as unknown as { $client: { exec?: (q: string) => Promise<unknown>; unsafe?: (q: string) => Promise<unknown> } }).$client;
  if (client.exec) await client.exec(text);
  else await client.unsafe!(text);
}
