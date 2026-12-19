import type { NextRequest } from "next/server";
import { launchSkill } from "@/server/harness/workspace/launch";
import { guard, isResponse, json, readJson } from "./_lib";

export const dynamic = "force-dynamic";

/**
 * Start a run from a SKILL: body `{ skillId, values }`. The plan is compiled on the server from the skill catalogue; a plan,
 * step names, mode, budget or purpose sent by the browser is never admitted (H9-01). Nothing runs until the browser asks for a unit (advance).
 */
export async function POST(req: NextRequest) {
  const g = await guard(req, "harness-start", 30);
  if (isResponse(g)) return g;
  const b = await readJson(req);
  if ("plan" in b || "actor" in b || "mode" in b || "budget" in b) return json({ ok: false, reason: "plan_not_admitted", message: "A plan cannot be posted. Start a skill instead." }, 400);
  const r = await launchSkill(g.userId, typeof b.skillId === "string" ? b.skillId : "", b.values && typeof b.values === "object" ? (b.values as Record<string, unknown>) : {});
  return r.ok ? json({ ok: true, runId: r.runId }, 201) : json(r, r.status);
}
