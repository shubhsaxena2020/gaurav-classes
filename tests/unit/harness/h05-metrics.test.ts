import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { absenceStreaks, attendanceRate, batchFill, collections, feesDue, feesOverdue, lowScores, testScoreTrend } from "@/server/harness/analysis/metrics";
import { logFeeReminder, needsAttention } from "@/server/harness/analysis/exceptions";
import { attendanceReport, collectionReport } from "@/server/harness/analysis/reports";
import { monthWindow, run, type MetricEnv } from "@/server/harness/analysis/types";
import { authorizeReportDelivery, canonicalProblems, cellText, reportEnvelope, toDocSpec, verifyReportEnvelope } from "@/server/harness/analysis/reports";
import { assertDisposableProof, assertDisposableTarget, assertOnlyDisposableDatabases, safeConnection, ScratchDb } from "./h05-pg-guard";
import metricFeesTool from "@/server/harness/tools/metric-fees.tool";
import metricClassTool from "@/server/harness/tools/metric-class.tool";
import metricAttentionTool from "@/server/harness/tools/metric-attention.tool";
import { metricReportAttendanceTool, metricReportCollectionTool } from "@/server/harness/analysis/report-tools.deferred";
import { offerBlock, validateTool, ToolRegistry } from "@/server/harness/core/registry";
import { fakeCtx } from "@/server/harness/test-kit";
import { FIXED_NOW } from "@/server/harness/test-kit";
import { ID, TODAY, applyH05Migration, id, seedFixture } from "./h05-fixture";
import { rowsOf } from "@/server/rows";

