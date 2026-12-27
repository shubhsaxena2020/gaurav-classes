import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { getUser } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { beginGoogle, finishGoogle } from "@/server/live-google";

const path = "/api/live/google";
const cookie = "gc-live-oauth";
export async function GET(req: NextRequest) {
  const user = await getUser();
  if (!user || !can(user.role, "live.host")) return new Response(null, { status: 403 });
  const origin = process.env.LIVE_ORIGIN || req.nextUrl.origin;
  const redirect = new URL(path, origin).href;
  const options = { path, httpOnly: true, secure: redirect.startsWith("https:"), sameSite: "lax" as const };
  const connecting = req.nextUrl.searchParams.get("connect") === "1";
  const setup = can(user.role, "system.view") && (connecting ? req.nextUrl.searchParams.get("setup") === "1" : req.cookies.get("gc-live-setup")?.value === "1");
  const back = new URL(setup ? "/system/live" : "/classes", origin);
  try {
    if (connecting) {
      const flow = beginGoogle(redirect, user.sessionId);
      const response = NextResponse.redirect(flow.url);
      response.cookies.set("gc-live-setup", setup ? "1" : "", { ...options, maxAge: setup ? 600 : 0 });
      response.cookies.set(cookie, flow.cookie, { ...options, maxAge: 600 });
      response.headers.set("Cache-Control", "no-store");
      return response;
    }
    await finishGoogle(await getDb(), user, redirect, req.cookies.get(cookie)?.value ?? "", req.nextUrl.searchParams);
    back.searchParams.set("google", "connected");
  } catch {
    back.searchParams.set("google", "failed");
  }
  const response = NextResponse.redirect(back);
  response.cookies.set("gc-live-setup", "", { ...options, maxAge: 0 });
  response.cookies.set(cookie, "", { ...options, maxAge: 0 });
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("Cache-Control", "no-store");
  return response;
}
