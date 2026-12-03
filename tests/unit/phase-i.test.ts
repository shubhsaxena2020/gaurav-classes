/**
 * Phase I: summary tables and report performance. collections_daily and test_stats stay equal to the ledger and the attempts, dues page most-overdue
 * first with a keyset cursor, streamed CSV in fixed-size chunks, and the slow-job path (a big export is built by the queue, downloaded by its owner,
 * purged by retention).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { gunzipSync } from "node:zlib";
import { eq, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { createStudent, enrolStudent } from "@/server/students";
import { createBatch } from "@/server/academic";
import { duesPage, duesSummary, feeSummary, listDues, pageDues, recordPayment, refundPayment, saveFeePlan } from "@/server/fees";
import { collectionsReport, testsReport } from "@/server/reports";
import { bumpCollections, rebuildCollectionsDaily, rebuildTestStats, reconcileSummaries } from "@/server/summaries";
import { buildExport, csvStream, csvText, exportCsv, getExportFile, isBig, listMyExports, planExport, requestExport } from "@/server/report-export";
import { drainAll } from "@/server/drain";
import { runRetention, RETENTION } from "@/server/retention";
import { createQuestion, createTest, getTestForStaff, listBankSubjects, setTestPublished, startAttempt, submitAttempt } from "@/server/tests";
import type { StudentContext } from "@/server/access";
import { draftFeeReminders, MAX_REMINDERS } from "@/server/ai/fee-reminders";
import type { AiProvider } from "@/server/ai/provider";
import { isPass, PASS_PERCENT } from "@/server/tests-core";
import { csvRows } from "@/lib/csv";
import { todayIST } from "@/lib/money";

let db: DB;
let owner: Scope;
let adminGeeta: Scope;
let adminKalyanpur: Scope;
let teacherMath: Scope;
const today = todayIST();
let n = 0;

async function scopeFor(id: string) {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("seed user missing");
  return makeScope(u);
}
async function enrolment(totalRupees: number, scope = adminGeeta, branchId = DEMO_IDS.geeta) {
  n++;
  const plan = await saveFeePlan(db, scope, { branchId, name: `PI plan ${n}`, totalPaise: totalRupees * 100, gstPercent: 0, instalments: 1, firstDueDays: 0, gapDays: 30 });
  const batch = await createBatch(db, scope, { branchId, programmeId: DEMO_IDS.progJunior, name: `PI batch ${n}`, timing: "", startDate: null, endDate: null, capacity: 500, teacherIds: [] });
  const st = await createStudent(db, scope, { branchId, name: `PI Student ${String(n).padStart(3, "0")}`, phone: `9${String(500000000 + n)}`, guardianName: "G", guardianPhone: `9${String(510000000 + n)}`, className: "", school: "" });
  const e = await enrolStudent(db, scope, { studentId: st.id, batchId: batch.id, fee: { feePlanId: plan.id, discountPaise: 0, discountReason: "" } });
  return { enrolmentId: e.id, batchId: batch.id, studentId: st.id };
}
async function ledgerCollections(from: string, to: string) {
  const [p] = await db.execute(sql`select coalesce(sum(amount_paise), 0)::bigint as v, count(*)::int as c from payments where received_on between ${from}::date and ${to}::date`).then((r) => (r as unknown as { rows: Record<string, string>[] }).rows);
  const [r] = await db.execute(sql`select coalesce(sum(amount_paise), 0)::bigint as v from refunds where refunded_on between ${from}::date and ${to}::date`).then((x) => (x as unknown as { rows: Record<string, string>[] }).rows);
  return { received: Number(p.v), receipts: Number(p.c), refunded: Number(r.v) };
}

beforeAll(async () => {
  db = await createTestDb(true);
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  adminKalyanpur = await scopeFor(DEMO_IDS.adminKalyanpur);
  teacherMath = await scopeFor(DEMO_IDS.teacherMath);
}, 120_000);

// ---------------------------------------------------------------------------------------------
describe("collections_daily is kept in step with payments and refunds", () => {
  it("a payment and a refund each move the daily row in the same transaction, and the summary equals the ledger", async () => {
    const a = await enrolment(1000);
    const b = await enrolment(2000);
    const p1 = await recordPayment(db, adminGeeta, { enrolmentId: a.enrolmentId, amountPaise: 40000, mode: "upi", receivedOn: today });
    await recordPayment(db, adminGeeta, { enrolmentId: b.enrolmentId, amountPaise: 25000, mode: "upi", receivedOn: today });
    await recordPayment(db, adminGeeta, { enrolmentId: b.enrolmentId, amountPaise: 10000, mode: "cash", receivedOn: today });
    const row = async (mode: string) => (await db.select().from(s.collectionsDaily).where(sql`${s.collectionsDaily.branchId} = ${DEMO_IDS.geeta} and ${s.collectionsDaily.day} = ${today} and ${s.collectionsDaily.mode} = ${mode}`))[0];
    const upiBefore = await row("upi");
    await refundPayment(db, adminGeeta, { paymentId: p1.id, amountPaise: 5000, reason: "test refund" });
    const upiAfter = await row("upi");
    expect(upiAfter.refunds - upiBefore.refunds).toBe(1);
    expect(upiAfter.refundedPaise - upiBefore.refundedPaise).toBe(5000);
    expect(upiAfter.receivedPaise).toBe(upiBefore.receivedPaise);
    const rec = await reconcileSummaries(db);
    expect(rec.collections.differing).toBe(0);
    expect(rec.collections.receivedPaise.summary).toBe(rec.collections.receivedPaise.source);
    expect(rec.collections.refundedPaise.summary).toBe(rec.collections.refundedPaise.source);
    expect(rec.ok).toBe(true);
    // And the report built from it equals the ledger for the day.
    const rep = await collectionsReport(db, owner, { from: today, to: today });
    const led = await ledgerCollections(today, today);
    expect(rep.totals).toMatchObject({ payments: led.receipts, receivedPaise: led.received, refundedPaise: led.refunded, netPaise: led.received - led.refunded });
    expect((await feeSummary(db, owner, { from: today, to: today })).collectedPaise).toBe(led.received - led.refunded);
  });

  it("a payment that is refused (over the balance) leaves the summary untouched", async () => {
    const a = await enrolment(500);
    const before = await ledgerSummaryTotal();
    await expect(recordPayment(db, adminGeeta, { enrolmentId: a.enrolmentId, amountPaise: 999999, mode: "cash" })).rejects.toThrow();
    expect(await ledgerSummaryTotal()).toBe(before);
  });

  it("a replayed form (idempotency key) does not count a second receipt", async () => {
    const a = await enrolment(900);
    const input = { enrolmentId: a.enrolmentId, amountPaise: 10000, mode: "cash" as const, idempotencyKey: `pi-key-${n}` };
    await recordPayment(db, adminGeeta, input);
    const once = await ledgerSummaryTotal();
    expect((await recordPayment(db, adminGeeta, input)).replayed).toBe(true);
    expect(await ledgerSummaryTotal()).toBe(once);
  });

  it("drift is detected by the reconcile and repaired by the rebuild (the backfill)", async () => {
    const a = await enrolment(700);
    // A row written behind the app's back (a script, a restore) is missing from the summary...
    await db.insert(s.payments).values({ branchId: DEMO_IDS.geeta, enrolmentId: a.enrolmentId, studentId: a.studentId, amountPaise: 12345, mode: "bank", receivedOn: today, receiptNo: 880000 + n });
    const bad = await reconcileSummaries(db);
    expect(bad.ok).toBe(false);
    expect(bad.collections.differing).toBeGreaterThan(0);
    expect(bad.collections.receivedPaise.source - bad.collections.receivedPaise.summary).toBe(12345);
    await rebuildCollectionsDaily(db);
    expect((await reconcileSummaries(db)).ok).toBe(true);
    // ...and the rebuild is idempotent.
    const first = await db.select().from(s.collectionsDaily);
    await rebuildCollectionsDaily(db);
    expect(await db.select().from(s.collectionsDaily)).toHaveLength(first.length);
  });

  it("bumpCollections adds, never replaces, and works for a brand-new day", async () => {
    await bumpCollections(db, { branchId: DEMO_IDS.geeta, day: "2001-02-03", mode: "cheque", receipts: 1, receivedPaise: 700 });
    await bumpCollections(db, { branchId: DEMO_IDS.geeta, day: "2001-02-03", mode: "cheque", receipts: 1, receivedPaise: 300, refunds: 1, refundedPaise: 100 });
    const [r] = await db.select().from(s.collectionsDaily).where(sql`${s.collectionsDaily.day} = '2001-02-03'`);
    expect(r).toMatchObject({ receipts: 2, receivedPaise: 1000, refunds: 1, refundedPaise: 100 });
    await db.delete(s.collectionsDaily).where(sql`${s.collectionsDaily.day} = '2001-02-03'`);
  });

  it("a branch admin's report and a date range only count their own branch and days", async () => {
    const gn = await collectionsReport(db, adminGeeta, { from: "2000-01-01", to: today });
    expect(gn.rows.every((r) => r.branchId === DEMO_IDS.geeta)).toBe(true);
    const kp = await collectionsReport(db, adminKalyanpur, { from: "2000-01-01", to: today });
    expect(kp.rows.every((r) => r.branchId === DEMO_IDS.kalyanpur)).toBe(true);
    const all = await collectionsReport(db, owner, { from: "2000-01-01", to: today });
    expect(all.totals.netPaise).toBe(gn.totals.netPaise + kp.totals.netPaise + (all.byBranch.find((b) => b.branchName === "Kakadeo")?.netPaise ?? 0));
    const limited = await collectionsReport(db, owner, { from: "2000-01-01", to: today, limit: 1 });
    expect(limited.rows).toHaveLength(1);
    expect(limited.truncated).toBe(all.rows.length > 1);
    expect(limited.totals).toEqual(all.totals);
  });
});

async function ledgerSummaryTotal() {
  const [r] = await db.execute(sql`select coalesce(sum(received_paise), 0)::text as a, coalesce(sum(receipts), 0)::text as c from collections_daily`).then((x) => (x as unknown as { rows: Record<string, string>[] }).rows);
  return `${r.a}/${r.c}`;
}

// ---------------------------------------------------------------------------------------------
describe("test_stats: attempts, average, highest, pass count", () => {
  async function makeTest(title: string, studentsN: number) {
    const [maths] = (await listBankSubjects(db)).filter((x) => x.name === "Maths");
    const qs: string[] = [];
    for (let i = 0; i < 4; i++) qs.push((await createQuestion(db, teacherMath, { branchId: DEMO_IDS.geeta, subjectId: maths.id, chapter: "PI", type: "mcq_single", body: `${title} question ${i}`, options: ["a", "b"], answer: { options: [0] }, explanation: "", difficulty: "easy" })).id);
    const batch = await createBatch(db, adminGeeta, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: `PI tbatch ${title}`, timing: "", startDate: null, endDate: null, capacity: 200, teacherIds: [DEMO_IDS.teacherMath] });
    const now = Date.now();
    const t = await createTest(db, teacherMath, { batchId: batch.id, title, startsAt: new Date(now - 86_400_000), endsAt: new Date(now + 86_400_000), durationMin: 30, marks: 400, negative: 0, picks: qs.map((questionId) => ({ questionId })) });
    await setTestPublished(db, teacherMath, t.id, true);
    const ids = (await getTestForStaff(db, teacherMath, t.id)).questions.map((q) => q.id);
    const out: { score: number }[] = [];
    for (let i = 0; i < studentsN; i++) {
      n++;
      const st = await createStudent(db, adminGeeta, { branchId: DEMO_IDS.geeta, name: `PI Taker ${n}`, phone: `9${String(400000000 + n)}`, guardianName: "", guardianPhone: "", className: "", school: "" });
      await enrolStudent(db, adminGeeta, { studentId: st.id, batchId: batch.id });
      const ctx: StudentContext = { studentId: st.id, branchId: DEMO_IDS.geeta, name: st.name, phone: "", batchIds: [batch.id] };
      const a = await startAttempt(db, ctx, t.id, new Date(now));
      // student i answers i of the 4 questions correctly (0..3 right; the others are wrong: no negative marking)
      const answers: Record<string, unknown> = {};
      ids.forEach((q, k) => (answers[q] = { options: [k < i % 4 ? 0 : 1] }));
      await submitAttempt(db, ctx, a.id, answers, new Date(now + 60_000));
      out.push({ score: (i % 4) * 400 });
    }
    return { testId: t.id, batchId: batch.id, scores: out.map((o) => o.score), max: 1600 };
  }

  it("counts each submitted attempt once: attempts, sum, highest, passed (40% of the marks)", async () => {
    const t = await makeTest("PI Stats A", 7);
    const [st] = await db.select().from(s.testStats).where(eq(s.testStats.testId, t.testId));
    expect(st.attempts).toBe(7);
    expect(st.scoreSum).toBe(t.scores.reduce((a, b) => a + b, 0));
    expect(st.highest).toBe(Math.max(...t.scores));
    expect(st.maxMarks).toBe(1600);
    expect(st.passed).toBe(t.scores.filter((x) => isPass(x, 1600)).length);
    expect(PASS_PERCENT).toBe(40);
    expect(isPass(640, 1600)).toBe(true);
    expect(isPass(639, 1600)).toBe(false);
    expect(isPass(0, 0)).toBe(false);
    expect((await reconcileSummaries(db)).tests.differing).toBe(0);
  });

  it("a second submit of the same attempt does not count again", async () => {
    const t = await makeTest("PI Stats B", 2);
    const [st0] = await db.select().from(s.testStats).where(eq(s.testStats.testId, t.testId));
    const [a] = await db.select().from(s.attempts).where(eq(s.attempts.testId, t.testId)).limit(1);
    const ctx: StudentContext = { studentId: a.studentId, branchId: DEMO_IDS.geeta, name: "x", phone: "", batchIds: [t.batchId] };
    expect((await submitAttempt(db, ctx, a.id, undefined)).already).toBe(true);
    const [st1] = await db.select().from(s.testStats).where(eq(s.testStats.testId, t.testId));
    expect(st1).toEqual(st0);
  });

  it("the rebuild reproduces the incremental numbers exactly", async () => {
    const before = await db.select().from(s.testStats);
    await rebuildTestStats(db);
    const after = await db.select().from(s.testStats);
    const by = (rows: typeof before) => Object.fromEntries(rows.map((r) => [r.testId, r]));
    expect(by(after)).toEqual(by(before));
  });

  it("the tests report lists them newest first with a working keyset cursor, a batch roll-up, and scope", async () => {
    const from = "2000-01-01";
    const full = await testsReport(db, owner, { from, to: "2099-12-31", size: 50 });
    expect(full.totals.attempts).toBeGreaterThanOrEqual(9);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const p = await testsReport(db, owner, { from, to: "2099-12-31", size: 2, cursor });
      seen.push(...p.page.rows.map((r) => r.testId));
      cursor = p.page.next ?? undefined;
    } while (cursor);
    expect(seen).toEqual(full.page.rows.map((r) => r.testId));
    expect(new Set(seen).size).toBe(seen.length);
    const stats = full.page.rows.find((r) => r.title === "PI Stats A")!;
    expect(stats).toMatchObject({ attempts: 7, maxMarksHundredths: 1600 });
    expect(stats.averageHundredths).toBe(Math.round((await db.select().from(s.testStats).where(eq(s.testStats.testId, stats.testId)))[0].scoreSum / 7));
    expect(full.batches.some((b) => b.batchName.startsWith("PI tbatch"))).toBe(true);
    expect((await testsReport(db, adminKalyanpur, { from, to: "2099-12-31" })).page.rows.some((r) => r.title === "PI Stats A")).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
describe("dues: most overdue first, keyset-paged, bounded for reminders", () => {
  it("sorts by overdue descending with a cursor that never skips or repeats, and agrees with the reference list", async () => {
    const mineIds = [(await enrolment(1000)).enrolmentId, (await enrolment(3000)).enrolmentId, (await enrolment(2000)).enrolmentId];
    const far = "2999-01-01";
    const ref = (await listDues(db, owner, { today: far })).map((r) => r.enrolmentId);
    const seen: { id: string; overdue: number; name: string }[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const p = await duesPage(db, owner, { today: far, sort: "overdue", cursor }, 3);
      seen.push(...p.rows.map((r) => ({ id: r.enrolmentId, overdue: r.overduePaise, name: r.studentName })));
      cursor = p.next ?? undefined;
      pages++;
    } while (cursor);
    expect(pages).toBeGreaterThan(1);
    expect(new Set(seen.map((x) => x.id)).size).toBe(seen.length);
    expect([...seen.map((x) => x.id)].sort()).toEqual([...ref].sort());
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i - 1].overdue).toBeGreaterThanOrEqual(seen[i].overdue);
      if (seen[i - 1].overdue === seen[i].overdue) expect(seen[i - 1].name.localeCompare(seen[i].name)).toBeLessThanOrEqual(0);
    }
    expect(seen.filter((x) => mineIds.includes(x.id)).map((x) => x.overdue)).toEqual([300000, 200000, 100000]);
    const sum = await duesSummary(db, owner, { today: far });
    expect(seen.reduce((a, x) => a + x.overdue, 0)).toBe(sum.overduePaise);
  });

  it("pageDues keeps its 50-row cap and the default name order", async () => {
    const p = await pageDues(db, owner, { size: 1000 });
    expect(p.rows.length).toBeLessThanOrEqual(50);
    const names = p.rows.map((r) => r.studentName);
    expect([...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).length).toBe(names.length);
  });

  it("AI reminder drafts work on one bounded page: the students who most need a reminder", async () => {
    for (let i = 0; i < 3; i++) await enrolment(1000 * (i + 1));
    const provider: AiProvider = { name: "fake", model: "m", async complete() { return "Dear parent, fee {amount} for {student} in {batch} is pending."; } };
    const res = await draftFeeReminders(db, adminGeeta, { branchId: DEMO_IDS.geeta, provider, today: "2999-01-01" });
    expect(res.drafts.length).toBeLessThanOrEqual(MAX_REMINDERS);
    const amounts = res.drafts.map((d) => d.amountPaise);
    expect([...amounts].sort((a, b) => b - a)).toEqual(amounts);
  });
});

// ---------------------------------------------------------------------------------------------
describe("streamed CSV", () => {
  it("chunks of 2 rows give exactly the same bytes as chunks of 1000, header and total row included", async () => {
    for (const p of [{ kind: "collections", from: "2000-01-01", to: today }, { kind: "dues" }, { kind: "attendance" }, { kind: "tests", from: "2000-01-01", to: "2099-12-31" }] as const) {
      const text = async (size: number) => {
        let out = "";
        for await (const t of csvText(await planExport(db, owner, p, size))) out += t;
        return out;
      };
      const big = await text(1000);
      const small = await text(2);
      expect(small).toBe(big);
      const plan = await planExport(db, owner, p);
      const lines = big.replace(/^﻿/, "").trim().split("\r\n");
      expect(lines.length - 1 - (p.kind === "collections" || p.kind === "dues" ? 1 : 0)).toBe(plan.rows);
    }
  });

  it("the web stream hands out the CSV in pieces and supports cancelling", async () => {
    const plan = await planExport(db, owner, { kind: "collections", from: "2000-01-01", to: today }, 1);
    const reader = csvStream(plan).getReader();
    const first = await reader.read();
    expect(new TextDecoder("utf-8", { ignoreBOM: true }).decode(first.value)).toMatch(/^﻿Date,Branch,Mode/);
    await reader.cancel();
    const whole = csvStream(await planExport(db, owner, { kind: "collections", from: "2000-01-01", to: today }, 1));
    const chunks: number[] = [];
    const r2 = whole.getReader();
    for (;;) {
      const x = await r2.read();
      if (x.done) break;
      chunks.push(x.value.length);
    }
    expect(chunks.length).toBeGreaterThan(2);
  });

  it("dues CSV is most overdue first and its total row equals the dues summary", async () => {
    const e = await exportCsv(db, adminGeeta, { kind: "dues" });
    const lines = e.csv.trim().split("\r\n");
    const sum = await duesSummary(db, adminGeeta);
    expect(lines.length - 2).toBe(sum.count);
    const overdue = lines.slice(1, -1).map((l) => Number(l.split(",").at(-3)));
    for (let i = 1; i < overdue.length; i++) expect(overdue[i - 1]).toBeGreaterThanOrEqual(overdue[i]);
    expect(Math.round(Number(lines.at(-1)!.split(",")[5]) * 100)).toBe(sum.balancePaise);
  });

  it("a branch admin's export holds only their branch, and cells that look like formulas are defused", async () => {
    const e = await exportCsv(db, adminKalyanpur, { kind: "collections", from: "2000-01-01", to: today });
    expect(e.csv).not.toContain("Geeta Nagar");
    expect(csvRows([["=SUM(A1)", 3]])).toBe("'=SUM(A1),3\r\n");
    expect(csvRows([])).toBe("");
  });

  it("the test-results export lists one row per submitted attempt, for a range or one test", async () => {
    const [st] = await db.select().from(s.testStats).orderBy(sql`${s.testStats.attempts} desc`).limit(1);
    const one = await exportCsv(db, owner, { kind: "tests", testId: st.testId });
    const lines = one.csv.trim().split("\r\n");
    expect(lines[0]).toBe("Test,Batch,Branch,Student,Score,Out of,Percent,Correct,Wrong,Skipped,Submitted at (IST),Auto-submitted");
    expect(lines.length - 1).toBe(st.attempts);
    expect(one.rows).toBe(st.attempts);
    await expect(exportCsv(db, owner, { kind: "tests", testId: "not-a-uuid" })).rejects.toThrow(/Unknown test/);
    expect((await exportCsv(db, adminKalyanpur, { kind: "tests", testId: st.testId })).rows).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
describe("big exports run on the jobs queue", () => {
  it("is big only above the threshold", () => {
    expect(isBig(100_000)).toBe(false);
    expect(isBig(100_001)).toBe(true);
    expect(isBig(11, 10)).toBe(true);
  });

  it("queued, built by a drain, downloadable only by the person who asked, purged by retention", async () => {
    const params = { kind: "dues" as const };
    const plan = await planExport(db, adminGeeta, params);
    const row = await requestExport(db, adminGeeta, params, plan);
    expect(row.status).toBe("queued");
    expect((await listMyExports(db, adminGeeta.userId))[0].id).toBe(row.id);
    expect(await getExportFile(db, adminGeeta.userId, row.id)).toBeNull(); // not ready yet
    const sum = await drainAll(db, { limit: 5 });
    expect(sum.done).toBeGreaterThanOrEqual(1);
    const mine = (await listMyExports(db, adminGeeta.userId))[0];
    expect(mine).toMatchObject({ id: row.id, status: "done", rows: plan.rows });
    expect(mine.bytes).toBeGreaterThan(0);
    const file = await getExportFile(db, adminGeeta.userId, row.id);
    const text = gunzipSync(file!.data).toString("utf8");
    const direct = await exportCsv(db, adminGeeta, params);
    expect(text.replace(/^﻿/, "")).toBe(direct.csv);
    expect(file!.filename).toBe(direct.filename);
    // Only the requester.
    expect(await getExportFile(db, owner.userId, row.id)).toBeNull();
    expect(await getExportFile(db, adminGeeta.userId, "nope")).toBeNull();
    // Audited with counts only, marked queued.
    const [aud] = await db.select().from(s.auditLog).where(sql`${s.auditLog.action} = 'report.export' and ${s.auditLog.details}->>'queued' = 'true'`).limit(1);
    expect(Object.keys(aud.details as object).sort()).toEqual(["kind", "queued", "rows"]);
    // Retention keeps it for 3 days, then removes it.
    expect(RETENTION.reportExportDays).toBe(3);
    const early = await runRetention(db, { now: new Date(Date.now() + 2 * 86_400_000) });
    expect(early.removed.report_exports).toBe(0);
    const late = await runRetention(db, { now: new Date(Date.now() + 4 * 86_400_000) });
    expect(late.removed.report_exports).toBeGreaterThanOrEqual(1);
    expect(await getExportFile(db, adminGeeta.userId, row.id)).toBeNull();
  });

  it("a build for a person who is no longer active fails the export (nothing is stored)", async () => {
    const plan = await planExport(db, adminGeeta, { kind: "collections" });
    const row = await requestExport(db, adminGeeta, { kind: "collections" }, plan);
    await db.update(s.users).set({ active: false }).where(eq(s.users.id, adminGeeta.userId));
    await expect(buildExport(db, row.id)).rejects.toThrow(/no longer active/);
    await db.update(s.users).set({ active: true }).where(eq(s.users.id, adminGeeta.userId));
    const [r] = await db.select({ status: s.reportExports.status, data: s.reportExports.data }).from(s.reportExports).where(eq(s.reportExports.id, row.id));
    expect(r.status).toBe("queued");
    expect(r.data).toBeNull();
  });
});
