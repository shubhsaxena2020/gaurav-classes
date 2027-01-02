import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { count, countDistinct, eq, max, sum } from "drizzle-orm";
import { createTestDb, schema as s, type DB } from "@/db";
import { seedExam } from "@/db/seed-exam";
import { preparedStore } from "@/db/exam-transfer";
import { bank } from "@/db/exam-questions";
import { branchId, examId, owner, paperId, studentId } from "@/db/exam-config";
import { sampleTimes } from "@/db/exam-live";
import { liveFeed } from "@/server/live-events";
import { inLiveWindow } from "@/lib/dashboard-math";
import { getCashDay } from "@/server/fees";
import { makeScope } from "@/server/scope";
import { studentStatement } from "@/server/ledger";
import { reconcileSummaries } from "@/server/summaries";
import { grade } from "@/server/tests-core";
import { validateQuestion } from "@/server/tests";
import { studentContext } from "@/server/access";
import { practiceHistory } from "@/server/practice";
import { receiptLabel, todayIST } from "@/lib/money";
import { pilotEnabled, pilotLogin, pilotOwner, pilotStep } from "@/server/demo-pilot";
import { runDemoStep, signInDemo } from "@/app/demo/actions";
import { DEMO_PASSWORD, demoCookieOptions, hasPilotAccess, unlockPilot } from "@/server/demo-access";
import { attemptLogin } from "@/server/auth-core";

