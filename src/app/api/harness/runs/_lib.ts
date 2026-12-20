import { NextResponse, type NextRequest } from "next/server";
import { rateLimit } from "@/lib/rate-limit";
import { harnessEnabled } from "@/server/harness/core/enabled";
import { sameOrigin } from "@/lib/same-origin";
import { SESSION_COOKIE, userFromToken } from "@/server/session-user";

/** Common gate for every run route: same-origin, rate limit, signed-in session. Authority itself is re-loaded by the engine on each call. */
export async function guard(req: NextRequest, bucket: string, limit = 120): Promise<{ userId: string } | NextResponse> {
  // Dormant unless HARNESS_ENABLED=1: before the origin, rate-limit, session or any database work, so a disabled deployment does no harness work at all.
  if (!harnessEnabled()) return new NextResponse("Not found", { status: 404, headers: { "Cache-Control": "private, no-store" } });
  if (!sameOrigin(req)) return new NextResponse("Forbidden", { status: 403, headers: { "Cache-Control": "private, no-store" } });
  const rl = rateLimit(`${bucket}:${req.headers.get("x-forwarded-for") ?? "local"}`, limit, 60_000);
  if (!rl.ok) return new NextResponse("Too many requests", { status: 429, headers: { "Retry-After": String(rl.retryAfterSec), "Cache-Control": "private, no-store" } });
  const u = await userFromToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!u) return new NextResponse("Unauthorized", { status: 401, headers: { "Cache-Control": "private, no-store" } });
  return { userId: u.id };
}
export const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
export const isResponse = (v: unknown): v is NextResponse => v instanceof NextResponse;
export const readJson = async (req: NextRequest): Promise<Record<string, unknown>> => {
  try {
    const b = await req.json();
    return b && typeof b === "object" ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};
