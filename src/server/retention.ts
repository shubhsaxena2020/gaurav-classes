import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import { scrubPending } from "./ai/agent/pending";
import { closeAbandonedCards, reconcileStaleGenerations } from "./ai/agent/lifecycle";
import { enqueue, registerJob } from "./jobs";
import { rowsOf } from "./rows";
import { purgeDeletedSourceObjects } from "./ai/testgen/bank";

/**
 * Retention (ERP-STUDY 4.1: notification rows and access logs are what break a 500 MB free database). One daily job, `retention`, removes rows
 * past their window, in chunks, so a long purge never holds a long transaction. Every rule is a plain DELETE of rows already past the cutoff,
 * so running it twice (or two drains racing) removes nothing the second time.
 *
 * NEVER purged, on purpose: payments, refunds, fee plans and instalments, cash closes, enrolments, students, users, attendance (sheets, exceptions,
 * monthly summary, the collections_daily and test_stats summaries, and the old attendance_sessions / attendance_marks), timetable occurrences, exceptions, closures and bulk changes (attendance and
 * the audit trail point at them), announcements, questions, tests and attempts, content, and every audit_log row except the explicit allowlist
 * below. The audit log is the record behind fee and refund questions, so the rule is an allowlist of noise, not a blanket age.
 */
export const RETENTION = {
  /** A notification a person has opened is removed once its event is this old. */
  readNotificationDays: 90,
  /** Any notification, opened or not, is removed once its event is this old. */
  unreadNotificationDays: 180,
  /** Audit rows of these actions only (sign-ins and routine saves). Everything else, including every money action, stays forever. */
  auditNoiseDays: 365,
  auditNoiseActions: ["auth.login", "auth.login_failed", "auth.login_locked", "auth.account_locked", "auth.logout", "attendance.save", "attempt.start", "notification.whatsapp"],
  /** Who opened which file. The per-file view counts on the content screen are therefore a rolling window. */
  contentAccessLogDays: 90,
  /** AI request log (pseudonymised prompts). The hourly rate limit only looks back one hour. */
  aiCallDays: 365,
  /** R9: test-generation job rows (budget bookkeeping). The budgets only look back one hour. */
  aiJobDays: 30,
  /** AI assistant chat history (cards can show student details) and stored previews. The docs promise 30 days; this enforces it for people who stopped chatting. */
  /** R9: the stored copy of a model prompt (only written when AI_LOG_PROMPTS=1) is blanked after this many days; the call row itself (counts, status) stays for aiCallDays. */
  aiPromptDays: 7,
  aiChatDays: 30,
  aiPendingDays: 30,
  /** A card still "running" or "unknown" this long after it was made will never settle: it is closed and scrubbed (and a payment card is closed from the ledger) before the delete below can take it. */
  aiOpenCardDays: 7,
  /** Login session rows. The signed cookie expires after 12 hours, so a row this old can never be used again. */
  sessionDays: 30,
  /** Push delivery records, sent or not. */
  pushDeliveryDays: 14,
  /** Devices that failed this many pushes in a row for good are dropped (the owner of the phone can opt in again). */
  deadDeviceFailures: 5,
  jobsDoneDays: 7,
  jobsFailedDays: 30,
  /** Phase G: staged CSV rows (names and phone numbers) of a finished import are kept this long so the error report can still be downloaded. */
  importRowsDays: 30,
  /** An uploaded file nobody confirmed is cancelled (and its rows removed) after this many days. */
  importReviewDays: 7,
  /** Phase I: a finished big-report export (gzipped CSV, may hold student names) is kept this long, then deleted; the person can ask again. */
  reportExportDays: 3,
} as const;

