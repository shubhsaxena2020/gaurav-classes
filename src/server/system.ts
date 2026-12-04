import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import { pushEnabled } from "./push";
import { RETENTION } from "./retention";
import { rowsOf } from "./rows";

/** The free Supabase database. Not a hard limit we can read at runtime, so it is a constant the System page measures against. */
export const DB_BUDGET_BYTES = 500 * 1024 * 1024;

/** What is purged and what is not, in words the owner can read. Shown on the System page; the numbers come from RETENTION. */
export const RETENTION_RULES: { table: string; rule: string }[] = [
  { table: "notification_recipients", rule: `Opened: removed once the notice is ${RETENTION.readNotificationDays} days old. Not opened: ${RETENTION.unreadNotificationDays} days.` },
  { table: "notification_events", rule: `Removed once it is ${RETENTION.readNotificationDays}+ days old and has no recipient rows left.` },
  { table: "audit_log", rule: `Sign-ins, sign-outs, attendance saves, quiz starts and WhatsApp taps after ${RETENTION.auditNoiseDays} days. Every other row (all money, student, fee and schedule actions) is kept forever.` },
  { table: "content_access_log", rule: `${RETENTION.contentAccessLogDays} days (the view counts on the content screen are a rolling window).` },
  { table: "ai_calls", rule: `${RETENTION.aiCallDays} days.` },
  { table: "ai_chat_messages", rule: `${RETENTION.aiChatDays} days.` },
  { table: "ai_pending_actions", rule: `${RETENTION.aiPendingDays} days; the payload (phone numbers) is emptied as soon as a preview is confirmed, cancelled or expired.` },
  { table: "user_sessions", rule: `${RETENTION.sessionDays} days (a sign-in lasts 12 hours).` },
  { table: "push_deliveries", rule: `${RETENTION.pushDeliveryDays} days.` },
  { table: "push_subscriptions", rule: `Removed when the browser says the device is gone, or after ${RETENTION.deadDeviceFailures} failed pushes in a row.` },
  { table: "jobs", rule: `Finished jobs after ${RETENTION.jobsDoneDays} days, failed jobs after ${RETENTION.jobsFailedDays} days.` },
];

export type TableSize = { name: string; bytes: number; rows: number };
export type FailedJob = { id: string; kind: string; key: string | null; attempts: number; lastError: string; finishedAt: string | null };

export async function systemOverview(db: DB) {
  const [byStatus, sizes, dbSize, failed, oldest, lastRetention, push] = await Promise.all([
    db.execute(sql`select status::text as status, count(*)::int as n from jobs group by status`),
    db.execute(sql`
      select c.relname as name, pg_total_relation_size(c.oid)::float8 as bytes, greatest(c.reltuples, 0)::float8 as rows
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' order by 2 desc`),
    db.execute(sql`select pg_database_size(current_database())::float8 as bytes`),
    db.execute(sql`select id, kind, key, attempts, last_error as "lastError", finished_at::text as "finishedAt" from jobs where status = 'failed' order by finished_at desc nulls last limit 10`),
    db.execute(sql`select (extract(epoch from (now() - min(run_after))))::int as secs from jobs where status = 'queued' and run_after <= now()`),
    db.execute(sql`select finished_at::text as "finishedAt", result from jobs where kind = 'retention' and status = 'done' order by finished_at desc limit 1`),
    db.execute(sql`select
      (select count(*)::int from push_subscriptions) as devices,
      (select count(*)::int from push_deliveries where status = 'pending') as pending,
      (select count(*)::int from push_deliveries where status = 'failed') as failed,
      (select count(*)::int from push_deliveries where status = 'sent') as sent`),
  ]);
  const counts = { queued: 0, running: 0, done: 0, failed: 0 };
  for (const r of rowsOf<{ status: keyof typeof counts; n: number }>(byStatus)) counts[r.status] = r.n;
  const last = rowsOf<{ finishedAt: string | null; result: Record<string, number> | null }>(lastRetention)[0] ?? null;
  return {
    budgetBytes: DB_BUDGET_BYTES,
    dbBytes: rowsOf<{ bytes: number }>(dbSize)[0]?.bytes ?? 0,
    tables: rowsOf<TableSize>(sizes).map((t) => ({ name: t.name, bytes: Number(t.bytes), rows: Number(t.rows) })),
    jobs: counts,
    overdueSeconds: rowsOf<{ secs: number | null }>(oldest)[0]?.secs ?? 0,
    failedJobs: rowsOf<FailedJob>(failed),
    lastRetention: last,
    pushEnabled: pushEnabled(),
    push: rowsOf<{ devices: number; pending: number; failed: number; sent: number }>(push)[0] ?? { devices: 0, pending: 0, failed: 0, sent: 0 },
    retention: RETENTION_RULES,
  };
}
