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

/** Vercel Cron sends `Authorization: Bearer $CRON_SECRET` when CRON_SECRET is set on the project. */
export function cronAuthorized(authHeader: string | null, secret = process.env.CRON_SECRET): boolean {
  if (!secret) return true; // nothing to protect: the job only counts branches
  return authHeader === `Bearer ${secret}`;
}