const CHUNK = 20_000;
const days = (now: Date, n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();
const cutoff = (now: Date, n: number) => sql`${days(now, n)}::timestamptz`;
const count = (res: unknown) => rowsOf<{ n: number }>(res)[0]?.n ?? 0;

export type RetentionResult = Record<string, number>;

/** Runs every rule once, deleting at most `chunk` rows per rule per call. `again` is true when some rule hit its chunk limit (more is waiting). */
export async function runRetention(db: DB, opts: { now?: Date; chunk?: number } = {}): Promise<{ removed: RetentionResult; again: boolean }> {
  const now = opts.now ?? new Date();
  const chunk = opts.chunk ?? CHUNK;
  const removed: RetentionResult = {};
  const run = async (name: string, q: ReturnType<typeof sql>) => {
    removed[name] = count(await db.execute(q));
  };

  // Notification rows go by their EVENT's age (an event and its rows are created in one transaction), which uses the event_id index; no new index on
  // the 10-million-row table. Recipients first, then events with nothing left (the foreign key cascade would also work, but this keeps each delete small).
  await run(
    "notification_recipients",
    sql`with d as (
          delete from notification_recipients where id in (
            select r.id from notification_recipients r join notification_events e on e.id = r.event_id
            where e.created_at < ${cutoff(now, RETENTION.unreadNotificationDays)}
               or (r.read_at is not null and e.created_at < ${cutoff(now, RETENTION.readNotificationDays)})
            limit ${chunk}) returning 1)
        select count(*)::int as n from d`,
  );
  await run(
    "notification_events",
    sql`with d as (
          delete from notification_events e where e.id in (
            select e2.id from notification_events e2
            where e2.created_at < ${cutoff(now, RETENTION.readNotificationDays)}
              and not exists (select 1 from notification_recipients r where r.event_id = e2.id)
            limit ${chunk}) returning 1)
        select count(*)::int as n from d`,
  );
  const actions = sql.join(RETENTION.auditNoiseActions.map((a) => sql`${a}`), sql`, `);
  await run(
    "audit_log",
    sql`with d as (delete from audit_log where id in (select id from audit_log where action in (${actions}) and created_at < ${cutoff(now, RETENTION.auditNoiseDays)} limit ${chunk}) returning 1) select count(*)::int as n from d`,
  );
  await run(
    "content_access_log",
    sql`with d as (delete from content_access_log where id in (select id from content_access_log where at < ${cutoff(now, RETENTION.contentAccessLogDays)} limit ${chunk}) returning 1) select count(*)::int as n from d`,
  );
  await run(
    "ai_calls",
    sql`with d as (delete from ai_calls where id in (select id from ai_calls where created_at < ${cutoff(now, RETENTION.aiCallDays)} limit ${chunk}) returning 1) select count(*)::int as n from d`,
  );
  await run(
    "ai_chat_messages",
    sql`with d as (delete from ai_chat_messages where id in (select id from ai_chat_messages where created_at < ${cutoff(now, RETENTION.aiChatDays)} limit ${chunk}) returning 1) select count(*)::int as n from d`,
  );
  // Open cards that never settled get a terminal status and are scrubbed first; generation runs that went quiet are marked unknown without waiting for a later preview.
  removed.ai_open_closed = await closeAbandonedCards(db, new Date(days(now, RETENTION.aiOpenCardDays)), Math.min(chunk, 500));
  removed.ai_generations_reconciled = await reconcileStaleGenerations(db, undefined, Math.min(chunk, 200));
  await run("ai_call_prompts", sql`with d as (update ai_calls set prompt = '' where id in (select id from ai_calls where prompt <> '' and created_at < ${cutoff(now, RETENTION.aiPromptDays)} limit ${chunk}) returning 1) select count(*)::int as n from d`);
  // A preview that was never confirmed or cancelled expires after 10 minutes and can no longer run: its payload (phone numbers) goes now, not in 30 days.
  // The chat history holds a second copy of every preview card, so the cards are masked in the same pass (R9: they used to keep their details).
  const due = rowsOf<{ id: string; user_id: string }>(
    await db.execute(sql`select id, user_id from ai_pending_actions where payload <> '{}'::jsonb and status not in ('running', 'unknown') and (status <> 'pending' or expires_at < ${now.toISOString()}::timestamptz) order by created_at, id limit ${Math.min(chunk, 500)}`),
  );
  for (const r of due) {
    await db.execute(sql`update ai_pending_actions set status = case when status = 'pending' then 'cancelled' else status end where id = ${r.id} and status = 'pending'`);
    await scrubPending(db, r.user_id, r.id);
  }
  removed.ai_pending_scrub = due.length;
  // The 30-day delete comes AFTER the scrub above and takes only rows that really were scrubbed (a terminal status and an emptied payload): a card still open, or one the
  // scrub (capped per run) has not reached yet, waits for a later run instead of being deleted with its personal data. Oldest first, bounded by the chunk.
  await run(
    "ai_pending_actions",
    sql`with d as (delete from ai_pending_actions where id in (select id from ai_pending_actions where created_at < ${cutoff(now, RETENTION.aiPendingDays)} and payload = '{}'::jsonb and status not in ('pending', 'running', 'unknown') order by created_at limit ${chunk} for update skip locked) returning 1) select count(*)::int as n from d`,
  );
  await run(
    "user_sessions",
    sql`with d as (delete from user_sessions where id in (select id from user_sessions where created_at < ${cutoff(now, RETENTION.sessionDays)} limit ${chunk}) returning 1) select count(*)::int as n from d`,
  );
  await run(
    "push_deliveries",
    sql`with d as (delete from push_deliveries where id in (select id from push_deliveries where created_at < ${cutoff(now, RETENTION.pushDeliveryDays)} limit ${chunk}) returning 1) select count(*)::int as n from d`,
  );
  await run("push_subscriptions", sql`with d as (delete from push_subscriptions where failures >= ${RETENTION.deadDeviceFailures} returning 1) select count(*)::int as n from d`);
  await run(
    "jobs",
    sql`with d as (delete from jobs where id in (
          select id from jobs where (status = 'done' and finished_at < ${cutoff(now, RETENTION.jobsDoneDays)}) or (status = 'failed' and finished_at < ${cutoff(now, RETENTION.jobsFailedDays)}) limit ${chunk}) returning 1)
        select count(*)::int as n from d`,
  );
  // Phase G. The summary row of an import stays (counts only); the staged rows hold personal data, so they go: at once for a cancelled import
  // (including a file nobody confirmed for a week), and 30 days after a finished one.
  await run("import_reviews", sql`with d as (update import_jobs set status = 'cancelled', finished_at = now() where status = 'review' and created_at < ${cutoff(now, RETENTION.importReviewDays)} returning 1) select count(*)::int as n from d`);
  await run(
    "import_rows",
    sql`with d as (
          delete from import_rows where (job_id, line) in (
            select r.job_id, r.line from import_rows r join import_jobs j on j.id = r.job_id
            where j.status = 'cancelled' or (j.status in ('done', 'failed') and j.finished_at < ${cutoff(now, RETENTION.importRowsDays)})
            limit ${chunk}) returning 1)
        select count(*)::int as n from d`,
  );
  await run(
    "report_exports",
    sql`with d as (delete from report_exports where id in (select id from report_exports where created_at < ${cutoff(now, RETENTION.reportExportDays)} limit ${chunk}) returning 1) select count(*)::int as n from d`,
  );
  await run("ai_jobs", sql`with d as (delete from ai_jobs where id in (select id from ai_jobs where created_at < ${cutoff(now, RETENTION.aiJobDays)} limit ${chunk}) returning 1) select count(*)::int as n from d`);
  // R9: stored originals of removed paper sources whose deletion failed at the time (the store was down) are retried here, a few per run.
  removed.ai_source_objects = await purgeDeletedSourceObjects(db, 25).catch(() => 0);
  return { removed, again: Object.values(removed).some((n) => n >= chunk) };
}

registerJob("retention", async (db, _job, ctx) => {
  const { removed, again } = await runRetention(db, { now: ctx.now });
  return { again: again ? 0 : undefined, result: removed };
});

/** The daily tick: today's retention job (once per day, whoever asks first) and nothing else; the caller drains. */
export async function enqueueDailyJobs(db: DB, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  await enqueue(db, { kind: "retention", key: `retention:${day}`, maxAttempts: 3, runAfter: now });
  // R6: homework due-date reminders. No key on purpose: every tick (the daily cron, or "Run jobs now") looks again, and the reminder is claimed per homework, so a second tick sends nothing twice.
  await enqueue(db, { kind: "homework_reminders", maxAttempts: 3, runAfter: now });
}
