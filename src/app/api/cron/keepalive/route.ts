import { NextResponse } from "next/server";
import { dbMode, getDb } from "@/db";
import { cronAuthorized, runKeepAlive } from "@/server/keepalive";
import { dailyBriefs } from "@/server/ai/agent/brief";
import { watchExams } from "@/server/ai/agent/exam-library/watch";

export const dynamic = "force-dynamic";

/** Daily Vercel Cron job (see vercel.json). Reads the database once and reports the result. */
export async function GET(req: Request) {
  if (!cronAuthorized(req.headers.get("authorization"))) return NextResponse.json({ ok: false }, { status: 401 });
  try {
    const db = await getDb();
    const r = await runKeepAlive(db);
    await dailyBriefs(db);
    // Only notes newer official notices; a failed list must not fail the keep-alive.
    await watchExams(db).catch(() => 0);
    return NextResponse.json({ ok: true, db: dbMode(), branches: r.branches });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
