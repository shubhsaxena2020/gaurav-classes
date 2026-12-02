import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { dailyTick } from "@/server/drain";
import { cronAuthorizedStrict } from "@/server/keepalive";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The job drain: makes sure today's retention job exists, then runs due jobs (push deliveries, retries, purges) until the time budget is used.
 * Safe to call as often as you like, by Vercel Cron (daily; the occurrences cron also calls it), an external free pinger or by hand with the
 * Authorization header: two calls at once never run the same job, and a finished job never runs again.
 */
export async function GET(req: Request) {
  if (!cronAuthorizedStrict(req.headers.get("authorization"))) return NextResponse.json({ ok: false }, { status: 401 });
  try {
    const r = await dailyTick(await getDb(), { budgetMs: 40_000 });
    return NextResponse.json({ ok: true, ...r });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
