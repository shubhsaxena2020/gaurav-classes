import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { getUser, scopeOf } from "@/lib/auth";
import { AuthzError, UserError } from "@/lib/errors";
import { command } from "@/lib/live";
import { rateLimit } from "@/lib/rate-limit";
import { sameOrigin } from "@/lib/same-origin";
import { connectRoom } from "@/server/live-changes";
import { roomFor, RunningClass } from "@/server/live-classes";
import { roomCommand } from "@/server/live-room";
import { kickDrain } from "@/server/kick";
import { studentUpdate } from "@/server/live-wait";

export const maxDuration = 155;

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
    if (input.data.type === "recreate") {
      const db = await getDb(), scope = scopeOf(user);
      await connectRoom(db, scope, await roomFor(db, scope, (await params).id));
      return Response.json({ ok: true });
    }
    if (input.data.type === "sync" && input.data.version !== undefined && user.role === "student") {
      const result = await studentUpdate(await getDb(), scopeOf(user), (await params).id, input.data, req.signal);
      if (result?.changed) kickDrain();
      return Response.json(result);
    }
    const result = await roomCommand(await getDb(), scopeOf(user), (await params).id, input.data);
    if (type === "start" || (type === "sync" && result?.changed)) kickDrain();
    return Response.json(result ?? {});
  } catch (e) {
    if (req.signal.aborted) return new Response(null, { status: 204 });
    if (e instanceof UserError && e.message === "Reconnect to the class first.") return Response.json({ retry: true }, { status: 503 });
    if (e instanceof RunningClass) return Response.json({ error: e.message, roomId: e.roomId }, { status: 409 });
    if (e instanceof AuthzError || e instanceof UserError) return Response.json({ error: e.message }, { status: e instanceof AuthzError ? 403 : 400 });
    throw e;
  }
}
