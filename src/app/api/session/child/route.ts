import { NextResponse, type NextRequest } from "next/server";
import { rateLimit } from "@/lib/rate-limit";
import { safeBack, sameOrigin } from "@/lib/same-origin";
import { SESSION_COOKIE, userFromToken } from "@/server/session-user";

/** Remembers which linked child a parent is looking at. It is only a preference: every read re-checks the parent's links. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return new NextResponse("Forbidden", { status: 403 });
  const rl = rateLimit(`child:${req.headers.get("x-forwarded-for") ?? "local"}`, 120, 60_000);
  if (!rl.ok) return new NextResponse("Too many requests", { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } });
  const u = await userFromToken(req.cookies.get(SESSION_COOKIE)?.value);
  const fd = await req.formData();
  const res = NextResponse.redirect(new URL(u ? safeBack(fd.get("back"), "/home") : "/login", req.url), 303);
  const v = String(fd.get("child") ?? "");
  if (u && /^[0-9a-f-]{36}$/i.test(v)) res.cookies.set("gc_child", v, { path: "/", maxAge: 60 * 60 * 24 * 30, sameSite: "lax", httpOnly: true });
  return res;
}
