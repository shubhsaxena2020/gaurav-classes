import type { DB } from "@/db";
import { drain, type DrainSummary } from "./jobs";
import { scheduleLive } from "./live-schedule";
import { enqueueDailyJobs } from "./retention";
// Importing the modules registers their job handlers.
import "./push";
import "./live-room";
import "./live-whatsapp";
import "./retention";
import "./imports";
import "./report-export";
import "./homework-reminders";

/** Drain with every handler loaded. Used by the cron endpoint, the admin "Run jobs now" button and the post-request kick. */
export const drainAll = (db: DB, opts: Parameters<typeof drain>[1] = {}): Promise<DrainSummary> => drain(db, opts);

/** What the daily cron does: make sure today's retention job exists, then drain. */
export async function dailyTick(db: DB, opts: Parameters<typeof drain>[1] = {}) {
  await enqueueDailyJobs(db, opts?.now);
  await scheduleLive(db, opts.now ?? new Date());
  return drainAll(db, opts);
}
