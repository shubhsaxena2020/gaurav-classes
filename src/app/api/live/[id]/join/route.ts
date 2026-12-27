import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { requirePerm, scopeOf } from "@/lib/auth";
import { sameOrigin } from "@/lib/same-origin";
import { toActionError } from "@/lib/action";
import { joinMeeting } from "@/server/live-room";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(req)) return new Response(null, { status: 403 });
  const { id } = await params;
  try {
    const user = await requirePerm("live.join");
    const url = await joinMeeting(await getDb(), scopeOf(user), id);
    // Only the verified UUID and a canonical, allowlisted URL reach this page.
    const href = url.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
    return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Joining class</title><p>Attendance recorded. <a id="meeting" rel="noreferrer" href="${href}">Open meeting</a></p>
      <a id="companion" href="/classes/${id}">Class companion</a>
      <script src="/class-companion.js"></script></html>`, {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
    });
  } catch (e) {
    return new Response(toActionError(e).error, { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
}
