import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { rateLimit } from "@/lib/rate-limit";
import { sameOrigin } from "@/lib/same-origin";
import { removeSubscription } from "@/server/push";
import { SESSION_COOKIE, userFromToken } from "@/server/session-user";

export const runtime = "nodejs";

/** Forget this browser's subscription for the signed-in login (only their own device can be removed). */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return new NextResponse("Forbidden", { status: 403 });
  const rl = rateLimit(`push-unsub:${req.headers.get("x-forwarded-for") ?? "local"}`, 30, 60_000);
  if (!rl.ok) return new NextResponse("Too many requests", { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } });
  const u = await userFromToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!u) return NextResponse.json({ ok: false }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { endpoint?: unknown } | null;
  if (typeof body?.endpoint === "string") await removeSubscription(await getDb(), u.id, body.endpoint);
  return NextResponse.json({ ok: true });
}
