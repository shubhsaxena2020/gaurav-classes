import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import { collectionsDaily, testStats } from "@/db/schema";
import { rowsOf } from "./rows";
import { PASS_PERCENT, isPass } from "./tests-core";

/**
 * Summary tables (phase I, ERP-STUDY 4.3). Reports and the dashboard read these instead of the ledger.
 *
 *  - collections_daily  one row per (branch, day, payment mode). recordPayment / refundPayment add to it IN THEIR OWN TRANSACTION, so the row and the
 *                       payment it counts commit or roll back together, and two payments racing for the same row serialise on the upsert.
 *  - test_stats         one row per test with at least one submitted attempt. The attempt's final submit adds to it in its own transaction.
 *
 * Both are pure functions of the source rows: rebuild* recomputes them from scratch (scripts/backfill-summaries.ts after migrating) and
 * reconcileSummaries compares them with the source rows (scripts/reconcile-summaries.ts, and a test), reporting any difference.
 */
type PayMode = "cash" | "upi" | "bank" | "cheque";

export async function bumpCollections(tx: DB, d: { branchId: string; day: string; mode: PayMode; receipts?: number; receivedPaise?: number; refunds?: number; refundedPaise?: number }) {
  const v = { receipts: d.receipts ?? 0, receivedPaise: d.receivedPaise ?? 0, refunds: d.refunds ?? 0, refundedPaise: d.refundedPaise ?? 0 };
  await tx
    .insert(collectionsDaily)
    .values({ branchId: d.branchId, day: d.day, mode: d.mode, ...v })
    .onConflictDoUpdate({
      target: [collectionsDaily.branchId, collectionsDaily.day, collectionsDaily.mode],
      set: {
        receipts: sql`${collectionsDaily.receipts} + ${v.receipts}`,
        receivedPaise: sql`${collectionsDaily.receivedPaise} + ${v.receivedPaise}`,
        refunds: sql`${collectionsDaily.refunds} + ${v.refunds}`,
        refundedPaise: sql`${collectionsDaily.refundedPaise} + ${v.refundedPaise}`,
      },
    });
}

/** One submitted attempt. `maxMarks` is the test's total (hundredths). Called only by the code path that actually closed the attempt, so it counts once. */
export async function bumpTestStats(tx: DB, d: { testId: string; branchId: string; batchId: string; score: number; maxMarks: number }) {
  const pass = isPass(d.score, d.maxMarks) ? 1 : 0;
  await tx
    .insert(testStats)
    .values({ testId: d.testId, branchId: d.branchId, batchId: d.batchId, attempts: 1, scoreSum: d.score, highest: d.score, passed: pass, maxMarks: d.maxMarks })
    .onConflictDoUpdate({
      target: testStats.testId,
      set: {
        attempts: sql`${testStats.attempts} + 1`,
        scoreSum: sql`${testStats.scoreSum} + ${d.score}`,
        highest: sql`greatest(${testStats.highest}, ${d.score})`,
        passed: sql`${testStats.passed} + ${pass}`,
        maxMarks: d.maxMarks,
      },
    });
}

const COLLECTIONS_SOURCE = sql`
  select branch_id, day, mode, sum(rc)::bigint as receipts, sum(rp)::bigint as received, sum(fc)::bigint as refunds, sum(fp)::bigint as refunded from (
    select branch_id, received_on as day, mode, count(*) as rc, sum(amount_paise) as rp, 0 as fc, 0 as fp from payments group by 1, 2, 3
    union all
    select branch_id, refunded_on as day, mode, 0, 0, count(*), sum(amount_paise) from refunds group by 1, 2, 3
  ) x group by branch_id, day, mode`;

const TEST_SOURCE = sql`
  select t.id as test_id, t.branch_id, t.batch_id, count(*)::bigint as attempts, sum(a.score_hundredths)::bigint as score_sum, max(a.score_hundredths)::bigint as highest,
         (count(*) filter (where coalesce(mm.m, 0) > 0 and a.score_hundredths * 100 >= mm.m * ${PASS_PERCENT}))::bigint as passed, coalesce(mm.m, 0)::bigint as max_marks
  from tests t
  join attempts a on a.test_id = t.id and a.submitted_at is not null
  left join (select test_id, sum(marks) as m from test_questions group by test_id) mm on mm.test_id = t.id
  group by t.id, t.branch_id, t.batch_id, mm.m`;

/**
 * Rebuilds collections_daily from payments and refunds. It locks the SUMMARY table (exclusive: readers still read), not the ledger. A payment or refund writes its
 * summary row as the LAST step of its transaction, so: one that already did has committed (the lock waited for it) and is in the source scan; one that has
 * not is parked at its summary write until the rebuild commits, its row invisible to the scan, and then adds itself. Nothing is counted twice or lost, and
 * no lock order can deadlock with the writers (the rebuild takes one lock and then only reads).
 */
export async function rebuildCollectionsDaily(db: DB): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`lock table collections_daily in exclusive mode`);
    await tx.execute(sql`delete from collections_daily`);
    await tx.execute(sql`insert into collections_daily (branch_id, day, mode, receipts, received_paise, refunds, refunded_paise) select * from (${COLLECTIONS_SOURCE}) s`);
    return Number(rowsOf<{ n: number }>(await tx.execute(sql`select count(*)::int as n from collections_daily`))[0].n);
  });
}

