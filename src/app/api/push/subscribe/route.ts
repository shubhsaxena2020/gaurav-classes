import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { UserError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { rateLimit } from "@/lib/rate-limit";
import { sameOrigin } from "@/lib/same-origin";
import { pushEnabled, saveSubscription } from "@/server/push";
import { SESSION_COOKIE, userFromToken } from "@/server/session-user";

export const runtime = "nodejs";

/** The opt-in page posts the browser's push subscription (JSON). Only a signed-in teacher, student or parent, and only when push is configured. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return new NextResponse("Forbidden", { status: 403 });
  if (!pushEnabled()) return NextResponse.json({ ok: false, error: "Alerts are not switched on." }, { status: 404 });
  const rl = rateLimit(`push-sub:${req.headers.get("x-forwarded-for") ?? "local"}`, 30, 60_000);
  if (!rl.ok) return new NextResponse("Too many requests", { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } });
  const u = await userFromToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!u) return NextResponse.json({ ok: false }, { status: 401 });
  if (!can(u.role, "inbox.view")) return NextResponse.json({ ok: false }, { status: 403 });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Bad request." }, { status: 400 });
  }
  try {
    await saveSubscription(await getDb(), u.id, (body ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }, req.headers.get("user-agent") ?? "");
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof UserError) return NextResponse.json({ ok: false, error: e.message }, { status: 400 });
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
