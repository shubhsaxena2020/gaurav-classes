import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { AuthzError, UserError } from "./errors";
import { rateLimit } from "./rate-limit";
import { safeBack, sameOrigin } from "./same-origin";
import { SESSION_COOKIE, userFromToken, type SessionUser } from "@/server/session-user";

/**
 * Plain-form POST endpoints for requests (phase H). The student and parent screens must work with no JavaScript, so every action is an HTML form that
 * posts here and is answered with a 303 back to a same-site page carrying `notice` or `error` in the query string (shown by that page, escaped).
 * Same-origin check, rate limit, session check and the permission all happen here; the rules themselves are in src/server/requests.ts.
 */
export type RouteResult = { notice: string; back?: string };

const withMessage = (path: string, key: "notice" | "error", msg: string) => {
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}${key}=${encodeURIComponent(msg.slice(0, 240))}`;
};

export const clientIpOf = (req: NextRequest) => (req.headers.get("x-forwarded-for")?.split(",")[0] ?? "unknown").trim();

export async function handleRequestForm(req: NextRequest, fallback: string, run: (user: SessionUser, fd: FormData, db: Awaited<ReturnType<typeof getDb>>) => Promise<RouteResult>) {
  if (!sameOrigin(req)) return new NextResponse("Forbidden", { status: 403 });
  const rl = rateLimit(`requests-form:${req.headers.get("x-forwarded-for") ?? "local"}`, 60, 60_000);
  if (!rl.ok) return new NextResponse("Too many requests", { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } });
  const user = await userFromToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!user) return NextResponse.redirect(new URL("/login", req.url), 303);
  const fd = await req.formData();
  const back = safeBack(fd.get("back"), fallback);
  const go = (path: string) => NextResponse.redirect(new URL(path, req.url), 303);
  try {
    const out = await run(user, fd, await getDb());
    return go(withMessage(out.back ?? back, "notice", out.notice));
  } catch (e) {
    if (e instanceof UserError || e instanceof AuthzError) return go(withMessage(back, "error", e.message));
    console.error("request form failed:", (e as Error)?.name ?? "unknown");
    return go(withMessage(back, "error", "Something went wrong. Please try again."));
  }
}

/** A string field of a form (empty when missing); the rules module validates and trims it. */
export const field = (fd: FormData, name: string) => {
  const v = fd.get(name);
  return typeof v === "string" ? v : "";
};
