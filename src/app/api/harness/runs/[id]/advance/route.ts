import type { NextRequest } from "next/server";
import { advance } from "@/server/harness/runtime";
import { runtimeDeps } from "@/server/harness/runtime/wiring";
import { guard, isResponse, json } from "../../_lib";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const g = await guard(req, "harness-advance", 120);
  if (isResponse(g)) return g;
  const { id } = await ctx.params;
  const { db, deps } = await runtimeDeps();
  const r = await advance(db, deps, g.userId, id);
  return r.ok ? json(r) : json(r, r.reason === "not_found" ? 404 : 409);
}
