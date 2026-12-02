import { NextResponse } from "next/server";
import { dbMode, getDb } from "@/db";
import { cronAuthorized, runKeepAlive } from "@/server/keepalive";

export const dynamic = "force-dynamic";

/** Daily Vercel Cron job (see vercel.json). Reads the database once and reports the result. */
export async function GET(req: Request) {
  if (!cronAuthorized(req.headers.get("authorization"))) return NextResponse.json({ ok: false }, { status: 401 });
  try {
    const r = await runKeepAlive(await getDb());
    return NextResponse.json({ ok: true, db: dbMode(), branches: r.branches });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
