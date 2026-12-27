import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { getUser, scopeOf } from "@/lib/auth";
import { AuthzError, UserError } from "@/lib/errors";
import { command } from "@/lib/live";
import { rateLimit } from "@/lib/rate-limit";
import { sameOrigin } from "@/lib/same-origin";
import { RunningClass } from "@/server/live-classes";
import { roomCommand } from "@/server/live-room";
import { kickDrain } from "@/server/kick";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(req) || !req.headers.get("content-type")?.startsWith("application/json")) return new Response(null, { status: 403 });
  const user = await getUser();
  if (!user) return new Response(null, { status: 401 });
  const input = command.safeParse(await req.json().catch(() => null));
  if (!input.success) return Response.json({ error: "Check the message or drawing and try again." }, { status: 400 });
  const { type } = input.data;
  const limit = type === "chat" ? 20 : type === "poll" || type === "vote" ? 12 : type === "stroke" ? 600 : 150;
  const rate = rateLimit("live:" + type + ":" + user.id, limit, 60000);
  if (!rate.ok) return Response.json({ error: "Slow down and try again shortly." }, { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } });
  try {
    const result = await roomCommand(await getDb(), scopeOf(user), (await params).id, input.data);
    if (type === "start" || (type === "sync" && result?.changed)) kickDrain();
    return Response.json(result ?? {});
  } catch (e) {
    if (e instanceof RunningClass) return Response.json({ error: e.message, roomId: e.roomId }, { status: 409 });
    if (e instanceof AuthzError || e instanceof UserError) return Response.json({ error: e.message }, { status: e instanceof AuthzError ? 403 : 400 });
    throw e;
  }
}
