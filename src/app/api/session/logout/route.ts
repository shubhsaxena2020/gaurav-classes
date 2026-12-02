import { NextResponse, type NextRequest } from "next/server";
import { sameOrigin } from "@/lib/same-origin";
import { SESSION_COOKIE, revokeSession, userFromToken } from "@/server/session-user";

/** Sign-out for the plain (no-JavaScript) home page. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return new NextResponse("Forbidden", { status: 403 });
  const u = await userFromToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (u) await revokeSession(u);
  const res = NextResponse.redirect(new URL("/login", req.url), 303);
  res.cookies.delete(SESSION_COOKIE);
  res.cookies.delete("gc_branch");
  return res;
}
