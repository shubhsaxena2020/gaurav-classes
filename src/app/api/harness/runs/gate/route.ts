import type { NextRequest } from "next/server";
import { setGate } from "@/server/harness/runtime";
import { runtimeDeps } from "@/server/harness/runtime/wiring";
import { guard, isResponse, json, readJson } from "../_lib";

export const dynamic = "force-dynamic";

/** Emergency gate. Super admin only (checked by setGate against freshly loaded authority). Body `{ engaged: boolean, reason: string }`. */
export async function POST(req: NextRequest) {
  const g = await guard(req, "harness-gate", 10);
  if (isResponse(g)) return g;
  const b = await readJson(req);
  // An explicit boolean is required: a lost or mistyped body must never reopen admission by defaulting to "off" (H9-11).
  if (typeof b.engaged !== "boolean") return json({ ok: false, reason: "engaged must be true or false" }, 400);
  const { db, deps } = await runtimeDeps();
  const r = await setGate(db, deps.loader, g.userId, b.engaged, typeof b.reason === "string" ? b.reason : "manual");
  return r.ok ? json(r) : json({ ok: false }, 403);
}
