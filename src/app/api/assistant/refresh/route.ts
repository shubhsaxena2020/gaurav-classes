import type { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { getDb } from "@/db";
import { AuthzError, toActionError } from "@/lib/action";
import { requirePerm, scopeOf } from "@/lib/auth";
import { CHILD_COOKIE } from "@/lib/family";
import { RateLimitError } from "@/lib/rate-limit";
import { sameOrigin } from "@/lib/same-origin";
import { aiScope, assertAiSwitches } from "@/server/ai/agent/call";
import { refreshReport, refreshSource } from "@/server/ai/agent/reports";

export async function POST(req: NextRequest) {
  if (!sameOrigin(req) || !req.headers.get("content-type")?.startsWith("application/json")) return new Response(null, { status: 403 });
  try {
    const u = await requirePerm("assistant.use");
    const { source } = z.strictObject({ source: refreshSource }).parse(await req.json().catch(() => null));
    const db = await getDb();
    const scope = await aiScope(db, scopeOf(u), "assistant");
    await assertAiSwitches(db, scope, "assistant");
    const child = (await cookies()).get(CHILD_COOKIE)?.value;
    const card = await refreshReport({ db, scope, child, ip: "", now: new Date() }, source);
    return Response.json({ card }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    return Response.json({ error: toActionError(e).error }, { status: e instanceof RateLimitError ? 429 : e instanceof AuthzError ? 403 : 400 });
  }
}
