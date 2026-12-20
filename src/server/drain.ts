import type { DB } from "@/db";
import { drain, type DrainSummary } from "./jobs";
import { enqueueDailyJobs } from "./retention";
import { enqueueHarnessJobs } from "./harness/schedule/jobs";
// Importing the modules registers their job handlers.
import "./push";
import "./retention";
import "./imports";
import "./report-export";
import "./homework-reminders";
import "./harness/schedule/jobs";

/** Drain with every handler loaded. Used by the cron endpoint, the admin "Run jobs now" button and the post-request kick. */
export const drainAll = (db: DB, opts: Parameters<typeof drain>[1] = {}): Promise<DrainSummary> => drain(db, opts);

/** What the daily cron does: make sure today's retention job exists, then drain. */
export async function dailyTick(db: DB, opts: Parameters<typeof drain>[1] = {}) {
  await enqueueDailyJobs(db, opts?.now);
  // WP-11: due scheduled tasks and harness housekeeping. A no-op unless HARNESS_ENABLED=1; no extra cron entry is needed.
  await enqueueHarnessJobs(db, opts?.now);
  return drainAll(db, opts);
}
