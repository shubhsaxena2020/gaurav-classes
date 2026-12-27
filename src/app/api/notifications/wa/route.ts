import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { can } from "@/lib/permissions";
import { UserError } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";
import { safeBack, sameOrigin } from "@/lib/same-origin";
import { markWhatsappSent } from "@/server/notifications";
import { makeScope } from "@/server/scope";
import { SESSION_COOKIE, userFromToken } from "@/server/session-user";

/**
 * Staff tapped "WhatsApp" for one family of one notice. The sent state is recorded first, then the browser is sent to a small page that opens the wa.me link, so a tap
 * both opens WhatsApp and takes the family off the not-yet-informed list. A second tap for the same family goes back with a message instead.
 * Plain form POST (no JavaScript needed); fields `event`, `student`, `back`.
 */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return new NextResponse("Forbidden", { status: 403 });
  const rl = rateLimit(`notif-wa:${req.headers.get("x-forwarded-for") ?? "local"}`, 240, 60_000);
  if (!rl.ok) return new NextResponse("Too many requests", { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } });
  const u = await userFromToken(req.cookies.get(SESSION_COOKIE)?.value);
  const fd = await req.formData();
  const back = safeBack(fd.get("back"), "/notifications");
  if (!u) return NextResponse.redirect(new URL("/login", req.url), 303);
  if (!can(u.role, "notifications.view")) return new NextResponse("Forbidden", { status: 403 });
  try {
    const event = String(fd.get("event") ?? "");
    const student = String(fd.get("student") ?? "");
    await markWhatsappSent(await getDb(), makeScope(u), event, student, (req.headers.get("x-forwarded-for")?.split(",")[0] ?? "unknown").trim(), req.nextUrl.origin);
    // The page's Content-Security-Policy has form-action 'self', which also blocks a redirect from a form POST to another site, so the wa.me
    // link is opened by a same-site page that reads the (now recorded) link and moves on by itself.
    return NextResponse.redirect(new URL(`/notifications/${encodeURIComponent(event)}/open?student=${encodeURIComponent(student)}`, req.url), 303);
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    const to = new URL(back, req.url);
    to.searchParams.set("notice", e.message);
    return NextResponse.redirect(to, 303);
  }
}
