import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { harnessEnabled } from "@/server/harness/core/enabled";
import { dbAuthorityLoader } from "@/server/harness/runtime/authority";
import { runDueSchedules, scheduleDeps } from "@/server/harness/schedule/service";
import { cronAuthorized } from "@/server/keepalive";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The harness tick: fires due scheduled tasks and drives the ones already started. Authenticated like every cron route (fails closed when CRON_SECRET
 * is unset on a deployed server). It is NOT in vercel.json: Hobby allows daily crons only and the daily jobs tick already calls the same code. An
 * external pinger (docs/harness/11-external-tick-runbook.md) may call it more often. Safe to call repeatedly: a slot fires once. Dormant (does
 * nothing) unless HARNESS_ENABLED=1.
 */
export async function GET(req: Request) {
  if (!cronAuthorized(req.headers.get("authorization"))) return NextResponse.json({ ok: false }, { status: 401 });
  if (!harnessEnabled()) return NextResponse.json({ ok: true, enabled: false });
  try {
    const db = await getDb();
    const r = await runDueSchedules(db, scheduleDeps(dbAuthorityLoader(db)), { budgetMs: 40_000 });
    return NextResponse.json({ ok: true, ...r });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
