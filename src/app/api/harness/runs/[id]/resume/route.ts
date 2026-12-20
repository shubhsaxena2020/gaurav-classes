import type { NextRequest } from "next/server";
import { resumeRun } from "@/server/harness/runtime";
import { runtimeDeps } from "@/server/harness/runtime/wiring";
import { guard, isResponse, json, readJson } from "../../_lib";

export const dynamic = "force-dynamic";


export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const g = await guard(req, "harness-resume", 120);
  if (isResponse(g)) return g;
  const { id } = await ctx.params;
  const { db, deps } = await runtimeDeps();
  const b = await readJson(req);
  const r = await resumeRun(db, deps, g.userId, id, b.answer);
  return r.ok ? json(r) : json(r, r.reason === "not_found" ? 404 : r.reason === "denied" ? 403 : r.reason === "invalid_answer" ? 400 : 409);
}