/** Rebuilds test_stats from attempts (and the tests' questions for the total marks), under the same summary-table lock rule as above. */
export async function rebuildTestStats(db: DB): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`lock table test_stats in exclusive mode`);
    await tx.execute(sql`delete from test_stats`);
    await tx.execute(sql`insert into test_stats (test_id, branch_id, batch_id, attempts, score_sum, highest, passed, max_marks) select * from (${TEST_SOURCE}) s`);
    return Number(rowsOf<{ n: number }>(await tx.execute(sql`select count(*)::int as n from test_stats`))[0].n);
  });
}

export type Reconciliation = {
  collections: { sourceRows: number; summaryRows: number; differing: number; receivedPaise: { source: number; summary: number }; refundedPaise: { source: number; summary: number }; receipts: { source: number; summary: number }; sample: unknown[] };
  tests: { sourceRows: number; summaryRows: number; differing: number; attempts: { source: number; summary: number }; scoreSum: { source: number; summary: number }; sample: unknown[] };
  ok: boolean;
};

/** Compares both summary tables with their source rows, row by row and in total. Read-only. `ok` is true only when nothing differs. */
export async function reconcileSummaries(db: DB): Promise<Reconciliation> {
  const num = (v: unknown) => Number(v ?? 0);
  const one = async <T>(q: ReturnType<typeof sql>) => rowsOf<T>(await db.execute(q))[0];
  const cDiff = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select coalesce(s.branch_id, c.branch_id) as branch_id, coalesce(s.day, c.day) as day, coalesce(s.mode, c.mode) as mode,
             s.receipts as src_receipts, c.receipts as sum_receipts, s.received as src_received, c.received_paise as sum_received, s.refunds as src_refunds, c.refunds as sum_refunds, s.refunded as src_refunded, c.refunded_paise as sum_refunded
      from (${COLLECTIONS_SOURCE}) s full join collections_daily c on c.branch_id = s.branch_id and c.day = s.day and c.mode = s.mode
      where s.branch_id is null or c.branch_id is null or s.receipts <> c.receipts or s.received <> c.received_paise or s.refunds <> c.refunds or s.refunded <> c.refunded_paise
      limit 20`),
  );
  const cCount = await one<{ n: number }>(sql`
    select count(*)::int as n from (${COLLECTIONS_SOURCE}) s full join collections_daily c on c.branch_id = s.branch_id and c.day = s.day and c.mode = s.mode
    where s.branch_id is null or c.branch_id is null or s.receipts <> c.receipts or s.received <> c.received_paise or s.refunds <> c.refunds or s.refunded <> c.refunded_paise`);
  const cTot = await one<Record<string, unknown>>(sql`
    select (select count(*) from payments)::bigint as src_receipts, (select coalesce(sum(amount_paise), 0) from payments)::bigint as src_received, (select coalesce(sum(amount_paise), 0) from refunds)::bigint as src_refunded,
           (select count(*) from (${COLLECTIONS_SOURCE}) q)::int as src_rows, (select count(*) from collections_daily)::int as sum_rows,
           (select coalesce(sum(receipts), 0) from collections_daily)::bigint as sum_receipts, (select coalesce(sum(received_paise), 0) from collections_daily)::bigint as sum_received, (select coalesce(sum(refunded_paise), 0) from collections_daily)::bigint as sum_refunded`);
  const tDiff = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select coalesce(s.test_id, c.test_id) as test_id, s.attempts as src_attempts, c.attempts as sum_attempts, s.score_sum as src_score_sum, c.score_sum as sum_score_sum, s.highest as src_highest, c.highest as sum_highest, s.passed as src_passed, c.passed as sum_passed
      from (${TEST_SOURCE}) s full join test_stats c on c.test_id = s.test_id
      where s.test_id is null or c.test_id is null or s.attempts <> c.attempts or s.score_sum <> c.score_sum or s.highest <> c.highest or s.passed <> c.passed or s.max_marks <> c.max_marks
      limit 20`),
  );
  const tCount = await one<{ n: number }>(sql`
    select count(*)::int as n from (${TEST_SOURCE}) s full join test_stats c on c.test_id = s.test_id
    where s.test_id is null or c.test_id is null or s.attempts <> c.attempts or s.score_sum <> c.score_sum or s.highest <> c.highest or s.passed <> c.passed or s.max_marks <> c.max_marks`);
  const tTot = await one<Record<string, unknown>>(sql`
    select (select count(*) from attempts where submitted_at is not null)::bigint as src_attempts, (select coalesce(sum(score_hundredths), 0) from attempts where submitted_at is not null)::bigint as src_score,
           (select count(*) from (${TEST_SOURCE}) q)::int as src_rows, (select count(*) from test_stats)::int as sum_rows,
           (select coalesce(sum(attempts), 0) from test_stats)::bigint as sum_attempts, (select coalesce(sum(score_sum), 0) from test_stats)::bigint as sum_score`);
  const r: Reconciliation = {
    collections: {
      sourceRows: num(cTot.src_rows),
      summaryRows: num(cTot.sum_rows),
      differing: cCount.n,
      receivedPaise: { source: num(cTot.src_received), summary: num(cTot.sum_received) },
      refundedPaise: { source: num(cTot.src_refunded), summary: num(cTot.sum_refunded) },
      receipts: { source: num(cTot.src_receipts), summary: num(cTot.sum_receipts) },
      sample: cDiff,
    },
    tests: { sourceRows: num(tTot.src_rows), summaryRows: num(tTot.sum_rows), differing: tCount.n, attempts: { source: num(tTot.src_attempts), summary: num(tTot.sum_attempts) }, scoreSum: { source: num(tTot.src_score), summary: num(tTot.sum_score) }, sample: tDiff },
    ok: false,
  };
  r.ok = r.collections.differing === 0 && r.tests.differing === 0;
  return r;
}
