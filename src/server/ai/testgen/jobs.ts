import { createHash, randomUUID } from "node:crypto";
import { and, eq, gte, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { aiJobs } from "@/db/schema";
import { UserError } from "@/lib/errors";

/**
 * Budgets for test-generation jobs. A job is reserved here, atomically, BEFORE any paid web search, model call or durable write, so a burst of
 * parallel requests (or several staff accounts) cannot all pass a preliminary read and then each spend money. Model calls inside a job are still
 * capped per user by ai_calls; this caps the jobs themselves, the paid web searches, and how many run at once across the whole centre.
 */
export const JOB_LIMITS = { perUserHour: 8, centreHour: 40, centreRunning: 3, centreWebHour: 12, staleRunningMs: 20 * 60_000 } as const;

export type Reservation = { jobId: string; existing: { runId: string | null; testId: string | null } | null };

// The first half of a work id names the order it belongs to, so that carrying one order on is not a new generation.
const ORDER = 18;
export function orderWorkId(orderId: string, ...parts: unknown[]) {
  const hex = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
  const o = hex(orderId), h = hex([orderId, ...parts]);
  return [o.slice(0, 8), o.slice(8, 12), "4" + o.slice(13, 16), "8" + h.slice(17, 20), h.slice(20, 32)].join("-");
}
/** A different work id within the same order, for the attempt that a retry replaces. */
const retired = (workId: string) => workId.slice(0, ORDER) + randomUUID().slice(ORDER);
const orders = sql`case when ${aiJobs.workId} is null then ${aiJobs.id}::text else left(${aiJobs.workId}::text, ${sql.raw(String(ORDER))}) end`;

/** The same work is still running in an earlier attempt. */
export class StillWriting extends UserError {}

export async function reserveGenerationJob(db: DB, a: { branchId: string; userId: string; workId?: string; useWeb: boolean; now?: Date }): Promise<Reservation> {
  const now = a.now ?? new Date();
  const hour = new Date(now.getTime() - 3600_000);
  return db.transaction(async (tx) => {
    const x = tx as unknown as DB;
    await x.execute(sql`select pg_advisory_xact_lock(hashtext('gc-ai-jobs'))`);
    let reuse: typeof aiJobs.$inferSelect | undefined;
    if (a.workId) {
      [reuse] = await x.select().from(aiJobs).where(and(eq(aiJobs.userId, a.userId), eq(aiJobs.workId, a.workId)));
      if (reuse?.status === "done" && reuse.testId) return { jobId: reuse.id, existing: { runId: reuse.runId, testId: reuse.testId } };
      if (reuse?.status === "running" && now.getTime() - reuse.createdAt.getTime() < JOB_LIMITS.staleRunningMs) throw new StillWriting("This test is already being generated. Wait for it to finish.");
    }
    const order = a.workId?.slice(0, ORDER) ?? "";
    const [c] = await x
      .select({
        user: sql<number>`count(distinct ${orders}) filter (where ${aiJobs.userId} = ${a.userId})::int`,
        mine: sql<number>`count(*) filter (where ${aiJobs.userId} = ${a.userId} and ${orders} = ${order})::int`,
        centre: sql<number>`count(*)::int`,
        web: sql<number>`count(*) filter (where ${aiJobs.usedWeb})::int`,
      })
      .from(aiJobs)
      .where(gte(aiJobs.createdAt, hour));
    const [r] = await x
      .select({ n: sql<number>`count(*)::int` })
      .from(aiJobs)
      .where(and(eq(aiJobs.status, "running"), gte(aiJobs.createdAt, new Date(now.getTime() - JOB_LIMITS.staleRunningMs))));
    if (c.user >= JOB_LIMITS.perUserHour && !c.mine) throw new UserError(`You have started ${JOB_LIMITS.perUserHour} test generations this hour. Please try again later.`);
    if (c.centre >= JOB_LIMITS.centreHour) throw new UserError("The centre has reached its hourly limit of AI test generations. Please try again later.");
    if (r.n >= JOB_LIMITS.centreRunning) throw new UserError("Other tests are being generated right now. Please try again in a few minutes.");
    if (a.useWeb && c.web >= JOB_LIMITS.centreWebHour) throw new UserError("The centre has reached its hourly limit of online searches. Generate without the web option, or try again later.");
    // R14 (RI-06): a retry after a failure (or after a run that never finished) is a new paid attempt. The earlier row stays in the budget counts above as
    // the attempt it was, loses its work id, and the retry gets its own row with a fresh start time (so its "running" age is its own).
    if (reuse) await x.update(aiJobs).set({ workId: retired(reuse.workId!), ...(reuse.status === "running" ? { status: "failed", finishedAt: now } : {}) }).where(eq(aiJobs.id, reuse.id));
    const [row] = await x.insert(aiJobs).values({ branchId: a.branchId, userId: a.userId, workId: a.workId ?? null, usedWeb: a.useWeb, status: "running", createdAt: now }).returning({ id: aiJobs.id });
    return { jobId: row.id, existing: null };
  });
}

/** Marks the job finished. Called inside the persisting transaction on success, and on its own for a failure. */
export async function finishGenerationJob(db: DB, jobId: string, r: { status: "done" | "failed"; runId?: string; testId?: string }) {
  await db.update(aiJobs).set({ status: r.status, runId: r.runId ?? null, testId: r.testId ?? null, finishedAt: new Date() }).where(eq(aiJobs.id, jobId));
}
