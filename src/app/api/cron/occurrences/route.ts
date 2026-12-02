import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { addDays, todayIST } from "@/lib/money";
import { dailyTick } from "@/server/drain";
import { cronAuthorized, cronAuthorizedStrict } from "@/server/keepalive";
import { ensureOccurrences } from "@/server/occurrences";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Daily Vercel Cron job (see vercel.json): materialises the next four weeks of classes. Safe to run twice (the generator is idempotent).
 * It also runs the daily job tick (retention, and any push retries still waiting), so Hobby's small cron allowance needs no third entry.
 */
export async function GET(req: Request) {
  if (!cronAuthorized(req.headers.get("authorization"))) return NextResponse.json({ ok: false }, { status: 401 });
  try {
    const from = todayIST();
    const db = await getDb();
    await ensureOccurrences(db, { from, to: addDays(from, 28) });
    // Failures here must not fail the class generation above; the next kick or tick retries.
    const jobs = cronAuthorizedStrict(req.headers.get("authorization")) ? await dailyTick(db, { budgetMs: 30_000 }).catch(() => null) : null;
    return NextResponse.json({ ok: true, from, to: addDays(from, 28), jobs });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
