import { timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import { branches } from "@/db/schema";

/**
 * Touches the database with a real read so a free Supabase project is never judged idle (it pauses after a week
 * without activity). Returns only counts, never rows.
 */
export async function runKeepAlive(db: DB) {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(branches);
  return { branches: row.n };
}

/**
 * Every cron route (keepalive, occurrences, jobs) is authenticated the same way. Vercel Cron sends `Authorization: Bearer $CRON_SECRET`
 * whenever the variable exists on the project. Fail closed (R9 M11): with no secret configured, a deployed or production-mode server
 * refuses every call instead of treating the routes as public (they write rows and send push). Only a local non-production run
 * (`next dev`, unit tests) may call them without a secret; the e2e server sets its own CRON_SECRET and sends it.
 */
export function cronAuthorized(
  authHeader: string | null,
  secret = process.env.CRON_SECRET,
  failClosed = !!process.env.VERCEL || process.env.NODE_ENV === "production",
): boolean {
  if (!secret) return !failClosed;
  const a = Buffer.from(authHeader ?? "");
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Kept for existing callers: the job drain now uses the same fail-closed rule as every other cron route. */
export const cronAuthorizedStrict = cronAuthorized;
