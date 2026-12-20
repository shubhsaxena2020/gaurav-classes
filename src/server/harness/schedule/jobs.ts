/**
 * WP-11 background jobs on the existing job queue (no new cron entry): the daily tick that fires due schedules, and the daily maintenance that
 * only CALLS the retention functions other packages own (run/step purge from WP-02, artifact purge from WP-03). Importing this file registers the
 * handlers; `enqueueHarnessJobs` is called from the daily tick in server/drain.ts and does nothing unless HARNESS_ENABLED=1.
 */
import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import { enqueue, registerJob } from "@/server/jobs";
import { dbAuthorityLoader } from "../runtime/authority";
import { harnessEnabled } from "../core/enabled";
import { purgeFinishedRuns } from "../runtime/engine";
import { purgeArtifacts } from "../artifacts/store";
import { runDueSchedules, scheduleDeps } from "./service";

/** Finished runs, and the schedule history that points at them, are kept this long. */
export const RUN_RETENTION_DAYS = 30;
export const SCHEDULE_HISTORY_DAYS = 90;

registerJob("harness_schedule_tick", async (db, _job, ctx) => {
  if (!harnessEnabled()) return { result: { enabled: false } };
  const r = await runDueSchedules(db, scheduleDeps(dbAuthorityLoader(db)), { now: ctx.now, budgetMs: Math.max(1000, ctx.deadline - Date.now() - 2000) });
  return { result: { ...r } };
});

registerJob("harness_maintenance", async (db) => {
  if (!harnessEnabled()) return { result: { enabled: false } };
  const runs = await purgeFinishedRuns(db, RUN_RETENTION_DAYS);
  const artifacts = await purgeArtifacts(db).catch(() => ({ purged: 0 }));
  const history = (await db.execute(sql`delete from harness_schedule_runs where state <> 'started' and created_at < now() - ${SCHEDULE_HISTORY_DAYS} * interval '1 day' returning id`)) as unknown as unknown[] | { rows: unknown[] };
  // Settled usage rows of runs that still exist are rolled into the day budgets already; they are only bookkeeping after a month.
  const usage = (await db.execute(sql`delete from harness_usage where state in ('settled','released') and created_at < now() - ${RUN_RETENTION_DAYS} * interval '1 day' returning id`)) as unknown as unknown[] | { rows: unknown[] };
  const n = (r: unknown[] | { rows: unknown[] }) => (Array.isArray(r) ? r.length : r.rows.length);
  return { result: { runs, artifacts: artifacts.purged, scheduleHistory: n(history), usage: n(usage) } };
});

/** Idempotent per call: the tick looks again every time (a slot fires once by its own key); maintenance runs once per day. */
export async function enqueueHarnessJobs(db: DB, now = new Date()): Promise<void> {
  if (!harnessEnabled()) return;
  await enqueue(db, { kind: "harness_schedule_tick", maxAttempts: 3, runAfter: now });
  await enqueue(db, { kind: "harness_maintenance", key: `harness_maintenance:${now.toISOString().slice(0, 10)}`, maxAttempts: 3, runAfter: now });
}
