import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { rateLimit } from "@/lib/rate-limit";
import { safeBack, sameOrigin } from "@/lib/same-origin";
import { markRead } from "@/server/notifications";
import { SESSION_COOKIE, userFromToken } from "@/server/session-user";

/**
 * Mark-read as a plain form POST, so it works on the JavaScript-free home screen. Fields: `id` (one or more) or `all=1`, and `back` (same-site path).
 * Only the signed-in login's own rows can change: markRead filters on the session's user id, never on anything in the form.
 */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return new NextResponse("Forbidden", { status: 403 });
  const rl = rateLimit(`notif-read:${req.headers.get("x-forwarded-for") ?? "local"}`, 120, 60_000);
  if (!rl.ok) return new NextResponse("Too many requests", { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } });
  const u = await userFromToken(req.cookies.get(SESSION_COOKIE)?.value);
  const fd = await req.formData();
  const res = NextResponse.redirect(new URL(u ? safeBack(fd.get("back"), "/inbox") : "/login", req.url), 303);
  if (!u) return res;
  const ids = fd.getAll("id").filter((v): v is string => typeof v === "string");
  await markRead(await getDb(), u.id, fd.get("all") === "1" ? "all" : ids);
  return res;
}
