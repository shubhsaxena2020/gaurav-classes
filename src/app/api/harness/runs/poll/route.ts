import type { NextRequest } from "next/server";
import { pollRuns } from "@/server/harness/runtime";
import { runtimeDeps } from "@/server/harness/runtime/wiring";
import { canViewRun } from "@/server/harness/workspace/access";
import { guard, isResponse, json, readJson } from "../_lib";

export const dynamic = "force-dynamic";

/** One poller per browser: body `{ cursors: [{runId, afterSeq}], idleStreak }`. Replies with events after each cursor and `pollAfterMs` (null = stop polling). */
export async function POST(req: NextRequest) {
  const g = await guard(req, "harness-poll", 60);
  if (isResponse(g)) return g;
  const b = await readJson(req);
  const cursors = Array.isArray(b.cursors) ? b.cursors.filter((c): c is { runId: string; afterSeq: number } => !!c && typeof c.runId === "string").map((c) => ({ runId: c.runId, afterSeq: Number(c.afterSeq) || 0 })) : [];
  const { db, deps } = await runtimeDeps();
  const r = await pollRuns(db, deps.loader, g.userId, cursors, { idleStreak: Number(b.idleStreak) || 0, canView: canViewRun });
  return r.ok ? json(r) : json({ ok: false }, 403);
}
