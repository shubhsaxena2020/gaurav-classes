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

/** Vercel Cron sends `Authorization: Bearer $CRON_SECRET` when CRON_SECRET is set on the project. */
export function cronAuthorized(authHeader: string | null, secret = process.env.CRON_SECRET): boolean {
  if (!secret) return true; // nothing to protect: the job only counts branches
  return authHeader === `Bearer ${secret}`;
}

/**
 * For the job drain, which sends push messages and deletes old rows: on Vercel it refuses to run unless CRON_SECRET is set and matches
 * (Vercel Cron sends it as a Bearer token whenever the variable exists). Off Vercel (local, tests) an unset secret is allowed.
 */
export function cronAuthorizedStrict(authHeader: string | null, secret = process.env.CRON_SECRET, onVercel = !!process.env.VERCEL): boolean {
  if (!secret) return !onVercel;
  const a = Buffer.from(authHeader ?? "");
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}