let db: DB;
const P = {
  owner: { userId: ID.owner, role: "super_admin", active: true, branchIds: [], all: true },
  admin1: { userId: ID.admin1, role: "branch_admin", active: true, branchIds: [ID.b1], all: false },
  teacherA: { userId: ID.teacherA, role: "teacher", active: true, branchIds: [ID.b1], all: false },
  teacherB: { userId: ID.teacherB, role: "teacher", active: true, branchIds: [ID.b1], all: false },
  teacherC: { userId: ID.teacherC, role: "teacher", active: true, branchIds: [ID.b1], all: false },
};
const env = (p: MetricEnv["principal"], d: DB = db): MetricEnv => ({ db: d, principal: p, today: TODAY });
const ok = <T,>(r: { ok: boolean; value?: T }): T => {
  if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r)}`);
  return r.value as T;
};

beforeAll(async () => {
  db = await createTestDb(false);
  await applyH05Migration(db);
  await seedFixture(db);
  await db.execute(sql`insert into harness_fee_reminders (enrolment_id, branch_id, sent_on) values (${ID.eS4}::uuid, ${ID.b1}::uuid, '2026-12-10'), (${ID.eS1}::uuid, ${ID.b1}::uuid, '2026-12-18')`);
}, 280_000);

// Hand-worked expectations (see h05-fixture.ts for the data). today = 2026-12-20 IST.
describe("oracle: fees", () => {
  it("fees_due for the centre admin: S1 16000 + S2 20000 + S4 40000 = 76000 over 3 students (S3 settled, S5 inactive, S6 dropped, S7 other branch)", async () => {
    const r = await feesDue(env(P.admin1));
    expect(ok(r)).toEqual({ outstandingPaise: 76000, studentsWithBalance: 3, enrolmentsWithBalance: 3 });
    expect(r.ok && r.provenance.sources[0]).toMatchObject({ table: "enrolments", rows: 3, ids: [ID.eS1, ID.eS2, ID.eS4].sort(), truncated: false });
    expect(r.ok && r.provenance.window).toBeNull();
    expect(r.ok && r.provenance.asOf).toBe(TODAY);
  });
  it("fees_overdue: S1 20000 due - 14000 net = 6000; S2's instalment is due today so not overdue; S4 40000 => 46000, 2 students", async () => {
    expect(ok(await feesOverdue(env(P.admin1)))).toEqual({ overduePaise: 46000, studentsOverdue: 2, enrolmentsOverdue: 2 });
  });
  it("the owner also sees the other branch (+99900)", async () => {
    expect(ok(await feesDue(env(P.owner)))).toEqual({ outstandingPaise: 175900, studentsWithBalance: 4, enrolmentsWithBalance: 4 });
    expect(ok(await feesOverdue(env(P.owner)))).toEqual({ overduePaise: 145900, studentsOverdue: 3, enrolmentsOverdue: 3 });
  });
  it("narrowing to one batch: Math 10 overdue is S1 only (6000)", async () => {
    expect(ok(await feesOverdue(env(P.admin1), { batchId: ID.M1 }))).toEqual({ overduePaise: 6000, studentsOverdue: 1, enrolmentsOverdue: 1 });
  });
});

describe("oracle: collections and date boundaries", () => {
  it("December 2026 as of 12-20: 5000 upi (12-05) + 7000 cash (12-12) received, 1000 cash refunded 12-06; the 12-31 payment is after the cut-off and not counted (H5-13)", async () => {
    const r = await collections(env(P.admin1), { from: "2026-12-01", to: "2026-12-31" });
    expect(ok(r)).toEqual({
      receivedPaise: 12000, refundedPaise: 1000, netPaise: 11000, paymentCount: 2, refundCount: 1,
      byMode: [{ mode: "cash", netPaise: 6000 }, { mode: "upi", netPaise: 5000 }],
      byDay: [
        { day: "2026-12-05", receivedPaise: 5000, refundedPaise: 0, netPaise: 5000 },
        { day: "2026-12-06", receivedPaise: 0, refundedPaise: 1000, netPaise: -1000 },
        { day: "2026-12-12", receivedPaise: 7000, refundedPaise: 0, netPaise: 7000 },
      ],
      branchIds: [ID.b1],
    });
    expect(r.ok && r.provenance.window).toEqual({ from: "2026-12-01", to: "2026-12-20", tz: "Asia/Kolkata" });
    expect(r.ok && r.provenance.sources).toEqual([
      { table: "payments", rows: 2, ids: [id(202), id(204)], truncated: false },
      { table: "refunds", rows: 1, ids: [id(300)], truncated: false },
    ]);
  });
  it("November: the 11-30 payment (2500) belongs to November, not December; money from the inactive payer still counts", async () => {
    const r = ok(await collections(env(P.admin1), { from: "2026-11-01", to: "2026-11-30" }));
    expect(r).toMatchObject({ receivedPaise: 12500, refundedPaise: 0, netPaise: 12500, paymentCount: 2 });
  });
  it("month-end boundary, as of 5 Jan 2027: the whole of December is in (13500 received incl. the 12-31 payment), one-day windows on 12-31 and 12-30", async () => {
    const later: MetricEnv = { ...env(P.admin1), today: "2027-01-05" };
    expect(ok(await collections(later, { from: "2026-12-01", to: "2026-12-31" }))).toMatchObject({ receivedPaise: 13500, refundedPaise: 1000, netPaise: 12500, paymentCount: 3 });
    expect(ok(await collections(later, { from: "2026-12-31", to: "2026-12-31" }))).toMatchObject({ receivedPaise: 1500, paymentCount: 1 });
    expect(ok(await collections(later, { from: "2026-12-30", to: "2026-12-30" }))).toMatchObject({ receivedPaise: 0, paymentCount: 0 });
  });
  it("month windows end on the real last day (leap year included)", () => {
    expect(monthWindow("2026-12")?.to).toBe("2026-12-31");
    expect(monthWindow("2027-02")?.to).toBe("2027-02-28");
    expect(monthWindow("2028-02")?.to).toBe("2028-02-29");
    expect(monthWindow("2026-04")?.to).toBe("2026-04-30");
    expect(monthWindow("2026-13")).toBeNull();
  });
  it("rejects impossible, reversed and over-long windows", async () => {
    for (const w of [{ from: "2026-02-30", to: "2026-03-01" }, { from: "2026-12-31", to: "2026-12-01" }, { from: "2025-01-01", to: "2026-12-31" }]) {
      expect(await collections(env(P.admin1), w)).toMatchObject({ ok: false, code: "invalid" });
    }
  });
  it("a period that starts after today is a typed invalid result, not an inverted window (H5-12)", async () => {
    expect(await attendanceRate(env(P.admin1), { from: "2027-01-01", to: "2027-01-31" })).toMatchObject({ ok: false, code: "invalid", reason: expect.stringContaining("after today") });
    expect(await attendanceReport(env(P.admin1), { month: "2027-01" })).toMatchObject({ ok: false, code: "invalid" });
    expect(await collections(env(P.admin1), { from: "2026-12-31", to: "2026-12-31" })).toMatchObject({ ok: false, code: "invalid" });
    expect(monthWindow("0099-01")).toBeNull();
    expect(monthWindow("2201-01")).toBeNull();
  });
  it("IST: an attempt at 00:30 IST on 12-20 (19:00Z on 12-19) is in a one-day window ending today, not the previous day", async () => {
    const t = ok(await testScoreTrend(env(P.admin1), { days: 1 }));
    expect(t.current).toEqual({ attempts: 1, avgPercent: 30 });
    expect(t.previous).toEqual({ attempts: 1, avgPercent: 30 });
    expect(t.deltaPoints).toBe(0);
  });
});

describe("oracle: attendance", () => {
  it("6-19 Dec: Math 17 classes / 5 absent / 1 late / 1 leave (70.6%), Physics 3 / 2 (33.3%), total 20 / 7 = 65.0%; S2 counts only from the day she joined; dropped S6, inactive S5 and the uncounted 12-10 sheet are out", async () => {
    const r = await attendanceRate(env(P.admin1), { from: "2026-12-01", to: "2026-12-31" });
    expect(ok(r)).toEqual({
      classes: 20, absent: 7, late: 1, leave: 1, medical: 0, ratePercent: 65, students: 4, sheets: 9, batchesTruncated: false,
      perBatch: [{ batchId: ID.M1, batchName: "Math 10", classes: 17, absent: 5, ratePercent: 70.6 }, { batchId: ID.P1, batchName: "Physics 10", classes: 3, absent: 2, ratePercent: 33.3 }],
      batchIds: [ID.M1, ID.P1].sort(), branchIds: [ID.b1],
    });
    expect(r.ok && r.provenance.window).toEqual({ from: "2026-12-01", to: TODAY, tz: "Asia/Kolkata" });
  });
  it("12-15..12-18 only: 14 student-classes, 4 absent => 71.4%", async () => {
    expect(ok(await attendanceRate(env(P.admin1), { from: "2026-12-15", to: "2026-12-18" }))).toMatchObject({ classes: 14, absent: 4, ratePercent: 71.4 });
  });
  it("absence streaks: S1 absent 12-17,18,19 (a present day before it) => 3; S4 2; S3 1 (leave on 12-18 ends it); S2 0", async () => {
    const r3 = ok(await absenceStreaks(env(P.admin1)));
    expect(r3.total).toBe(1);
    expect(r3.rows.map((r) => [r.studentName, r.streakDays, r.lastClassOn])).toEqual([["Asha", 3, "2026-12-19"]]);
    const r1 = ok(await absenceStreaks(env(P.admin1), { minDays: 1 }));
    expect(r1.rows.map((r) => [r.studentName, r.streakDays])).toEqual([["Asha", 3], ["Dev", 2], ["Chitra", 1]]);
    const owner = ok(await absenceStreaks(env(P.owner)));
    expect(owner.rows.map((r) => r.studentName)).toEqual(["Asha", "Gita"]);
  });
});

describe("oracle: tests and batch fill", () => {
  it("30-day trend: current 80,30,30 => 46.7 (n=3); previous 90 (n=1); delta -43.3; the draft test and the inactive student are ignored", async () => {
    const t = ok(await testScoreTrend(env(P.admin1), { days: 30 }));
    expect(t.current).toEqual({ attempts: 3, avgPercent: 46.7 });
    expect(t.previous).toEqual({ attempts: 1, avgPercent: 90 });
    expect(t.deltaPoints).toBe(-43.3);
    expect(t.perBatch).toEqual([
      { batchId: ID.M1, batchName: "Math 10", attempts: 2, avgPercent: 55, previousAvgPercent: 90 },
      { batchId: ID.P1, batchName: "Physics 10", attempts: 1, avgPercent: 30, previousAvgPercent: null },
    ]);
  });
  it("low scores: latest attempt under 40% in the last 30 days => Bilal and Dev at 30%; S3's 90% is outside the window", async () => {
    const r = ok(await lowScores(env(P.admin1)));
    expect(r.total).toBe(2);
    expect(r.rows.map((x) => [x.studentName, x.percent])).toEqual([["Bilal", 30], ["Dev", 30]]);
  });
  it("batch fill: Math 3 of 4 = 75.0, Physics 1 of 2 (inactive S5 not counted) = 50.0, total 4 of 6 = 66.7; owner 5 of 16 = 31.3", async () => {
    const a = ok(await batchFill(env(P.admin1)));
    expect(a.batches.map((b) => [b.batchName, b.enrolled, b.capacity, b.fillPercent])).toEqual([["Math 10", 3, 4, 75], ["Physics 10", 1, 2, 50]]);
    expect([a.totalEnrolled, a.totalCapacity, a.fillPercent]).toEqual([4, 6, 66.7]);
    const o = ok(await batchFill(env(P.owner)));
    expect([o.totalEnrolled, o.totalCapacity, o.fillPercent]).toEqual([5, 16, 31.3]);
  });
});

describe("needs attention (M-01)", () => {
  it("admin: overdue fees S4 (40000, 35 days since 11-15) then S1 (6000, 19 days since 12-01); unpaid-after-reminder only S4 (reminded 12-10; S1's 12-18 reminder is too recent); streak S1; low scores Bilal, Dev", async () => {
    const r = await needsAttention(env(P.admin1));
    const by = Object.fromEntries(r.lists.map((l) => [l.kind, l]));
    expect(by.overdue_fees.items.map((i) => [i.studentName, i.amountPaise, i.days])).toEqual([["Dev", 40000, 35], ["Asha", 6000, 19]]);
    expect(by.overdue_fees.items[0].action).toEqual({ kind: "draft_fee_reminder", studentId: ID.S4 });
    expect(by.overdue_fees.total).toBe(2);
    expect(by.unpaid_after_reminder.items.map((i) => i.studentName)).toEqual(["Dev"]);
    expect(by.absent_streak.items.map((i) => i.studentName)).toEqual(["Asha"]);
    expect(by.low_scores.items.map((i) => i.studentName)).toEqual(["Bilal", "Dev"]);
    expect(r.denied).toEqual([]);
    expect(by.unclosed_cash.items.map((i) => [i.amountPaise, i.reason])).toEqual([[7000, "2026-12-12: Rs 70 net cash expected, day not closed"], [-1000, "2026-12-06: Rs -10 net cash expected, day not closed"]]);
    expect(by.pending_admissions.total).toBe(0);
    expect(r.unavailable).toEqual(["timetable_conflicts", "certificate_and_correction_requests", "draft_reviews"]);
    for (const l of r.lists) expect(l.provenance.asOf).toBe(TODAY);
  });
  it("a payment dated the same day as the reminder does NOT clear the follow-up (order within a day is unknown)", async () => {
    await db.insert(s.payments).values({ id: id(208), branchId: ID.b1, enrolmentId: ID.eS4, studentId: ID.S4, amountPaise: 100, mode: "cash", receivedOn: "2026-12-10", receiptNo: 8 });
    const by = Object.fromEntries((await needsAttention(env(P.admin1))).lists.map((l) => [l.kind, l]));
    expect(by.unpaid_after_reminder.items.map((i) => i.studentName)).toEqual(["Dev"]);
    await db.execute(sql`delete from payments where id = ${id(208)}::uuid`);
  });
  it("a payment after the reminder removes the student from unpaid-after-reminder but not from overdue", async () => {
    await db.insert(s.payments).values({ id: id(207), branchId: ID.b1, enrolmentId: ID.eS4, studentId: ID.S4, amountPaise: 100, mode: "cash", receivedOn: "2026-12-11", receiptNo: 7 });
    const by = Object.fromEntries((await needsAttention(env(P.admin1))).lists.map((l) => [l.kind, l]));
    expect(by.unpaid_after_reminder.total).toBe(0);
    expect(by.overdue_fees.items[0]).toMatchObject({ studentName: "Dev", amountPaise: 39900 });
    await db.execute(sql`delete from payments where id = ${id(207)}::uuid`);
  });
  it("logFeeReminder is scoped, validated and idempotent; it stores the overdue amount at the time", async () => {
    expect(await logFeeReminder(env(P.admin1), { enrolmentId: ID.eS7 })).toMatchObject({ ok: false });
    expect(await logFeeReminder(env(P.teacherA), { enrolmentId: ID.eS1 })).toMatchObject({ ok: false });
    expect(await logFeeReminder(env(P.owner), { enrolmentId: ID.eS7, sentOn: "2026-12-21" })).toMatchObject({ ok: false });
    expect(await logFeeReminder(env(P.owner), { enrolmentId: ID.eS7, sentOn: "2026-02-30" })).toMatchObject({ ok: false });
    expect(await logFeeReminder(env(P.owner), { enrolmentId: ID.eS7, sentOn: "2026-12-01" })).toEqual({ ok: true });
    expect(await logFeeReminder(env(P.owner), { enrolmentId: ID.eS7, sentOn: "2026-12-01" })).toEqual({ ok: true, duplicate: true });
    const rows = (await db.execute(sql`select overdue_paise from harness_fee_reminders where enrolment_id = ${ID.eS7}::uuid`)) as unknown as { rows?: { overdue_paise: number }[] } | { overdue_paise: number }[];
    expect((Array.isArray(rows) ? rows : rows.rows)?.map((r) => r.overdue_paise)).toEqual([99900]);
  });
});

describe("role scoping (H-03)", () => {
  it("a teacher is denied every fee metric and the collection report", async () => {
    expect(await feesDue(env(P.teacherA))).toMatchObject({ ok: false, code: "denied" });
    expect(await feesOverdue(env(P.teacherA))).toMatchObject({ ok: false, code: "denied" });
    expect(await collections(env(P.teacherA), { from: "2026-12-01", to: "2026-12-31" })).toMatchObject({ ok: false, code: "denied" });
    expect(await collectionReport(env(P.teacherA), { month: "2026-12" })).toMatchObject({ ok: false, code: "denied" });
  });
  it("a teacher sees only own batch numbers and is denied other batches (even in another branch)", async () => {
    expect(ok(await attendanceRate(env(P.teacherA), { from: "2026-12-01", to: "2026-12-31" }))).toMatchObject({ classes: 17, absent: 5, ratePercent: 70.6 });
    expect(ok(await attendanceRate(env(P.teacherB), { from: "2026-12-01", to: "2026-12-31" }))).toMatchObject({ classes: 3, absent: 2, ratePercent: 33.3 });
    expect(await attendanceRate(env(P.teacherA), { from: "2026-12-01", to: "2026-12-31", batchId: ID.P1 })).toMatchObject({ ok: false, code: "denied" });
    expect(await attendanceRate(env(P.teacherB), { from: "2026-12-01", to: "2026-12-31", batchId: ID.M1 })).toMatchObject({ ok: false, code: "denied" });
    expect(await batchFill(env(P.teacherA), { batchId: ID.X1 })).toMatchObject({ ok: false, code: "denied" });
    expect(ok(await batchFill(env(P.teacherA))).batches.map((b) => b.batchName)).toEqual(["Math 10"]);
    expect(ok(await lowScores(env(P.teacherA))).rows.map((r) => r.studentName)).toEqual(["Bilal"]);
    expect(ok(await lowScores(env(P.teacherB))).rows.map((r) => r.studentName)).toEqual(["Dev"]);
    expect(ok(await testScoreTrend(env(P.teacherA), { days: 30 })).current).toEqual({ attempts: 2, avgPercent: 55 });
  });
  it("a teacher's panel has no fee lists and no money fields; a teacher with no batches sees nothing, not everything", async () => {
    const a = await needsAttention(env(P.teacherA));
    expect(a.denied).toEqual(["overdue_fees", "unpaid_after_reminder", "pending_admissions", "unclosed_cash"]);
    expect(a.lists.map((l) => l.kind)).toEqual(["absent_streak", "unmarked_attendance", "low_scores"]);
    expect(JSON.stringify(a.lists)).not.toMatch(/amountPaise|overdue|Rs /i);
    expect(a.lists[0].items.map((i) => i.studentName)).toEqual(["Asha"]);
    const c = await needsAttention(env(P.teacherC));
    expect(c.lists.map((l) => l.total)).toEqual([0, 0, 0]);
    expect(ok(await attendanceRate(env(P.teacherC), { from: "2026-12-01", to: "2026-12-31" }))).toMatchObject({ classes: 0, ratePercent: null });
    expect(ok(await batchFill(env(P.teacherC))).batches).toEqual([]);
  });
  it("a branch admin cannot ask for a batch of another branch; students, parents, inactive accounts and unknown roles are denied everything", async () => {
    expect(await attendanceRate(env(P.admin1), { from: "2026-12-01", to: "2026-12-31", batchId: ID.X1 })).toMatchObject({ ok: false, code: "denied" });
    for (const p of [{ ...P.admin1, role: "parent" }, { ...P.admin1, role: "student" }, { ...P.admin1, role: "root" }, { ...P.admin1, active: false }, { ...P.owner, active: false }]) {
      expect(await feesDue(env(p))).toMatchObject({ ok: false, code: "denied" });
      expect(await batchFill(env(p))).toMatchObject({ ok: false, code: "denied" });
    }
    const n = await needsAttention(env({ ...P.admin1, role: "parent" }));
    expect(n.lists).toEqual([]);
  });
  it("an admin with no branch assignment sees nothing", async () => {
    expect(ok(await feesDue(env({ ...P.admin1, branchIds: [] })))).toMatchObject({ outstandingPaise: 0 });
  });
});

describe("reports (DocSpec-shaped data)", () => {
  it("collection report December", async () => {
    const r = ok(await collectionReport(env(P.admin1), { month: "2026-12" }));
    expect(r.kind).toBe("collection_report");
    expect(r.blocks[1]).toEqual({ type: "paragraph", text: "Received Rs 120.00, refunded Rs 10.00, net Rs 110.00 from 2 payments and 1 refunds." });
    const days = r.blocks.find((b) => b.type === "table" && b.columns[0] === "Date");
    expect(days && days.type === "table" && days.rows).toEqual([["2026-12-05", 50, 0, 50], ["2026-12-06", 0, 10, -10], ["2026-12-12", 70, 0, 70]]);
    expect(r.provenance.metric).toBe("collections");
    expect(JSON.stringify(r)).toContain("Window: 2026-12-01 to 2026-12-20");
  });
  it("attendance report: admin sees both batches, a teacher only hers", async () => {
    const t = (r: Awaited<ReturnType<typeof attendanceReport>>) => { const d = ok(r); const tb = d.blocks.find((b) => b.type === "table"); return tb && tb.type === "table" ? tb.rows : []; };
    expect(t(await attendanceReport(env(P.admin1), { month: "2026-12" }))).toEqual([["Math 10", 17, 5, "70.6%"], ["Physics 10", 3, 2, "33.3%"]]);
    expect(t(await attendanceReport(env(P.teacherA), { month: "2026-12" }))).toEqual([["Math 10", 17, 5, "70.6%"]]);
    expect(await attendanceReport(env(P.admin1), { month: "December" })).toMatchObject({ ok: false, code: "invalid" });
  });
});

describe("edge cases", () => {
  it("empty centre: zeros and nulls, empty lists, no errors", async () => {
    const e = await createTestDb(false);
    await applyH05Migration(e);
    const ev = env(P.owner, e);
    expect(ok(await feesDue(ev))).toEqual({ outstandingPaise: 0, studentsWithBalance: 0, enrolmentsWithBalance: 0 });
    expect(ok(await feesOverdue(ev))).toEqual({ overduePaise: 0, studentsOverdue: 0, enrolmentsOverdue: 0 });
    expect(ok(await collections(ev, { from: "2026-12-01", to: "2026-12-31" }))).toMatchObject({ netPaise: 0, byDay: [], byMode: [] });
    expect(ok(await attendanceRate(ev, { from: "2026-12-01", to: "2026-12-31" }))).toMatchObject({ classes: 0, ratePercent: null, perBatch: [] });
    expect(ok(await testScoreTrend(ev))).toMatchObject({ deltaPoints: null, current: { attempts: 0, avgPercent: null } });
    expect(ok(await batchFill(ev))).toMatchObject({ batches: [], fillPercent: null });
    const n = await needsAttention(ev);
    expect(n.lists.map((l) => l.total)).toEqual([0, 0, 0, 0, 0, 0, 0]);
  }, 280_000);
  it("single student: exact numbers, no division surprises", async () => {
    const e = await createTestDb(false);
    await applyH05Migration(e);
    const one = (n: number) => id(9000 + n);
    await e.insert(s.branches).values({ id: one(1), name: "B", code: "B" });
    await e.insert(s.programmes).values({ id: one(2), name: "P" });
    await e.insert(s.batches).values({ id: one(3), branchId: one(1), programmeId: one(2), name: "Solo", capacity: 1 });
    await e.insert(s.students).values({ id: one(4), branchId: one(1), name: "Only", phone: "8111111111" });
    await e.insert(s.enrolments).values({ id: one(5), studentId: one(4), batchId: one(3), branchId: one(1), joinedOn: "2026-12-01", totalFeePaise: 10000 });
    await e.insert(s.feeInstalments).values({ id: one(6), enrolmentId: one(5), branchId: one(1), seq: 1, dueOn: "2026-12-19", amountPaise: 10000 });
    await e.insert(s.attendanceSheets).values({ id: one(7), branchId: one(1), batchId: one(3), sheetDate: "2026-12-18" });
    const ev = env(P.owner, e);
    expect(ok(await feesOverdue(ev))).toEqual({ overduePaise: 10000, studentsOverdue: 1, enrolmentsOverdue: 1 });
    expect(ok(await attendanceRate(ev, { from: "2026-12-01", to: "2026-12-31" }))).toMatchObject({ classes: 1, absent: 0, ratePercent: 100, students: 1 });
    expect(ok(await batchFill(ev)).fillPercent).toBe(100);
    expect(ok(await absenceStreaks(ev, { minDays: 1 })).rows).toEqual([]);
    const n = await needsAttention(ev);
    expect(n.lists.find((l) => l.kind === "overdue_fees")?.items).toHaveLength(1);
  }, 280_000);
});

const uuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

describe("Codex r8 regressions (H5-03 .. H5-17)", () => {
  it("H5-03: deactivating a branch hides it from every operational and fee query, even for a teacher whose assignment is preserved", async () => {
    await db.execute(sql`update branches set active = false where id = ${ID.b1}::uuid`);
    try {
      expect(ok(await feesDue(env(P.admin1)))).toMatchObject({ outstandingPaise: 0 });
      expect(ok(await batchFill(env(P.admin1))).batches).toEqual([]);
      expect(ok(await attendanceRate(env(P.teacherA), { from: "2026-12-01", to: "2026-12-31" }))).toMatchObject({ classes: 0, ratePercent: null });
      expect((await needsAttention(env(P.teacherA))).lists.map((l) => l.total)).toEqual([0, 0, 0]);
      expect(ok(await feesDue(env(P.owner)))).toMatchObject({ outstandingPaise: 99900 }); // only the other, still-live branch
    } finally {
      await db.execute(sql`update branches set active = true where id = ${ID.b1}::uuid`);
    }
  });

  it("H5-04: a teacher assignment revoked AFTER the audience lookup and BEFORE the data statement still returns nothing (scope is re-checked inside the SQL)", async () => {
    const before = ok(await absenceStreaks(env(P.teacherA)));
    expect(before.total).toBe(1); // Asha, 3 days
    let revoked = false;
    const racing: MetricEnv = { ...env(P.teacherA), afterAudience: async () => { await db.execute(sql`delete from batch_teachers where batch_id = ${ID.M1}::uuid and teacher_id = ${ID.teacherA}::uuid`); revoked = true; } };
    try {
      const after = ok(await absenceStreaks(racing));
      expect(revoked).toBe(true);
      expect(after).toMatchObject({ total: 0, rows: [] });
    } finally {
      await db.execute(sql`insert into batch_teachers (batch_id, teacher_id) values (${ID.M1}::uuid, ${ID.teacherA}::uuid) on conflict do nothing`);
    }
    expect(ok(await absenceStreaks(env(P.teacherA))).total).toBe(1);
  });

  it("H5-06: marked absent on one class of the day but unmarked (present) on the other class of that day does NOT extend a streak", async () => {
    await db.insert(s.timetableOccurrences).values({ id: id(800), batchId: ID.M1, branchId: ID.b1, date: "2026-12-19", startMin: 1000, endMin: 1060 });
    await db.insert(s.attendanceSheets).values({ id: id(801), occurrenceId: id(800), branchId: ID.b1, batchId: ID.M1, sheetDate: "2026-12-19" });
    try {
      // 12-19 now has two counted sheets; Asha is absent on the first only, Chitra likewise => neither day is "all absent". Only Dev (Physics, 12-18 and 12-19) remains.
      const r = ok(await absenceStreaks(env(P.admin1), { minDays: 1 }));
      expect(r.rows.map((x) => [x.studentName, x.streakDays])).toEqual([["Dev", 2]]);
    } finally {
      await db.execute(sql`delete from attendance_sheets where id = ${id(801)}::uuid`);
      await db.execute(sql`delete from timetable_occurrences where id = ${id(800)}::uuid`);
    }
  });

  it("H5-07: collections read payments and refunds in ONE statement (one snapshot)", async () => {
    // Count MATERIAL statements (everything except the timeout setter) executed through the transaction: two statements in one READ COMMITTED
    // transaction would still be two snapshots, so counting the wrapper alone is not enough. A two-query implementation makes this 2 and fails.
    const material: string[] = [];
    const counting = new Proxy(db as object, {
      get: (t, k) => k === "transaction"
        ? (cb: (tx: unknown) => unknown, ...rest: unknown[]) => (db.transaction as (...x: unknown[]) => unknown)((tx: object) => cb(new Proxy(tx, { get: (tt, kk) => kk === "execute" ? (q: unknown) => { const text = JSON.stringify(q); if (!text.includes("statement_timeout")) material.push(text); return (tt as { execute: (x: unknown) => unknown }).execute(q); } : (tt as Record<string | symbol, unknown>)[kk] })), ...rest)
        : (t as Record<string | symbol, unknown>)[k],
    }) as unknown as DB;
    const r = await collections(env(P.admin1, counting), { from: "2026-12-01", to: "2026-12-31" });
    expect(ok(r)).toMatchObject({ netPaise: 11000 });
    expect(material).toHaveLength(1);
    expect(material[0]).toContain("payments");
    expect(material[0]).toContain("refunds");
  });

  it("H5-08: the perf test refuses anything that is not a loopback database named gc_h05_*", () => {
    expect(() => assertDisposableTarget("postgres://u:p@127.0.0.1:55445/gc_h05_perf")).not.toThrow();
    expect(() => assertDisposableTarget("postgres://u:p@db.supabase.co:5432/postgres")).toThrow(/non-loopback/);
    expect(() => assertDisposableTarget("postgres://u:p@127.0.0.1:5432/postgres")).toThrow(/gc_h05_/);
    expect(() => assertDisposableTarget("postgres://u:p@localhost:5432/gc")).toThrow(/gc_h05_/);
    expect(() => assertDisposableTarget(undefined)).toThrow();
  });

  it("H5-10: a student's latest attempt is chosen by exact time, not by UUID or date; an attempt made before the join date is not counted", async () => {
    // (a) Bilal joined 12-15. A 10% attempt on 12-14 predates his enrolment: the 30-day trend still has 3 current attempts averaging 46.7.
    await db.insert(s.attempts).values({ id: id(810), testId: id(500), studentId: ID.S2, batchId: ID.M1, branchId: ID.b1, startedAt: new Date("2026-12-14T05:00:00Z"), deadlineAt: new Date("2026-12-14T06:00:00Z"), submittedAt: new Date("2026-12-14T05:00:00Z"), scoreHundredths: 100 });
    try {
      expect((await testScoreTrend(env(P.admin1), { days: 30 })).ok && ok(await testScoreTrend(env(P.admin1), { days: 30 })).current).toEqual({ attempts: 3, avgPercent: 46.7 });
    } finally {
      await db.execute(sql`delete from attempts where id = ${id(810)}::uuid`);
    }
    // (b) Bilal scored 30% at 00:30 IST on 12-20 and 100% that afternoon on another published test: the latest is 100%, so he is NOT low any more.
    await db.insert(s.tests).values({ id: id(504), branchId: ID.b1, batchId: ID.M1, title: "Afternoon quiz", status: "published", startsAt: new Date("2026-11-01T00:00:00Z"), endsAt: new Date("2026-12-31T00:00:00Z"), durationMin: 30 });
    await db.insert(s.testQuestions).values({ id: id(606), testId: id(504), branchId: ID.b1, ord: 1, type: "numeric", body: "q", answer: { value: "1" }, marks: 10 });
    await db.insert(s.attempts).values({ id: id(0), testId: id(504), studentId: ID.S2, batchId: ID.M1, branchId: ID.b1, startedAt: new Date("2026-12-20T08:00:00Z"), deadlineAt: new Date("2026-12-20T09:00:00Z"), submittedAt: new Date("2026-12-20T08:00:00Z"), scoreHundredths: 1000 });
    try {
      expect(ok(await lowScores(env(P.admin1))).rows.map((r) => r.studentName)).toEqual(["Dev"]);
    } finally {
      await db.execute(sql`delete from attempts where test_id = ${id(504)}::uuid`);
      await db.execute(sql`delete from test_questions where id = ${id(606)}::uuid`);
      await db.execute(sql`delete from tests where id = ${id(504)}::uuid`);
    }
  });

  it("H5-11: a student in two batches is counted once overall; student-classes and distinct sheets are reported separately", async () => {
    await db.insert(s.enrolments).values({ id: id(820), studentId: ID.S1, batchId: ID.P1, branchId: ID.b1, joinedOn: "2026-12-01", totalFeePaise: 0 });
    try {
      // Asha now also attends Physics: sheets 12-17,18,19 with no exception = 3 more classes, 0 absent. Math 17 + Physics (S4 3 + Asha 3) = 6 => 23 classes, 7 absent, 16/23 = 69.6.
      const v = ok(await attendanceRate(env(P.admin1), { from: "2026-12-01", to: "2026-12-31" }));
      expect(v).toMatchObject({ classes: 23, absent: 7, students: 4, sheets: 9, ratePercent: 69.6 });
      expect(v.perBatch.map((b) => [b.batchName, b.classes])).toEqual([["Math 10", 17], ["Physics 10", 6]]);
    } finally {
      await db.execute(sql`delete from enrolments where id = ${id(820)}::uuid`);
    }
  });

  it("H5-13: a payment dated after the as-of date never clears overdue fees or appears in collections", async () => {
    await db.insert(s.payments).values({ id: id(830), branchId: ID.b1, enrolmentId: ID.eS4, studentId: ID.S4, amountPaise: 40000, mode: "cash", receivedOn: "2026-12-25", receiptNo: 30 });
    try {
      expect(ok(await feesOverdue(env(P.admin1)))).toMatchObject({ overduePaise: 46000, studentsOverdue: 2 });
      expect(ok(await collections(env(P.admin1), { from: "2026-12-01", to: "2026-12-31" }))).toMatchObject({ receivedPaise: 12000 });
    } finally {
      await db.execute(sql`delete from payments where id = ${id(830)}::uuid`);
    }
  });

  it("H5-14: every query runs with a transaction-local statement timeout of 3 s; long lists are capped in SQL with a truncation flag and exact totals", async () => {
    const [t] = await run<{ statement_timeout: string }>(db, sql`show statement_timeout`);
    expect(t.statement_timeout).toBe("3s");
    await db.execute(sql`insert into batches (id, branch_id, programme_id, name, capacity) select ('00000000-0000-4000-8900-' || lpad(g::text, 12, '0'))::uuid, ${ID.b1}::uuid, ${ID.prog}::uuid, 'Bulk ' || lpad(g::text, 3, '0'), 10 from generate_series(1, 205) g`);
    try {
      // 2 real batches (cap 4 + 2, 4 enrolled) + 205 empty batches of capacity 10 => capacity 2056, enrolled 4, fill 4/2056 = 0.2%.
      const f = ok(await batchFill(env(P.admin1)));
      expect(f.batches).toHaveLength(200);
      expect(f).toMatchObject({ batchesTruncated: true, totalCapacity: 2056, totalEnrolled: 4, fillPercent: 0.2 });
    } finally {
      await db.execute(sql`delete from batches where id::text like '00000000-0000-4000-8900-%'`);
    }
  });

  it("H5-15: admissions, unclosed cash and unmarked classes appear with their sources; a teacher sees only unmarked classes of own batches", async () => {
    await db.insert(s.registrationRequests).values({ id: id(840), branchId: ID.b1, name: "Hari", phone: "7000000001", status: "pending", createdAt: new Date("2026-12-17T10:00:00Z") });
    await db.insert(s.timetableOccurrences).values([
      { id: id(841), batchId: ID.M1, branchId: ID.b1, date: "2026-12-18", startMin: 600, endMin: 660, subject: "Algebra" },
      { id: id(842), batchId: ID.P1, branchId: ID.b1, date: "2026-12-18", startMin: 600, endMin: 660, subject: "Motion", status: "completed" },
    ]);
    try {
      const by = Object.fromEntries((await needsAttention(env(P.admin1))).lists.map((l) => [l.kind, l]));
      expect(by.pending_admissions.items.map((i) => [i.reason, i.days])).toEqual([["Request from Hari, waiting 3 days", 3]]);
      expect(by.unmarked_attendance.items.map((i) => i.reason)).toEqual(["Math 10, Algebra on 2026-12-18: attendance not marked"]);
      const a = Object.fromEntries((await needsAttention(env(P.teacherA))).lists.map((l) => [l.kind, l]));
      expect(a.unmarked_attendance.total).toBe(1);
      const b = Object.fromEntries((await needsAttention(env(P.teacherB))).lists.map((l) => [l.kind, l]));
      expect(b.unmarked_attendance.total).toBe(0);
    } finally {
      await db.execute(sql`delete from timetable_occurrences where id in (${id(841)}::uuid, ${id(842)}::uuid)`);
      await db.execute(sql`delete from registration_requests where id = ${id(840)}::uuid`);
    }
  });

  it("H5-16: the deny-all policy is RESTRICTIVE, and a reminder whose branch does not match its enrolment is rejected by the database", async () => {
    const pol = rowsOf<{ permissive: string; cmd: string }>(await db.execute(sql`select permissive, cmd from pg_policies where tablename = 'harness_fee_reminders'`));
    expect(pol).toEqual([{ permissive: "RESTRICTIVE", cmd: "ALL" }]);
    await expect(db.execute(sql`insert into harness_fee_reminders (enrolment_id, branch_id, sent_on) values (${ID.eS1}::uuid, ${ID.b2}::uuid, '2026-12-01')`)).rejects.toThrow();
  });

  it("H5-17 / H5-05: report cells are typed numbers (a refund-only day is the number -10), and the canonical DocSpec carries v:1, a confidentiality line and a verifiable digest", async () => {
    const r = ok(await collectionReport(env(P.admin1), { month: "2026-12" }));
    const spec = toDocSpec(r);
    expect(spec.v).toBe(1);
    expect(spec.confidentiality).toBe("Confidential: Gaurav Classes staff only. Prepared for branch_admin as of 2026-12-20.");
    const day = spec.blocks.find((b) => b.type === "table" && b.columns[0] === "Date");
    expect(day && day.type === "table" && day.rows[1]).toEqual(["2026-12-06", 0, 10, -10]);
    expect(JSON.stringify(spec)).not.toContain("align");
    const env1 = reportEnvelope(r);
    expect(env1.rights).toMatchObject({ category: "fees", permission: "fees.view", role: "branch_admin", actorId: ID.admin1, requires: [`branch:${ID.b1}`], asOf: TODAY, sensitivity: "private" });
    expect(verifyReportEnvelope(env1)).toBe(true);
    expect(verifyReportEnvelope({ ...env1, doc: { ...env1.doc, title: "Tampered" } })).toBe(false);
    const att = reportEnvelope(ok(await attendanceReport(env(P.teacherA), { month: "2026-12" })));
    expect(att.rights).toMatchObject({ category: "attendance", permission: "attendance.mark", role: "teacher", actorId: ID.teacherA, requires: [`branch:${ID.b1}`, `batch:${ID.M1}`], contributingBranchIds: [ID.b1] });
  });
});

describe("harness tools (model-facing, private, minimal)", () => {
  const ctxFor = (p: MetricEnv["principal"]) => fakeCtx({ db, authority: { actorId: p.userId, role: p.role as never, active: p.active, branchIds: p.branchIds, all: p.all, loadedAt: FIXED_NOW.getTime() } });
  const all = [metricFeesTool, metricClassTool, metricAttentionTool, metricReportAttendanceTool, metricReportCollectionTool];
  it("every tool passes the registry validation and declares private (D2) output", () => {
    for (const t of all) { expect(validateTool(t as never), t.name).toEqual([]); expect(t.data.emits, t.name).toBe("D2"); }
    const reg = new ToolRegistry();
    for (const t of all) reg.register(t as never);
  });
  it("offer time: a teacher is never offered the fee tools or the collection report; an admin is offered everything", () => {
    for (const t of [metricFeesTool, metricReportCollectionTool]) {
      expect(offerBlock(t as never, "teacher", "chat")).toBe("permission");
      expect(offerBlock(t as never, "branch_admin", "chat")).toBeNull();
      expect(offerBlock(t as never, "student", "chat")).toBe("permission");
    }
    for (const t of [metricClassTool, metricAttentionTool, metricReportAttendanceTool]) expect(offerBlock(t as never, "teacher", "chat")).toBeNull();
  });
  it("execute time: a teacher's call to a fee tool is denied, and an inactive admin is denied", async () => {
    expect(await metricFeesTool.run(ctxFor(P.teacherA), { metric: "fees_due" })).toMatchObject({ ok: false, code: "denied" });
    expect(await metricReportCollectionTool.run(ctxFor(P.teacherA), { month: "2026-12" })).toMatchObject({ ok: false, code: "denied" });
    expect(await metricFeesTool.run(ctxFor({ ...P.admin1, active: false }), { metric: "fees_due" })).toMatchObject({ ok: false, code: "denied" });
  });
  it("H5-01: exact numbers for a group of 3 or more (owner: 3 overdue enrolments, 145900); a group of 1 or 2 (branch admin: 2) is suppressed", async () => {
    const big = (await metricFeesTool.run(ctxFor(P.owner), { metric: "fees_overdue" })) as never;
    metricFeesTool.output.parse(big);
    expect(big).toMatchObject({ ok: true, metric: "fees_overdue", suppressed: false, value: { overduePaise: 145900, enrolmentsOverdue: 3 }, lineage: { label: "trusted", data: "D2" } });
    const small = (await metricFeesTool.run(ctxFor(P.admin1), { metric: "fees_overdue" })) as never;
    metricFeesTool.output.parse(small);
    expect(small).toMatchObject({ ok: true, suppressed: true });
    expect((small as { value?: unknown }).value).toBeUndefined();
  });
  it("H5-02 / H5-09: no tool output for any role contains a uuid, a batch or student name, a student alias or an amount per person", async () => {
    const outs: unknown[] = [];
    for (const p of [P.owner, P.admin1, P.teacherA, P.teacherB]) {
      for (const input of [{ metric: "attendance_rate" as const, from: "2026-12-01", to: "2026-12-31" }, { metric: "absence_streaks" as const, minDays: 1 }, { metric: "test_score_trend" as const, days: 30 }, { metric: "batch_fill" as const }]) outs.push(await metricClassTool.run(ctxFor(p), input));
      outs.push(await metricAttentionTool.run(ctxFor(p), {}), await metricReportAttendanceTool.run(ctxFor(p), { month: "2026-12" }));
      if (p === P.owner || p === P.admin1) outs.push(await metricFeesTool.run(ctxFor(p), { metric: "collections", from: "2026-12-01", to: "2026-12-31" }), await metricReportCollectionTool.run(ctxFor(p), { month: "2026-12" }), await metricFeesTool.run(ctxFor(p), { metric: "fees_due" }));
    }
    for (const o of outs) {
      const j = JSON.stringify(o);
      expect(j).not.toMatch(uuidRe);
      expect(j).not.toMatch(/Asha|Bilal|Chitra|Dev|Math 10|Physics 10|Other 10|stu_|studentName/);
    }
    // class metrics are TOTALS only: no per-batch rows (not even labels), so a one-student batch can never be singled out (H5N-02)
    const a = (await metricClassTool.run(ctxFor(P.owner), { metric: "batch_fill" })) as never;
    metricClassTool.output.parse(a);
    expect(Object.keys((a as { value: object }).value).sort()).toEqual(["fillPercent", "totalCapacity", "totalEnrolled"]);
  });
  it("teacher scope through the tool: own batch only, other batch denied", async () => {
    const own = (await metricClassTool.run(ctxFor(P.teacherA), { metric: "attendance_rate", from: "2026-12-01", to: "2026-12-31" })) as never;
    metricClassTool.output.parse(own);
    expect(own).toMatchObject({ ok: true, suppressed: false, value: { classes: 17, students: 3 } });
    expect(await metricClassTool.run(ctxFor(P.teacherA), { metric: "attendance_rate", from: "2026-12-01", to: "2026-12-31", batchId: ID.P1 })).toMatchObject({ ok: false, code: "denied" });
  });
  it("H5-18: the output schemas bind each metric to its value shape; a fully denied panel is an explicit denied result", async () => {
    const good = (await metricFeesTool.run(ctxFor(P.owner), { metric: "fees_overdue" })) as { provenance: unknown; lineage: unknown };
    const swapped = { ...good, value: { receivedPaise: 1, refundedPaise: 0, netPaise: 1, paymentCount: 3, refundCount: 0, byMode: [], byDay: [] } };
    expect(metricFeesTool.output.safeParse(swapped).success).toBe(false);
    expect(metricFeesTool.output.safeParse({ ok: true, metric: "fees_due", suppressed: false }).success).toBe(false);
    expect(await metricAttentionTool.run(ctxFor({ ...P.admin1, role: "parent" }), {})).toMatchObject({ ok: false, code: "denied" });
    const panel = (await metricAttentionTool.run(ctxFor(P.owner), {})) as never;
    metricAttentionTool.output.parse(panel);
    expect(panel).toMatchObject({ ok: true, asOf: TODAY, unavailable: ["timetable_conflicts", "certificate_and_correction_requests", "draft_reviews"] });
  });
  it("report tools hand back a digest and counts, never the document", async () => {
    const rep = (await metricReportAttendanceTool.run(ctxFor(P.admin1), { month: "2026-12" })) as never;
    metricReportAttendanceTool.output.parse(rep);
    expect(rep).toMatchObject({ ok: true, kind: "attendance_report", blocks: 4 });
    expect(JSON.stringify(rep)).not.toContain("Math");
    const ref = reportEnvelope(ok(await attendanceReport(env(P.admin1), { month: "2026-12" })));
    expect((rep as { digest: string }).digest).toBe(ref.digest);
  });
});

describe("Codex r11 regressions (H5N-01 .. H5N-11 and the H5 partials)", () => {
  const ctxFor = (p: MetricEnv["principal"]) => fakeCtx({ db, authority: { actorId: p.userId, role: p.role as never, active: p.active, branchIds: p.branchIds, all: p.all, loadedAt: FIXED_NOW.getTime() } });
  const authOf = (p: MetricEnv["principal"], active = true) => ({ actorId: p.userId, role: p.role as never, active, branchIds: p.branchIds, all: p.all, loadedAt: FIXED_NOW.getTime() });
  const timeoutError = () => new Error("Failed query", { cause: Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }) });

  it("H5N-01: a suppressed answer carries NO row count anywhere (provenance sources empty, lineage only names the metric), for metrics and for the panel", async () => {
    const small = (await metricFeesTool.run(ctxFor(P.admin1), { metric: "fees_overdue" })) as { suppressed: boolean; provenance: { sources: unknown[] }; lineage: { from: string[] } };
    expect(small.suppressed).toBe(true);
    expect(small.provenance.sources).toEqual([]);
    expect(small.lineage.from).toEqual(["metric:fees_overdue@2"]);
    expect(JSON.stringify(small)).not.toMatch(/rows|enrolments:/);
    const panel = (await metricAttentionTool.run(ctxFor(P.admin1), {})) as { ok: true; lists: { kind: string; suppressed: boolean; total: number | null; provenance: { sources: unknown[] }; lineage: { from: string[] } }[] };
    const hidden = panel.lists.filter((l) => l.suppressed);
    expect(hidden.map((l) => l.kind)).toContain("overdue_fees"); // 2 overdue enrolments
    for (const l of hidden) { expect(l.total).toBeNull(); expect(l.provenance.sources).toEqual([]); expect(l.lineage.from).toHaveLength(1); }
    expect(JSON.stringify(hidden)).not.toMatch(/rows/);
  });

  it("H5N-02: collections hide when either leg is small (3 payments + 1 refund is hidden), and a shown answer is totals only (no per-day or per-mode rows)", async () => {
    const pay = (n: number) => ({ id: id(860 + n), branchId: ID.b1, enrolmentId: ID.eS3, studentId: ID.S3, amountPaise: 100, mode: "cash" as const, receivedOn: "2026-07-10", receiptNo: 60 + n });
    await db.insert(s.payments).values([pay(0), pay(1), pay(2)]);
    try {
      const shown = (await metricFeesTool.run(ctxFor(P.owner), { metric: "collections", from: "2026-07-01", to: "2026-07-31" })) as { suppressed: boolean; value: object };
      expect(shown.suppressed).toBe(false);
      expect(Object.keys(shown.value).sort()).toEqual(["netPaise", "paymentCount", "receivedPaise", "refundCount", "refundedPaise"]);
      expect(shown.value).toEqual({ receivedPaise: 300, refundedPaise: 0, netPaise: 300, paymentCount: 3, refundCount: 0 });
      await db.insert(s.refunds).values({ id: id(863), branchId: ID.b1, paymentId: id(860), enrolmentId: ID.eS3, amountPaise: 50, mode: "cash", reason: "adjustment", refundedOn: "2026-07-11" });
      const hidden = (await metricFeesTool.run(ctxFor(P.owner), { metric: "collections", from: "2026-07-01", to: "2026-07-31" })) as { suppressed: boolean; value?: unknown };
      expect(hidden.suppressed).toBe(true); // one refund would otherwise be identifiable
      expect(hidden.value).toBeUndefined();
    } finally {
      await db.execute(sql`delete from refunds where id = ${id(863)}::uuid`);
      await db.execute(sql`delete from payments where id in (${id(860)}::uuid, ${id(861)}::uuid, ${id(862)}::uuid)`);
    }
    // students and enrolments are both judged: 2 students with 3 enrolments is still small
    const fd = (await metricFeesTool.run(ctxFor(P.admin1), { metric: "fees_due" })) as { suppressed: boolean };
    expect(fd.suppressed).toBe(false); // 3 students, 3 enrolments
  });

  it("H5-18: the output schema requires a value when shown, forbids one (and any count) when suppressed, and binds the metric and report kind", async () => {
    const good = (await metricFeesTool.run(ctxFor(P.owner), { metric: "fees_overdue" })) as { ok: true; suppressed: false; value: object; provenance: object; lineage: object };
    expect(metricFeesTool.output.safeParse(good).success).toBe(true);
    const noValue = { ...good } as Record<string, unknown>; delete noValue.value;
    expect(metricFeesTool.output.safeParse(noValue).success).toBe(false);
    const sup = (await metricFeesTool.run(ctxFor(P.admin1), { metric: "fees_overdue" })) as Record<string, unknown>;
    expect(metricFeesTool.output.safeParse(sup).success).toBe(true);
    expect(metricFeesTool.output.safeParse({ ...sup, value: good.value }).success).toBe(false);
    expect(metricFeesTool.output.safeParse({ ...sup, provenance: { ...(sup.provenance as object), sources: [{ table: "enrolments", rows: 2 }] } }).success).toBe(false);
    expect(metricFeesTool.output.safeParse({ ...good, metric: "fees_due" }).success).toBe(false); // value shape of another metric
    expect(metricFeesTool.output.safeParse({ ok: false, metric: "something_else", code: "denied", reason: "x" }).success).toBe(false);
    const rep = (await metricReportAttendanceTool.run(ctxFor(P.owner), { month: "2026-12" })) as Record<string, unknown>;
    expect(metricReportAttendanceTool.output.safeParse(rep).success).toBe(true);
    expect(metricReportAttendanceTool.output.safeParse({ ...rep, kind: "collection_report" }).success).toBe(false);
    expect(metricReportAttendanceTool.output.safeParse({ ...rep, metric: "metric_report_collection" }).success).toBe(false);
  });

  it("H5-04: a student, batch or test from a different branch than the enrolment is excluded (same-branch equality across joins), even for the all-branches owner", async () => {
    await db.insert(s.students).values({ id: id(870), branchId: ID.b2, name: "Mismatch", phone: "8000000870" });
    await db.insert(s.enrolments).values({ id: id(871), studentId: id(870), batchId: ID.M1, branchId: ID.b1, joinedOn: "2026-10-01", totalFeePaise: 50000, status: "active" });
    try {
      expect(ok(await feesDue(env(P.owner)))).toMatchObject({ outstandingPaise: 175900, enrolmentsWithBalance: 4 }); // unchanged: no +50000
      expect(ok(await batchFill(env(P.owner), { batchId: ID.M1 }))).toMatchObject({ totalEnrolled: 3 });
    } finally {
      await db.execute(sql`delete from enrolments where id = ${id(871)}::uuid`);
      await db.execute(sql`delete from students where id = ${id(870)}::uuid`);
    }
  });

  it("H5-14: every statement, including the named-batch access check, runs inside the timeout-guarded transaction (a direct db.execute would throw here)", async () => {
    const direct = new Proxy(db as object, { get: (t, k) => (k === "execute" ? () => { throw new Error("direct db.execute is not allowed"); } : (t as Record<string | symbol, unknown>)[k]) }) as unknown as DB;
    expect(ok(await feesOverdue(env(P.admin1, direct), { batchId: ID.M1 }))).toEqual({ overduePaise: 6000, studentsOverdue: 1, enrolmentsOverdue: 1 });
    expect(await feesOverdue(env(P.teacherB, direct), { batchId: ID.M1 })).toMatchObject({ ok: false, code: "denied" });
  });

  it("H5N-11: a cancelled statement becomes a typed 'unavailable' outcome, the panel keeps its other sections, and the next call works", async () => {
    const failing = new Proxy(db as object, { get: (t, k) => (k === "transaction" ? async () => { throw timeoutError(); } : (t as Record<string | symbol, unknown>)[k]) }) as unknown as DB;
    expect(await feesOverdue(env(P.admin1, failing))).toEqual({ ok: false, code: "unavailable", reason: "The data store took too long to answer; try again in a moment." });
    const tool = (await metricFeesTool.run(fakeCtx({ db: failing, authority: authOf(P.admin1) }), { metric: "fees_due" })) as { ok: boolean; code?: string };
    expect(tool).toMatchObject({ ok: false, code: "unavailable" });
    expect(metricFeesTool.output.safeParse(tool).success).toBe(true);
    // only the unmarked-classes query is cancelled
    const partial = new Proxy(db as object, {
      get: (t, k) => k === "transaction"
        ? (cb: (tx: unknown) => unknown, ...rest: unknown[]) => (db.transaction as (...x: unknown[]) => unknown)((tx: object) => cb(new Proxy(tx, { get: (tt, kk) => kk === "execute" ? (q: unknown) => { if (JSON.stringify(q).includes("timetable_occurrences")) throw timeoutError(); return (tt as { execute: (x: unknown) => unknown }).execute(q); } : (tt as Record<string | symbol, unknown>)[kk] })), ...rest)
        : (t as Record<string | symbol, unknown>)[k],
    }) as unknown as DB;
    const panel = await needsAttention(env(P.admin1, partial));
    expect(panel.timedOut).toEqual(["unmarked_attendance"]);
    expect(panel.lists.map((l) => l.kind)).toEqual(["overdue_fees", "unpaid_after_reminder", "pending_admissions", "unclosed_cash", "absent_streak", "low_scores"]);
    expect(ok(await feesDue(env(P.admin1)))).toMatchObject({ outstandingPaise: 76000 }); // the connection pool is still usable
  });

  it("H5N-07: a refund-only day counts as an unclosed cash day and the amount is NET cash (payments minus cash refunds)", async () => {
    const by = Object.fromEntries((await needsAttention(env(P.admin1))).lists.map((l) => [l.kind, l]));
    expect(by.unclosed_cash.items.map((i) => i.amountPaise)).toEqual([7000, -1000]);
    await db.insert(s.refunds).values({ id: id(880), branchId: ID.b1, paymentId: id(202), enrolmentId: ID.eS1, amountPaise: 2000, mode: "cash", reason: "adjustment", refundedOn: "2026-12-12" });
    try {
      const mixed = Object.fromEntries((await needsAttention(env(P.admin1))).lists.map((l) => [l.kind, l]));
      expect(mixed.unclosed_cash.items.map((i) => [i.reason.slice(0, 10), i.amountPaise])).toEqual([["2026-12-12", 5000], ["2026-12-06", -1000]]); // 7000 - 2000
      await db.execute(sql`insert into cash_closes (branch_id, close_date, expected_paise, counted_paise, closed_by) values (${ID.b1}::uuid, '2026-12-06', -1000, -1000, ${ID.admin1}::uuid)`);
      const closed = Object.fromEntries((await needsAttention(env(P.admin1))).lists.map((l) => [l.kind, l]));
      expect(closed.unclosed_cash.items.map((i) => i.reason.slice(0, 10))).toEqual(["2026-12-12"]);
    } finally {
      await db.execute(sql`delete from cash_closes where branch_id = ${ID.b1}::uuid and close_date = '2026-12-06'`);
      await db.execute(sql`delete from refunds where id = ${id(880)}::uuid`);
    }
  });

  it("H5N-08: a counted extra class with no sheet is an unmarked class (same status rule as the dashboard)", async () => {
    await db.insert(s.timetableOccurrences).values({ id: id(881), batchId: ID.M1, branchId: ID.b1, date: "2026-12-18", startMin: 700, endMin: 760, subject: "Extra", status: "extra" });
    try {
      const a = Object.fromEntries((await needsAttention(env(P.teacherA))).lists.map((l) => [l.kind, l]));
      expect(a.unmarked_attendance.items.map((i) => i.reason)).toEqual(["Math 10, Extra on 2026-12-18: attendance not marked"]);
    } finally {
      await db.execute(sql`delete from timetable_occurrences where id = ${id(881)}::uuid`);
    }
  });

  it("H5N-09: a reminder backfilled to 12-01 stores the balance AS OF 12-01 (20000: only the 11-15 instalment was due), not today's 40000", async () => {
    expect(ok(await feesOverdue(env(P.admin1), { batchId: ID.P1 }))).toMatchObject({ overduePaise: 40000 });
    expect(await logFeeReminder(env(P.admin1), { enrolmentId: ID.eS4, sentOn: "2026-12-01", channel: "call" })).toEqual({ ok: true });
    try {
      const [row] = rowsOf<{ overdue_paise: number }>(await db.execute(sql`select overdue_paise from harness_fee_reminders where enrolment_id = ${ID.eS4}::uuid and sent_on = '2026-12-01' and channel = 'call'`));
      expect(row.overdue_paise).toBe(20000);
    } finally {
      await db.execute(sql`delete from harness_fee_reminders where enrolment_id = ${ID.eS4}::uuid and channel = 'call'`);
    }
  });

  it("H5N-10 / H5-16: the packet upgrades a database that already holds duplicate and mismatched reminders, and (R1) no enrolment-side trigger writes harness data", async () => {
    const old = await createTestDb(false);
    await seedFixture(old);
    // createTestDb already ran the journaled 0028; rebuild the OLD (pre-unique-key) shape it is meant to upgrade.
    await old.execute(sql`drop table harness_fee_reminders`);
    await old.execute(sql`create table harness_fee_reminders (id uuid primary key default gen_random_uuid(), enrolment_id uuid not null references enrolments(id), branch_id uuid not null references branches(id), sent_on date not null, channel text not null default 'whatsapp', overdue_paise integer not null default 0, recorded_by uuid, created_at timestamptz not null default now())`);
    await old.execute(sql`insert into harness_fee_reminders (enrolment_id, branch_id, sent_on, channel, overdue_paise, created_at) values
      (${ID.eS1}::uuid, ${ID.b1}::uuid, '2026-12-01', 'whatsapp', 100, '2026-12-01 05:00+00'), (${ID.eS1}::uuid, ${ID.b1}::uuid, '2026-12-01', 'whatsapp', 200, '2026-12-01 06:00+00'),
      (${ID.eS1}::uuid, ${ID.b1}::uuid, '2026-12-01', 'call', 300, '2026-12-01 07:00+00'), (${ID.eS4}::uuid, ${ID.b2}::uuid, '2026-12-02', 'whatsapp', 400, '2026-12-02 05:00+00')`);
    await applyH05Migration(old); // would fail with 23505 on the unique index before the upgrade step existed
    const rows = rowsOf<{ eid: string; branch: string; ch: string; paise: number }>(await old.execute(sql`select enrolment_id::text as eid, branch_id::text as branch, channel as ch, overdue_paise as paise from harness_fee_reminders order by sent_on, channel, overdue_paise`));
    expect(rows).toEqual([
      { eid: ID.eS1, branch: ID.b1, ch: "call", paise: 300 },
      { eid: ID.eS1, branch: ID.b1, ch: "whatsapp", paise: 100 }, // the EARLIEST of the two identical contacts is kept
      { eid: ID.eS4, branch: ID.b1, ch: "whatsapp", paise: 400 }, // branch repaired to the enrolment's branch
    ]);
    await applyH05Migration(old); // idempotent
    // R1: the enrolment-side follow trigger is deferred, so a branch correction on an enrolment must not touch harness data while the harness is dormant.
    expect(process.env.HARNESS_ENABLED).toBeUndefined();
    const trg = rowsOf<{ n: number }>(await old.execute(sql`select count(*)::int as n from pg_trigger where tgname = 'harness_fee_reminders_follow_trg' and not tgisinternal`));
    expect(trg[0].n).toBe(0);
    const fn = rowsOf<{ n: number }>(await old.execute(sql`select count(*)::int as n from pg_proc where proname = 'harness_fee_reminders_follow_enrolment'`));
    expect(fn[0].n).toBe(0);
    const before = rowsOf<{ branch: string }>(await old.execute(sql`select branch_id::text as branch from harness_fee_reminders where enrolment_id = ${ID.eS4}::uuid`));
    await old.execute(sql`update enrolments set branch_id = ${ID.b2}::uuid where id = ${ID.eS4}::uuid`);
    const after = rowsOf<{ branch: string }>(await old.execute(sql`select branch_id::text as branch from harness_fee_reminders where enrolment_id = ${ID.eS4}::uuid`));
    expect(after).toEqual(before);
    expect(after[0].branch).toBe(ID.b1);
  }, 280_000);

  it("H5-05 / H5N-05: the digest survives a JSONB round-trip (key order), covers the source provenance, and cannot be reused for a different snapshot", async () => {
    const e = reportEnvelope(ok(await attendanceReport(env(P.teacherA), { month: "2026-12" })));
    const [row] = rowsOf<{ j: unknown }>(await db.execute(sql`select ${JSON.stringify(e)}::jsonb as j`));
    const back = (typeof row.j === "string" ? JSON.parse(row.j) : row.j) as typeof e;
    expect(JSON.stringify(back)).not.toBe(JSON.stringify(e)); // jsonb really did reorder keys, so a naive JSON digest would fail here
    expect(verifyReportEnvelope(back)).toBe(true);
    expect(verifyReportEnvelope({ ...e, source: { ...e.source, version: e.source.version + 1 } })).toBe(false);
    expect(verifyReportEnvelope({ ...e, source: { ...e.source, sources: e.source.sources.map((x) => ({ ...x, rows: x.rows + 1 })) } })).toBe(false);
    expect(verifyReportEnvelope({ ...e, rights: { ...e.rights, actorId: ID.teacherB } })).toBe(false);
  });

  it("H5-05 / H5-04: delivery re-checks the live source rights, so an old teacher snapshot stops downloading when the batch is revoked, the branch is switched off, or the account changes", async () => {
    const e = reportEnvelope(ok(await attendanceReport(env(P.teacherA), { month: "2026-12" })));
    expect(await authorizeReportDelivery(db, e, authOf(P.teacherA))).toEqual({ ok: true });
    expect(await authorizeReportDelivery(db, e, null)).toEqual({ ok: false, why: "no_authority" });
    expect(await authorizeReportDelivery(db, e, authOf(P.teacherA, false))).toEqual({ ok: false, why: "inactive" });
    expect(await authorizeReportDelivery(db, e, authOf(P.teacherB))).toEqual({ ok: false, why: "other_actor" });
    expect(await authorizeReportDelivery(db, { ...e, doc: { ...e.doc, title: "Changed" } }, authOf(P.teacherA))).toEqual({ ok: false, why: "tampered" });
    await db.execute(sql`delete from batch_teachers where batch_id = ${ID.M1}::uuid and teacher_id = ${ID.teacherA}::uuid`);
    try {
      expect(await authorizeReportDelivery(db, e, authOf(P.teacherA))).toEqual({ ok: false, why: "right_revoked" });
    } finally {
      await db.execute(sql`insert into batch_teachers (batch_id, teacher_id) values (${ID.M1}::uuid, ${ID.teacherA}::uuid) on conflict do nothing`);
    }
    await db.execute(sql`update branches set active = false where id = ${ID.b1}::uuid`);
    try {
      expect(await authorizeReportDelivery(db, e, authOf(P.teacherA))).toEqual({ ok: false, why: "right_revoked" });
    } finally {
      await db.execute(sql`update branches set active = true where id = ${ID.b1}::uuid`);
    }
    expect(await authorizeReportDelivery(db, e, authOf(P.teacherA))).toEqual({ ok: true });
    // an all-branches report is not deliverable once the actor lost all-branch scope; a fee report needs fees.view
    const all = reportEnvelope(ok(await collectionReport(env(P.owner), { month: "2026-12" })));
    expect(await authorizeReportDelivery(db, all, authOf(P.owner))).toEqual({ ok: true });
    expect(await authorizeReportDelivery(db, all, authOf({ ...P.owner, all: false, branchIds: [ID.b1] }))).toEqual({ ok: false, why: "right_revoked" });
    const asTeacher = { ...authOf(P.teacherA), actorId: ID.owner };
    expect(await authorizeReportDelivery(db, all, asTeacher)).toEqual({ ok: false, why: "permission" });
  });

  it("H5N-06: a 301-character or control-character batch name still produces a document the DocSpec limits accept (cells are clipped and cleaned)", async () => {
    await db.execute(sql`update batches set name = ${"B".repeat(290) + "\u0007\u0001" + "Z".repeat(30)} where id = ${ID.M1}::uuid`);
    try {
      const r = ok(await attendanceReport(env(P.admin1), { month: "2026-12" }));
      const spec = toDocSpec(r);
      expect(canonicalProblems(spec)).toEqual([]);
      const table = spec.blocks.find((b) => b.type === "table");
      const cell = table && table.type === "table" ? table.rows[0][0] : null;
      expect(typeof cell === "string" && cell.length <= 120 && !/[\u0000-\u001f]/.test(cell)).toBe(true);
    } finally {
      await db.execute(sql`update batches set name = 'Math 10' where id = ${ID.M1}::uuid`);
    }
    // the checker itself is not vacuous
    expect(canonicalProblems({ v: 1, title: "t", confidentiality: "c", blocks: [{ type: "table", columns: ["a"], rows: [["x".repeat(301)]] }] })).toEqual(["block 0 rows"]);
    expect(cellText("a\tb\u0000c")).toBe("a b c");
  });

  it("H5-08 / H5N-03 / H5N-04: the perf harness can only ever touch a loopback gc_h05_* database it created itself", async () => {
    // the URL is reduced to plain fields; anything the driver could use to redirect is refused
    expect(safeConnection("postgres://u:p@127.0.0.1:55445/gc_h05_perf")).toEqual({ host: "127.0.0.1", port: 55445, user: "u", password: "p", database: "gc_h05_perf" });
    for (const bad of ["postgres://u:p@127.0.0.1:55445/gc_h05_perf?host=db.example.com", "postgres://u:p@127.0.0.1:55445/gc_h05_perf?sslmode=require", "postgres://u:p@127.0.0.1:55445/gc_h05_perf#x", "postgres://u:p@127.0.0.1/gc_h05_perf", "postgres://u:p@db.example.com:5432/gc_h05_perf", "postgres://u:p@127.0.0.1:55445/postgres", "http://127.0.0.1:55445/gc_h05_perf"]) {
      expect(() => safeConnection(bad), bad).toThrow();
    }
    expect(() => assertOnlyDisposableDatabases(["postgres", "template0", "template1", "gc_h05_perf", "gc_h05_perf_ab12"])).not.toThrow();
    expect(() => assertOnlyDisposableDatabases(["postgres", "template0", "template1", "gc_h05_perf", "production_app"])).toThrow(/not a disposable cluster/);
    // a scratch database is dropped only when this instance's own CREATE succeeded
    const calls: string[] = [];
    const failing = new ScratchDb(async (q) => { calls.push(q); if (q.startsWith("create")) throw new Error('database already exists'); });
    await expect(failing.create()).rejects.toThrow(/already exists/);
    await failing.drop();
    expect(calls).toEqual([`create database ${failing.name}`]); // no drop was issued
    const calls2: string[] = [];
    const good = new ScratchDb(async (q) => { calls2.push(q); });
    await good.create();
    await good.drop();
    await good.drop();
    expect(calls2).toEqual([`create database ${good.name}`, `drop database ${good.name}`]); // exactly its own name, once, no force
    expect(good.name).toMatch(/^gc_h05_perf_[0-9a-f]{16}$/);
    expect(new ScratchDb(async () => {}).name).not.toBe(good.name);
  });
});

describe("Codex r18 gate fixes", () => {
  const authOf = (p: MetricEnv["principal"]) => ({ actorId: p.userId, role: p.role as never, active: p.active, branchIds: p.branchIds, all: p.all, loadedAt: FIXED_NOW.getTime() });

  it("H5-04 (fee inputs): a payment, refund or instalment stored under a DIFFERENT branch than its enrolment never changes that enrolment's balance (owner, all branches)", async () => {
    const before = ok(await feesOverdue(env(P.owner)));
    expect(before).toMatchObject({ overduePaise: 145900 });
    await db.insert(s.payments).values({ id: id(890), branchId: ID.b2, enrolmentId: ID.eS4, studentId: ID.S4, amountPaise: 40000, mode: "cash", receivedOn: "2026-12-10", receiptNo: 90 });
    await db.insert(s.feeInstalments).values({ id: id(891), enrolmentId: ID.eS2, branchId: ID.b2, seq: 3, dueOn: "2026-11-01", amountPaise: 10000 });
    try {
      expect(ok(await feesOverdue(env(P.owner)))).toEqual(before); // the foreign payment does not clear S4 (-40000), the foreign instalment does not add to S2 (+10000)
      expect(ok(await feesDue(env(P.owner)))).toMatchObject({ outstandingPaise: 175900 });
    } finally {
      await db.execute(sql`delete from payments where id = ${id(890)}::uuid`);
      await db.execute(sql`delete from fee_instalments where id = ${id(891)}::uuid`);
    }
  });

  it("H5-04 (refund-to-receipt): a refund whose linked receipt belongs to another enrolment is not counted in collections", async () => {
    // payment id(203) is S3's receipt; this refund claims enrolment S1 but points at it
    await db.insert(s.refunds).values({ id: id(892), branchId: ID.b1, paymentId: id(203), enrolmentId: ID.eS1, amountPaise: 500, mode: "cash", reason: "adjustment", refundedOn: "2026-12-08" });
    try {
      expect(ok(await collections(env(P.owner), { from: "2026-12-01", to: "2026-12-31" }))).toMatchObject({ refundedPaise: 1000, refundCount: 1 }); // not 1500 / 2
    } finally {
      await db.execute(sql`delete from refunds where id = ${id(892)}::uuid`);
    }
  });

  it("H5-04 (unmarked classes): an occurrence whose branch differs from its batch is excluded, and a sheet from another branch or batch does not count as 'marked'", async () => {
    await db.insert(s.timetableOccurrences).values([
      { id: id(893), batchId: ID.M1, branchId: ID.b2, date: "2026-12-18", startMin: 600, endMin: 660, subject: "Wrong branch" },
      { id: id(894), batchId: ID.M1, branchId: ID.b1, date: "2026-12-17", startMin: 600, endMin: 660, subject: "Real" },
    ]);
    await db.insert(s.attendanceSheets).values({ id: id(895), occurrenceId: id(894), branchId: ID.b2, batchId: ID.X1, sheetDate: "2026-12-17" }); // out-of-scope sheet
    try {
      const owner = Object.fromEntries((await needsAttention(env(P.owner))).lists.map((l) => [l.kind, l]));
      expect(owner.unmarked_attendance.items.map((i) => i.reason)).toEqual(["Math 10, Real on 2026-12-17: attendance not marked"]);
    } finally {
      await db.execute(sql`delete from attendance_sheets where id = ${id(895)}::uuid`);
      await db.execute(sql`delete from timetable_occurrences where id in (${id(893)}::uuid, ${id(894)}::uuid)`);
    }
  });

  it("H5N-12: an all-scope collections snapshot binds the branches that contributed, and stops being deliverable when one is deactivated", async () => {
    const e = reportEnvelope(ok(await collectionReport(env(P.owner), { month: "2026-12" })));
    expect(e.rights.requires).toEqual([`branch:${ID.b1}`]);
    expect(await authorizeReportDelivery(db, e, authOf(P.owner))).toEqual({ ok: true });
    await db.execute(sql`update branches set active = false where id = ${ID.b1}::uuid`);
    try {
      expect(await authorizeReportDelivery(db, e, authOf(P.owner))).toEqual({ ok: false, why: "right_revoked" });
    } finally {
      await db.execute(sql`update branches set active = true where id = ${ID.b1}::uuid`);
    }
    await db.execute(sql`update branches set deleted_at = now() where id = ${ID.b1}::uuid`);
    try {
      expect(await authorizeReportDelivery(db, e, authOf(P.owner))).toEqual({ ok: false, why: "right_revoked" });
    } finally {
      await db.execute(sql`update branches set deleted_at = null where id = ${ID.b1}::uuid`);
    }
    expect(await authorizeReportDelivery(db, e, authOf(P.owner))).toEqual({ ok: true });
  });

  it("H5N-13: an attendance snapshot stops being deliverable when a contributing batch is deactivated, even though the teacher assignment remains", async () => {
    const e = reportEnvelope(ok(await attendanceReport(env(P.teacherA), { month: "2026-12" })));
    expect(await authorizeReportDelivery(db, e, authOf(P.teacherA))).toEqual({ ok: true });
    await db.execute(sql`update batches set active = false where id = ${ID.M1}::uuid`);
    try {
      expect(await authorizeReportDelivery(db, e, authOf(P.teacherA))).toEqual({ ok: false, why: "right_revoked" });
      expect(await db.execute(sql`select 1 from batch_teachers where batch_id = ${ID.M1}::uuid and teacher_id = ${ID.teacherA}::uuid`)).toBeTruthy(); // assignment untouched
    } finally {
      await db.execute(sql`update batches set active = true where id = ${ID.M1}::uuid`);
    }
    expect(await authorizeReportDelivery(db, e, authOf(P.teacherA))).toEqual({ ok: true });
  });

  it("H5-05: the bound batches and branches come from the whole snapshot, not the 200 displayed rows (208 contributing batches, 200 shown)", async () => {
    await db.execute(sql`insert into batches (id, branch_id, programme_id, name, capacity) select ('00000000-0000-4000-8a00-' || lpad(g::text, 12, '0'))::uuid, ${ID.b1}::uuid, ${ID.prog}::uuid, 'Wide ' || lpad(g::text, 3, '0'), 10 from generate_series(1, 205) g`);
    await db.execute(sql`insert into students (id, branch_id, name, phone) values (${id(896)}::uuid, ${ID.b1}::uuid, 'Wide', '8000000896')`);
    await db.execute(sql`insert into enrolments (id, student_id, batch_id, branch_id, joined_on, total_fee_paise) select ('00000000-0000-4000-8a01-' || lpad(g::text, 12, '0'))::uuid, ${id(896)}::uuid, ('00000000-0000-4000-8a00-' || lpad(g::text, 12, '0'))::uuid, ${ID.b1}::uuid, '2026-10-01', 0 from generate_series(1, 205) g`);
    await db.execute(sql`insert into attendance_sheets (id, branch_id, batch_id, sheet_date) select ('00000000-0000-4000-8a02-' || lpad(g::text, 12, '0'))::uuid, ${ID.b1}::uuid, ('00000000-0000-4000-8a00-' || lpad(g::text, 12, '0'))::uuid, '2026-12-16' from generate_series(1, 205) g`);
    try {
      const r = ok(await attendanceReport(env(P.owner), { month: "2026-12" }));
      const e = reportEnvelope(r);
      expect(e.rights.batchIds).toHaveLength(208); // 205 new + M1 + P1 + X1 (the owner sees the other branch too)
      const table = e.doc.blocks.find((b) => b.type === "table");
      expect(table && table.type === "table" && table.rows.length).toBe(200); // only 200 rows are displayed
      expect(e.rights.requires.filter((x) => x.startsWith("batch:"))).toHaveLength(208);
      expect(e.rights.contributingBranchIds).toEqual([ID.b1, ID.b2].sort());
    } finally {
      await db.execute(sql`delete from attendance_sheets where id::text like '00000000-0000-4000-8a02-%'`);
      await db.execute(sql`delete from enrolments where id::text like '00000000-0000-4000-8a01-%'`);
      await db.execute(sql`delete from students where id = ${id(896)}::uuid`);
      await db.execute(sql`delete from batches where id::text like '00000000-0000-4000-8a00-%'`);
    }
  }, 120_000);

  it("H5-08 / H5N-03: a server whose database names match but which carries no provisioning marker is rejected before any DDL", () => {
    const url = "postgres://u:p@127.0.0.1:55445/gc_h05_perf";
    expect(() => safeConnection(url)).not.toThrow(); // the name check alone passes ...
    expect(() => assertDisposableProof("a-provisioned-token-1234", undefined)).toThrow(/no h05_disposable_marker/); // ... but no marker: refused
    expect(() => assertDisposableProof(undefined, "a-provisioned-token-1234")).toThrow(/H05_PG_PROOF/);
    expect(() => assertDisposableProof("short", "short")).toThrow(/16 characters/);
    expect(() => assertDisposableProof("a-provisioned-token-1234", "another-token-123456")).toThrow(/does not match/);
    expect(() => assertDisposableProof("a-provisioned-token-1234", "a-provisioned-token-1234")).not.toThrow();
  });
});
