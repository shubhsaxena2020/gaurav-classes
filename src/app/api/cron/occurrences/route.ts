import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { addDays, todayIST } from "@/lib/money";
import { cronAuthorized } from "@/server/keepalive";
import { ensureOccurrences } from "@/server/occurrences";

export const dynamic = "force-dynamic";

/** Daily Vercel Cron job (see vercel.json): materialises the next four weeks of classes. Safe to run twice (the generator is idempotent). */
export async function GET(req: Request) {
  if (!cronAuthorized(req.headers.get("authorization"))) return NextResponse.json({ ok: false }, { status: 401 });
  try {
    const from = todayIST();
    await ensureOccurrences(await getDb(), { from, to: addDays(from, 28) });
    return NextResponse.json({ ok: true, from, to: addDays(from, 28) });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
