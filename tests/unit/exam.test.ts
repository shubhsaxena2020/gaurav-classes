import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { count, countDistinct, eq, max, sum } from "drizzle-orm";
import { createTestDb, schema as s, type DB } from "@/db";
import { seedExam } from "@/db/seed-exam";
import { bank } from "@/db/exam-questions";
import { owner, paperId, studentId } from "@/db/exam-config";
import { makeScope } from "@/server/scope";
import { studentStatement } from "@/server/ledger";
import { reconcileSummaries } from "@/server/summaries";
import { grade } from "@/server/tests-core";
import { validateQuestion } from "@/server/tests";
import { receiptLabel } from "@/lib/money";
import { pilotEnabled, pilotLogin, pilotOwner, pilotStep } from "@/server/demo-pilot";
import { runDemoStep, signInDemo } from "@/app/demo/actions";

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

  it("reconciles collections, refunds, receipts, student instalments and scores", async () => {
    const check = await reconcileSummaries(db);
    expect(check.ok).toBe(true);
    expect(check.collections.refundedPaise.source).toBeGreaterThan(0);
    expect(check.tests.attempts.source).toBeGreaterThan(200);
    const [counter] = await db.select().from(s.branchCounters);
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

  it("restricts the pilot to fixed demo logins, the exact owner and a limited number of calls", async () => {
    vi.stubEnv("DEMO_PILOT", "1");
    const admin = await pilotLogin(db, "branch_admin", "desk");
    await expect(pilotStep(db, admin, 0, "rejected", "local")).rejects.toThrow();
    const user = await pilotLogin(db, "super_admin", "owner");
    expect(pilotOwner({ ...user, id: admin.id })).toBe(false);
    expect(pilotOwner({ ...user, email: null })).toBe(false);
    for (let i = 0; i < 20; i++) await expect(pilotLogin(db, "arbitrary", "limited")).rejects.toThrow(/permission/);
    await expect(pilotLogin(db, "super_admin", "limited")).rejects.toThrow(/Too many/);
    const before = await reconcileSummaries(db);
    const run = crypto.randomUUID();
    for (const step of [0, 0, 1, 2, 3]) await pilotStep(db, user, step, run, "local");
    const after = await reconcileSummaries(db);
    expect(after.ok).toBe(true);
    expect(after.collections.receipts.source).toBe(before.collections.receipts.source + 1);
    expect(after.tests.attempts.source).toBe(before.tests.attempts.source + 1);
    expect(await db.$count(s.registrationRequests)).toBe(7);
  });
});
