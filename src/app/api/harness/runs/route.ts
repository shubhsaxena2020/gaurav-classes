import type { NextRequest } from "next/server";
import { startRun } from "@/server/harness/runtime";
import { runtimeDeps } from "@/server/harness/runtime/wiring";
import { guard, isResponse, json, readJson } from "./_lib";

export const dynamic = "force-dynamic";

/** Start a run. Body: `{ actor: {purpose, inputRefs}, mode?, plan: [...], budget? }`. Nothing runs until the browser asks for a unit (advance). */
export async function POST(req: NextRequest) {
  const g = await guard(req, "harness-start", 30);
  if (isResponse(g)) return g;
  const { db, deps } = await runtimeDeps();
  const r = await startRun(db, deps, g.userId, (await readJson(req)) as Parameters<typeof startRun>[3]);
  return r.ok ? json(r, 201) : json(r, r.reason === "denied" ? 403 : r.reason === "invalid" ? 400 : 409);
}
