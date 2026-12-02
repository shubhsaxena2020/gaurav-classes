import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import { jobs } from "@/db/schema";
import { rowsOf } from "./schedule-group";

/**
 * Background jobs on a free budget (ERP-STUDY 4.5). There is no always-on worker: jobs are rows, and a "drain" claims due rows and runs them. A drain is
 * started by the daily cron, by the code that enqueues urgent work (right after the request, see kick.ts), and by an owner pressing "Run jobs now".
 *
 * Guarantees:
 *  - Idempotent enqueue: a job with a `key` exists once (a second enqueue with the same key is ignored).
 *  - Two drains never run the same job: the claim is ONE statement, `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED)`.
 *  - A worker that dies leaves a "running" row; after LEASE_MS another drain takes it over (the claim counted as an attempt, so a job that crashes
 *    its worker every time still ends as failed at max_attempts).
 *  - A handler that throws is retried with a growing delay until max_attempts, then marked failed. A handler may also ask to run again later
 *    ({ again: seconds }) without that counting as a failure (used when more work is left, e.g. a purge that hit its batch limit).
 *  - Handlers must be safe to run twice.
 */
export type JobRow = { id: string; kind: string; key: string | null; payload: Record<string, unknown>; attempts: number; maxAttempts: number; lockToken: string };
export type JobResult = void | { again?: number; result?: Record<string, unknown> };
export type JobHandler = (db: DB, job: JobRow, ctx: { now: Date; deadline: number }) => Promise<JobResult>;

const at = (d: Date) => sql`${d.toISOString()}::timestamptz`;
const handlers = new Map<string, JobHandler>();
export function registerJob(kind: string, h: JobHandler) {
  handlers.set(kind, h);
}

/** A "running" job older than this is assumed to belong to a dead worker. */
export const LEASE_MS = 10 * 60_000;
const RETRY_DELAYS_S = [30, 120, 600, 1800];
export const retryDelaySeconds = (attempts: number) => RETRY_DELAYS_S[Math.min(Math.max(attempts, 1), RETRY_DELAYS_S.length) - 1];

export type EnqueueInput = { kind: string; key?: string; payload?: Record<string, unknown>; runAfter?: Date; maxAttempts?: number };

/** Works on the pool or inside a transaction (the notification fan-out enqueues in the same transaction as the change). Returns false when the key already existed. */
export async function enqueue(db: DB, j: EnqueueInput): Promise<boolean> {
  const rows = await db
    .insert(jobs)
    .values({ kind: j.kind, key: j.key ?? null, payload: j.payload ?? {}, runAfter: j.runAfter ?? new Date(), maxAttempts: j.maxAttempts ?? 5 })
    .onConflictDoNothing({ target: jobs.key })
    .returning({ id: jobs.id });
  return rows.length > 0;
}

/** Claim up to `limit` due jobs atomically. Safe to call from many drains at once: each job is returned to exactly one caller. */
export async function claimJobs(db: DB, limit: number, now = new Date()): Promise<JobRow[]> {
  const token = randomUUID();
  const lease = new Date(now.getTime() - LEASE_MS);
  const res = await db.execute(sql`
    update jobs set status = 'running', locked_at = ${at(now)}, lock_token = ${token}::uuid, attempts = attempts + 1
    where id in (
      select id from jobs
      where (status = 'queued' and run_after <= ${at(now)}) or (status = 'running' and locked_at < ${at(lease)})
      order by run_after, id
      limit ${limit}
      for update skip locked)
    returning id, kind, key, payload, attempts, max_attempts as "maxAttempts", lock_token as "lockToken"`);
  return rowsOf<JobRow>(res);
}

async function finish(db: DB, job: JobRow, set: ReturnType<typeof sql>) {
  // Guarded by the lock token: a worker whose lease was taken over cannot overwrite the new owner's outcome.
  await db.execute(sql`update jobs set ${set} where id = ${job.id}::uuid and lock_token = ${job.lockToken}::uuid and status = 'running'`);
}

export type DrainSummary = { claimed: number; done: number; again: number; retried: number; failed: number; unknown: number };

export async function drain(db: DB, opts: { limit?: number; budgetMs?: number; now?: Date } = {}): Promise<DrainSummary> {
  const limit = opts.limit ?? 10;
  const started = Date.now();
  const deadline = started + (opts.budgetMs ?? 20_000);
  const now = opts.now ?? new Date();
  const sum: DrainSummary = { claimed: 0, done: 0, again: 0, retried: 0, failed: 0, unknown: 0 };
  while (Date.now() < deadline) {
    const batch = await claimJobs(db, limit, now);
    if (!batch.length) break;
    for (const job of batch) {
      sum.claimed++;
      const h = handlers.get(job.kind);
      if (!h) {
        sum.unknown++;
        await finish(db, job, sql`status = 'failed', finished_at = ${at(now)}, last_error = ${"no handler for " + job.kind}`);
        continue;
      }
      try {
        const r = (await h(db, job, { now, deadline })) ?? {};
        const result = JSON.stringify(r.result ?? null);
        if (r.again !== undefined) {
          sum.again++;
          // Not a failure: the attempt is given back, the job waits and comes round again.
          await finish(db, job, sql`status = 'queued', locked_at = null, lock_token = null, attempts = greatest(attempts - 1, 0), run_after = ${at(new Date(now.getTime() + r.again * 1000))}, result = ${result}::jsonb`);
        } else {
          sum.done++;
          await finish(db, job, sql`status = 'done', locked_at = null, lock_token = null, finished_at = ${at(now)}, last_error = '', result = ${result}::jsonb`);
        }
      } catch (e) {
        const msg = String((e as Error)?.message ?? e).slice(0, 300);
        if (job.attempts >= job.maxAttempts) {
          sum.failed++;
          await finish(db, job, sql`status = 'failed', locked_at = null, lock_token = null, finished_at = ${at(now)}, last_error = ${msg}`);
        } else {
          sum.retried++;
          await finish(db, job, sql`status = 'queued', locked_at = null, lock_token = null, last_error = ${msg}, run_after = ${at(new Date(now.getTime() + retryDelaySeconds(job.attempts) * 1000))}`);
        }
      }
      if (Date.now() >= deadline) break;
    }
    // A drain called with a frozen clock (tests) must not loop on jobs it re-queued for "later".
    if (opts.now) break;
  }
  return sum;
}
