import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { rateLimit } from "@/lib/rate-limit";
import { safeBack, sameOrigin } from "@/lib/same-origin";
import { bellFeed, dismissAnnouncement, markRead } from "@/server/notifications";
import { SESSION_COOKIE, userFromToken } from "@/server/session-user";

/**
 * Plain forms redirect back. The bell asks for an updated snapshot in the same response.
 * Only the signed-in login's own rows can change: markRead filters on the session's user id, never on anything in the form.
 */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return new NextResponse("Forbidden", { status: 403 });
  const rl = rateLimit(`notif-read:${req.headers.get("x-forwarded-for") ?? "local"}`, 120, 60_000);
  if (!rl.ok) return new NextResponse("Too many requests", { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } });
  const u = await userFromToken(req.cookies.get(SESSION_COOKIE)?.value);
  const fd = await req.formData();
  // Keep the browser's origin even when the server uses a different internal hostname.
  const res = new NextResponse(null, { status: 303, headers: { Location: u ? safeBack(fd.get("back"), "/inbox") : "/login" } });
  const json = req.headers.get("accept") === "application/json";
  if (!u) return json ? new NextResponse(null, { status: 401 }) : res;
  const ids = fd.getAll("id").filter((v): v is string => typeof v === "string");
  const db = await getDb();
  if (fd.get("dismiss") === "1") await dismissAnnouncement(db, u.id, ids[0] ?? "");
  else await markRead(db, u.id, fd.get("all") === "1" ? "all" : ids);
  if (json) return NextResponse.json(await bellFeed(db, u.id), { headers: { "Cache-Control": "private, no-store" } });
  return res;
}
