import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { absenceStreaks, attendanceRate, batchFill, collections, feesDue, feesOverdue, lowScores, testScoreTrend } from "@/server/harness/analysis/metrics";
import { logFeeReminder, needsAttention } from "@/server/harness/analysis/exceptions";
import { attendanceReport, collectionReport } from "@/server/harness/analysis/reports";
import { monthWindow, type MetricEnv } from "@/server/harness/analysis/types";
import metricFeesTool from "@/server/harness/tools/metric-fees.tool";
import metricClassTool from "@/server/harness/tools/metric-class.tool";
import metricAttentionTool from "@/server/harness/tools/metric-attention.tool";
import { metricReportAttendanceTool, metricReportCollectionTool } from "@/server/harness/tools/metric-report.tool";
import { offerBlock, validateTool, ToolRegistry } from "@/server/harness/core/registry";
import { fakeCtx } from "@/server/harness/test-kit";
import { FIXED_NOW } from "@/server/harness/test-kit";
import { ID, TODAY, applyH05Migration, id, seedFixture } from "./h05-fixture";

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
  it("December 2026: 5000 upi (12-05) + 7000 cash (12-12) + 1500 cash on the last day (12-31) received, 1000 cash refunded 12-06", async () => {
    const r = await collections(env(P.admin1), { from: "2026-12-01", to: "2026-12-31" });
    expect(ok(r)).toEqual({
      receivedPaise: 13500, refundedPaise: 1000, netPaise: 12500, paymentCount: 3, refundCount: 1,
      byMode: [{ mode: "cash", netPaise: 7500 }, { mode: "upi", netPaise: 5000 }],
      byDay: [
        { day: "2026-12-05", receivedPaise: 5000, refundedPaise: 0, netPaise: 5000 },
        { day: "2026-12-06", receivedPaise: 0, refundedPaise: 1000, netPaise: -1000 },
        { day: "2026-12-12", receivedPaise: 7000, refundedPaise: 0, netPaise: 7000 },
        { day: "2026-12-31", receivedPaise: 1500, refundedPaise: 0, netPaise: 1500 },
      ],
    });
    expect(r.ok && r.provenance.window).toEqual({ from: "2026-12-01", to: "2026-12-31", tz: "Asia/Kolkata" });
    expect(r.ok && r.provenance.sources).toEqual([
      { table: "payments", rows: 3, ids: [id(202), id(204), id(206)], truncated: false },
      { table: "refunds", rows: 1, ids: [id(300)], truncated: false },
    ]);
  });
  it("November: the 11-30 payment (2500) belongs to November, not December; money from the inactive payer still counts", async () => {
    const r = ok(await collections(env(P.admin1), { from: "2026-11-01", to: "2026-11-30" }));
    expect(r).toMatchObject({ receivedPaise: 12500, refundedPaise: 0, netPaise: 12500, paymentCount: 2 });
  });
  it("a one-day window on the month end", async () => {
    expect(ok(await collections(env(P.admin1), { from: "2026-12-31", to: "2026-12-31" }))).toMatchObject({ receivedPaise: 1500, paymentCount: 1 });
    expect(ok(await collections(env(P.admin1), { from: "2026-12-30", to: "2026-12-30" }))).toMatchObject({ receivedPaise: 0, paymentCount: 0 });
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
      classes: 20, absent: 7, late: 1, leave: 1, medical: 0, ratePercent: 65, students: 4,
      perBatch: [{ batchId: ID.M1, batchName: "Math 10", classes: 17, absent: 5, ratePercent: 70.6 }, { batchId: ID.P1, batchName: "Physics 10", classes: 3, absent: 2, ratePercent: 33.3 }],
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
    for (const l of r.lists) expect(l.provenance.asOf).toBe(TODAY);
  });
  it("a payment after the reminder removes the student from unpaid-after-reminder but not from overdue", async () => {
    await db.insert(s.payments).values({ id: id(207), branchId: ID.b1, enrolmentId: ID.eS4, studentId: ID.S4, amountPaise: 100, mode: "cash", receivedOn: "2026-12-11", receiptNo: 7 });
    const by = Object.fromEntries((await needsAttention(env(P.admin1))).lists.map((l) => [l.kind, l]));
    expect(by.unpaid_after_reminder.total).toBe(0);
    expect(by.overdue_fees.items[0]).toMatchObject({ studentName: "Dev", amountPaise: 39900 });
    await db.execute(sql`delete from payments where id = ${id(207)}::uuid`);
  });
  it("logFeeReminder is scoped: a branch admin cannot log one for another branch, a teacher cannot log at all", async () => {
    expect(await logFeeReminder(env(P.admin1), { enrolmentId: ID.eS7 })).toMatchObject({ ok: false });
    expect(await logFeeReminder(env(P.teacherA), { enrolmentId: ID.eS1 })).toMatchObject({ ok: false });
    expect(await logFeeReminder(env(P.owner), { enrolmentId: ID.eS7, sentOn: "2026-12-01" })).toEqual({ ok: true });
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
    expect(a.denied).toEqual(["overdue_fees", "unpaid_after_reminder"]);
    expect(a.lists.map((l) => l.kind)).toEqual(["absent_streak", "low_scores"]);
    expect(JSON.stringify(a.lists)).not.toMatch(/amountPaise|overdue|Rs /i);
    expect(a.lists[0].items.map((i) => i.studentName)).toEqual(["Asha"]);
    const c = await needsAttention(env(P.teacherC));
    expect(c.lists.map((l) => l.total)).toEqual([0, 0]);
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
    expect(r.blocks[1]).toEqual({ type: "paragraph", text: "Received Rs 135.00, refunded Rs 10.00, net Rs 125.00 from 3 payments and 1 refunds." });
    const days = r.blocks.find((b) => b.type === "table" && b.columns[0] === "Date");
    expect(days && days.type === "table" && days.rows).toEqual([["2026-12-05", "50.00", "0.00", "50.00"], ["2026-12-06", "0.00", "10.00", "-10.00"], ["2026-12-12", "70.00", "0.00", "70.00"], ["2026-12-31", "15.00", "0.00", "15.00"]]);
    expect(r.provenance.metric).toBe("collections");
    expect(JSON.stringify(r)).toContain("Window: 2026-12-01 to 2026-12-31");
  });
  it("attendance report: admin sees both batches, a teacher only hers", async () => {
    const t = (r: Awaited<ReturnType<typeof attendanceReport>>) => { const d = ok(r); const tb = d.blocks.find((b) => b.type === "table"); return tb && tb.type === "table" ? tb.rows : []; };
    expect(t(await attendanceReport(env(P.admin1), { month: "2026-12" }))).toEqual([["Math 10", "17", "5", "70.6%"], ["Physics 10", "3", "2", "33.3%"]]);
    expect(t(await attendanceReport(env(P.teacherA), { month: "2026-12" }))).toEqual([["Math 10", "17", "5", "70.6%"]]);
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
    expect(n.lists.map((l) => l.total)).toEqual([0, 0, 0, 0]);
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

describe("harness tools", () => {
  const ctxFor = (p: MetricEnv["principal"]) => fakeCtx({ db, authority: { actorId: p.userId, role: p.role as never, active: p.active, branchIds: p.branchIds, all: p.all, loadedAt: FIXED_NOW.getTime() } });
  const all = [metricFeesTool, metricClassTool, metricAttentionTool, metricReportAttendanceTool, metricReportCollectionTool];
  it("every tool passes the registry validation (output lint, no D3, known permission)", () => {
    for (const t of all) expect(validateTool(t as never), t.name).toEqual([]);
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
  it("execute time: even if a teacher's call reaches a fee tool it is denied, and an inactive admin is denied", async () => {
    expect(await metricFeesTool.run(ctxFor(P.teacherA), { metric: "fees_due" })).toMatchObject({ ok: false, code: "denied" });
    expect(await metricReportCollectionTool.run(ctxFor(P.teacherA), { month: "2026-12" })).toMatchObject({ ok: false, code: "denied" });
    expect(await metricFeesTool.run(ctxFor({ ...P.admin1, active: false }), { metric: "fees_due" })).toMatchObject({ ok: false, code: "denied" });
  });
  it("metric_fees: exact numbers, validated output, lineage, and no row identifiers in provenance", async () => {
    const out = (await metricFeesTool.run(ctxFor(P.admin1), { metric: "fees_overdue" })) as never;
    metricFeesTool.output.parse(out);
    expect(out).toMatchObject({ ok: true, value: { overduePaise: 46000 }, provenance: { metric: "fees_overdue", sources: [{ table: "enrolments", rows: 2, ids: [] }] }, lineage: { label: "trusted", data: "D2" } });
    const col = (await metricFeesTool.run(ctxFor(P.admin1), { metric: "collections", from: "2026-12-01", to: "2026-12-31" })) as never;
    metricFeesTool.output.parse(col);
    expect(col).toMatchObject({ value: { netPaise: 12500 }, provenance: { window: { from: "2026-12-01", to: "2026-12-31" } } });
  });
  it("metric_class: teacher gets own batch only, other batch denied; student rows are aliases, never names or ids", async () => {
    const own = (await metricClassTool.run(ctxFor(P.teacherA), { metric: "attendance_rate", from: "2026-12-01", to: "2026-12-31" })) as never;
    metricClassTool.output.parse(own);
    expect(own).toMatchObject({ ok: true, value: { classes: 17 } });
    expect(await metricClassTool.run(ctxFor(P.teacherA), { metric: "attendance_rate", from: "2026-12-01", to: "2026-12-31", batchId: ID.P1 })).toMatchObject({ ok: false, code: "denied" });
    const streaks = (await metricClassTool.run(ctxFor(P.admin1), { metric: "absence_streaks", minDays: 1 })) as never;
    metricClassTool.output.parse(streaks);
    const j = JSON.stringify(streaks);
    expect(j).not.toMatch(new RegExp(`Asha|Dev|Chitra|studentName|${[ID.S1, ID.S2, ID.S3, ID.S4, ID.eS1, ID.eS4].join("|")}`));
    expect(j).toMatch(/stu_[0-9a-f]{10}/);
  });
  it("metric_needs_attention and the attendance report tool", async () => {
    const na = (await metricAttentionTool.run(ctxFor(P.admin1), {})) as never;
    metricAttentionTool.output.parse(na);
    expect(JSON.stringify(na)).not.toMatch(new RegExp(`Asha|Dev|Bilal|${[ID.S1, ID.S2, ID.S4, ID.eS1, ID.eS4].join("|")}`));
    const t = (await metricAttentionTool.run(ctxFor(P.teacherA), {})) as never;
    expect(t).toMatchObject({ denied: ["overdue_fees", "unpaid_after_reminder"] });
    expect(JSON.stringify(t)).not.toMatch(/amountPaise/);
    const rep = (await metricReportAttendanceTool.run(ctxFor(P.admin1), { month: "2026-12" })) as never;
    metricReportAttendanceTool.output.parse(rep);
    expect(rep).toMatchObject({ ok: true });
  });
});