describe("exam centre", () => {
  let db: DB;
  afterEach(() => vi.unstubAllEnvs());
  beforeAll(async () => {
    db = await createTestDb(false);
    await seedExam(db);
  });

  it("has a full term and refuses to append to an occupied database", async () => {
    await expect(seedExam(db)).rejects.toThrow("already has users");
    expect(await db.$count(s.branches)).toBe(1);
    expect(await db.$count(s.programmes)).toBe(8);
    expect(await db.$count(s.batches)).toBe(10);
    expect(await db.$count(s.students)).toBe(180);
    const events = await liveFeed(db, makeScope({ ...owner, branchIds: [] }));
    expect(new Set(events.map(e => Math.floor(+e.createdAt / 60000))).size).toBeGreaterThan(6);
    expect(events.some(e => e.kind === "class_started")).toBe(true);
    expect(await db.$count(s.parentLinks)).toBe(60);
    expect(await db.$count(s.users, eq(s.users.role, "teacher"))).toBe(4);
    expect(await db.$count(s.tests)).toBe(30);
    const practice = await db.select().from(s.attempts).where(eq(s.attempts.testId, paperId(0, 2)));
    expect(practice.length).toBeGreaterThan(0);
    expect(practice.some(a => a.studentId === studentId(0))).toBe(false);
    expect(practice.every(a => a.submittedAt && a.submittedAt < new Date())).toBe(true);
    expect(await db.$count(s.registrationRequests)).toBeGreaterThan(0);
    const [days] = await db.select({ n: countDistinct(s.attendanceSheets.sheetDate), slots: sum(s.attendanceSheets.rosterSize) }).from(s.attendanceSheets);
    expect(days.n).toBeGreaterThanOrEqual(90);
    const [monthly] = await db.select({ slots: sum(s.attendanceMonthly.classes) }).from(s.attendanceMonthly);
    expect(monthly.slots).toBe(days.slots);
  });

  it("shows comparable practice, official pace and pending mistakes for the sample learner", async () => {
    const learner = (await studentContext(db, examId(21)))!;
    const { history, schedule, averages } = await practiceHistory(db, learner, paperId(0, 0));
    expect(history).toHaveLength(2);
    expect(history[1]).toMatchObject({ correct: 3, skipped: 1, seconds: 65 });
    expect(schedule.once).toBe(2);
    expect(schedule.due.sort()).toEqual(history[1].questions.slice(1).map(q => q.id).sort());
    const official = await db.select().from(s.attempts).where(eq(s.attempts.testId, paperId(0, 0)));
    for (const q of history[0].questions) {
      expect(averages[q.id]).toBe(Math.round(official.reduce((n, a) => n + a.elapsedMs[q.id], 0) / official.length));
    }
  });

  it("transfers the generated store into an empty pitch database without losing ledger rows", async () => {
    const target = await createTestDb(false);
    await seedExam(target, await preparedStore(db));
    for (const table of [s.storeProducts, s.storeOrders, s.storeBills, s.storeEntries, s.branchCounters]) {
      const rows = await db.select().from(table);
      expect(await target.select().from(table)).toEqual(expect.arrayContaining(rows));
      expect(await target.$count(table)).toBe(rows.length);
    }
    expect(await target.$count(s.liveEvents, eq(s.liveEvents.kind, "order_placed"))).toBe(40);
    expect(await target.$count(s.auditLog, eq(s.auditLog.entity, "order"))).toBe(await db.$count(s.auditLog, eq(s.auditLog.entity, "order")));
  }, 60000);

  it("reconciles collections, refunds, receipts, student instalments and scores", async () => {
    const check = await reconcileSummaries(db);
    expect(check.ok).toBe(true);
    expect(check.collections.refundedPaise.source).toBeGreaterThan(0);
    expect(check.tests.attempts.source).toBeGreaterThan(200);
    const [counter] = await db.select().from(s.branchCounters).where(eq(s.branchCounters.kind, "receipt"));
    const [numbers] = await db.select({ n: count(), last: max(s.payments.receiptNo) }).from(s.payments);
    expect(numbers).toEqual({ n: counter.value, last: counter.value });
    for (const p of await db.select().from(s.payments)) expect(p.issuedLabel).toBe(receiptLabel("GC", p.receiptNo));
    const scope = makeScope({ ...owner, branchIds: [] });
    for (const i of [0, 1, 4, 7, 42]) {
      const statement = (await studentStatement(db, scope, studentId(i)))!;
      const { chargedPaise, paidPaise, refundedPaise, balancePaise } = statement.totals;
      expect(chargedPaise - paidPaise + refundedPaise).toBe(balancePaise);
      expect(statement.schedule[0].instalments.reduce((sum, p) => sum + p.amountPaise - p.paidPaise, 0)).toBe(balancePaise);
    }
  });

  it("checks every answer by value, including each stored paper copy", async () => {
    const keys = ["No change", "336", "7.2", "54", "43", "8 km east", "DCPM", "28th", "has", "Brief", "in", "Accommodation", "Ganga", "Ampere", "1942", "Part III"];
    expect(bank).toHaveLength(keys.length);
    const expected = new Map(bank.map((q, i) => [q.body, keys[i]]));
    expect(await db.$count(s.questions)).toBe(keys.length);
    for (const q of [...await db.select().from(s.questions), ...await db.select().from(s.testQuestions)]) {
      const options = q.options as string[];
      validateQuestion({ ...q, options, answer: q.answer as { options: number[] } });
      expect(options.filter((_, i) => grade(q.type, q.answer, { options: [i] }) === "correct")).toEqual([expected.get(q.body)]);
    }
  });

  it.each([undefined, "", "0", "true"])("disables both pilot actions when the flag is %s", async flag => {
    vi.stubEnv("DEMO_PILOT", flag);
    expect(pilotEnabled()).toBe(false);
    const user = { ...owner, branchIds: [], sessionVersion: 1 };
    expect(pilotOwner(user)).toBe(false);
    await expect(pilotLogin(db, "super_admin", "local")).rejects.toThrow();
    await expect(pilotStep(db, user, 0, "disabled", "local")).rejects.toThrow();
    expect((await signInDemo({}, new FormData())).error).toMatch(/permission/);
    expect((await runDemoStep(0, crypto.randomUUID())).error).toMatch(/permission/);
  });

  it("requires a configured code and a signed, unexpired cookie in pilot mode only", async () => {
    const login = { identifier: owner.phone, password: DEMO_PASSWORD };
    vi.stubEnv("DEMO_PILOT", undefined);
    expect((await attemptLogin(db, login)).ok).toBe(true);
    vi.stubEnv("DEMO_PILOT", "1");
    vi.stubEnv("DEMO_CODE", undefined);
    expect(pilotEnabled()).toBe(false);
    await expect(unlockPilot(db, "local", "")).rejects.toThrow();
    expect((await attemptLogin(db, login)).ok).toBe(false);
    const code = crypto.randomUUID();
    vi.stubEnv("DEMO_CODE", code);
    const token = await unlockPilot(db, "local", code);
    expect(demoCookieOptions).toMatchObject({ maxAge: 604800, httpOnly: true, sameSite: "lax" });
    expect((await attemptLogin(db, login, token)).ok).toBe(true);
    for (const bad of [undefined, token + "x"]) {
      expect((await attemptLogin(db, login, bad)).ok).toBe(false);
      await expect(pilotLogin(db, owner.role, "local", bad)).rejects.toThrow();
      await expect(pilotStep(db, { ...owner, branchIds: [], sessionVersion: 1 }, 0, "run", "local", bad)).rejects.toThrow();
    }
    vi.useFakeTimers();
    try {
      vi.advanceTimersByTime(604800000);
      expect(await hasPilotAccess(token)).toBe(false);
    } finally { vi.useRealTimers(); }
    vi.stubEnv("DEMO_CODE", crypto.randomUUID());
    expect(await hasPilotAccess(token)).toBe(false);
  });

  it("reserves five attempts per address in the database and reopens after ten minutes", async () => {
    vi.stubEnv("DEMO_PILOT", "1");
    const code = crypto.randomUUID();
    vi.stubEnv("DEMO_CODE", code);
    for (let i = 0; i < 9; i++) await unlockPilot(db, "a", code); // a room full of people on one connection
    for (let i = 0; i < 5; i++) await expect(unlockPilot(db, "a", "x")).rejects.toThrow(/Incorrect/);
    await expect(unlockPilot(db, "a", code)).rejects.toThrow(/Too many/);
    expect(await hasPilotAccess(await unlockPilot(db, "b", code))).toBe(true);
    await db.update(s.authThrottle).set({ windowStart: new Date(Date.now() - 601000) }).where(eq(s.authThrottle.key, "pilot:a"));
    expect(await hasPilotAccess(await unlockPilot(db, "a", code))).toBe(true);
  });

  it("restricts the pilot to fixed demo logins, the exact owner and a limited number of calls", async () => {
    vi.stubEnv("DEMO_PILOT", "1");
    const code = crypto.randomUUID();
    vi.stubEnv("DEMO_CODE", code);
    const token = await unlockPilot(db, "desk", code);
    const admin = await pilotLogin(db, "branch_admin", "desk", token);
    await expect(pilotStep(db, admin, 0, "rejected", "local", token)).rejects.toThrow();
    const user = await pilotLogin(db, "super_admin", "owner", token);
    expect(pilotOwner({ ...user, id: admin.id })).toBe(false);
    expect(pilotOwner({ ...user, email: null })).toBe(false);
    for (let i = 0; i < 20; i++) await expect(pilotLogin(db, "arbitrary", "limited", token)).rejects.toThrow(/permission/);
    await expect(pilotLogin(db, "super_admin", "limited", token)).rejects.toThrow(/Too many/);
    const run = crypto.randomUUID();
    await expect(pilotStep(db, user, -1, run, "local")).rejects.toThrow();
    await expect(pilotStep(db, admin, -1, run, "local", token)).rejects.toThrow();
    await db.update(s.liveClasses).set({ endedAt: new Date() }).where(eq(s.liveClasses.id, examId(9000)));
    // The refresh may add instalments that came due since the sample was loaded, so the count starts after it.
    await pilotStep(db, user, -1, run, "local", token);
    const before = await reconcileSummaries(db);
    for (const step of [0, 0, 1, 2, 3, 4, 5]) await pilotStep(db, user, step, run, "local", token);
    const [room] = await db.select().from(s.liveClasses).where(eq(s.liveClasses.id, examId(9000)));
    expect(room.endedAt).toBeNull();
    expect(await db.$count(s.liveEvents, eq(s.liveEvents.kind, "class_started"))).toBe(4);
    const [order] = await db.select().from(s.storeOrders).where(eq(s.storeOrders.token, run));
    expect(order.status).toBe("Paid");
    expect(await db.$count(s.storeBills, eq(s.storeBills.orderId, order.id))).toBe(1);
    const after = await reconcileSummaries(db);
    expect(after.ok).toBe(true);
    expect(after.collections.receipts.source).toBe(before.collections.receipts.source + 1);
    expect(after.tests.attempts.source).toBe(before.tests.attempts.source + 1);
    expect(await db.$count(s.registrationRequests)).toBe(7);
  });

  it("offers a timetable room from thirty minutes before class until its end", () => {
    const slot = { startMin: 390, endMin: 480 };
    expect([359, 360, 479, 480].map(m => inLiveWindow(slot, m))).toEqual([false, true, true, false]);
  });

  it("keeps yesterday evening, a running room and the coming morning visible at 00:30 IST", () => {
    const now = new Date("2026-12-28T00:30:00+05:30");
    const [live, first, second, past] = sampleTimes(now);
    expect(todayIST(past)).toBe("2026-12-27");
    expect(+live).toBeLessThan(+now);
    expect(+first - +now).toBe(360 * 60000);
    expect(todayIST(second)).toBe(todayIST(now));
  });

  it("reconciles stock, orders, GST-free bills, cash and live events", async () => {
    const orders = await db.select().from(s.storeOrders);
    const bills = await db.select().from(s.storeBills);
    expect(new Set(orders.map(o => o.status)).size).toBe(5);
    expect(orders.length).toBeGreaterThanOrEqual(40);
    expect(new Set(bills.map(b => b.mode)).size).toBeGreaterThanOrEqual(3);
    expect(bills.some(b => b.paid < b.total)).toBe(true);
    expect(bills.every(b => !b.gstin && b.lines.every(l => !l.rate))).toBe(true);
    const entries = await db.select().from(s.storeEntries);
    for (const bill of bills) expect(entries.filter(e => e.billId === bill.id).reduce((n, e) => n + e.amount, 0)).toBe(bill.paid);
    const [p] = await db.select().from(s.storeProducts).where(eq(s.storeProducts.id, examId(8000)));
    const sales = [...orders.filter(o => o.status !== "Cancelled"), ...bills.filter(b => !b.orderId)];
    expect(p.stock).toBe(32 - sales.flatMap(o => o.lines).filter(l => l.productId === p.id).length);
    const day = todayIST();
    const cash = await getCashDay(db, makeScope({ ...owner, branchIds: [] }), branchId, day);
    const fees = await db.select().from(s.payments).where(eq(s.payments.receivedOn, day));
    expect(cash.expectedCashPaise).toBe(fees.filter(p => p.mode === "cash").reduce((n,p) => n + p.amountPaise, 0)
      + entries.filter(e => e.mode === "cash" && e.day === day).reduce((n,e) => n + e.amount, 0));
    expect(await db.$count(s.liveEvents, eq(s.liveEvents.kind, "order_placed"))).toBe(orders.length);
    expect(await db.$count(s.liveEvents, eq(s.liveEvents.kind, "bill_paid"))).toBe(bills.filter(b => b.paid === b.total).length);
    expect(await db.$count(s.refunds)).toBe(1);
  });
});
