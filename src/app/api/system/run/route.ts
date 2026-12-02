import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { can } from "@/lib/permissions";
import { rateLimit } from "@/lib/rate-limit";
import { sameOrigin } from "@/lib/same-origin";
import { dailyTick } from "@/server/drain";
import { SESSION_COOKIE, userFromToken } from "@/server/session-user";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** The owner's "Run jobs now" button on the System page (plain form POST): the same tick as the cron, run by hand. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return new NextResponse("Forbidden", { status: 403 });
  const u = await userFromToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!u) return NextResponse.redirect(new URL("/login", req.url), 303);
  if (!can(u.role, "system.view")) return new NextResponse("Forbidden", { status: 403 });
  const rl = rateLimit(`system-run:${u.id}`, 10, 60_000);
  if (!rl.ok) return new NextResponse("Too many requests", { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } });
  const r = await dailyTick(await getDb(), { budgetMs: 40_000 });
  const q = new URLSearchParams({ ran: String(r.claimed), failed: String(r.failed + r.retried) });
  return NextResponse.redirect(new URL(`/system?${q}`, req.url), 303);
}
