import { todayIST } from "@/lib/money";
import type { ToolContext } from "../core/tool";
import type { MetricEnv } from "./types";

/** Build the metric environment from a tool context: rights come from the freshly loaded authority, never from the run row. */
export function envFromCtx(ctx: ToolContext): MetricEnv {
  const a = ctx.authority;
  return { db: ctx.db, principal: { userId: a.actorId, role: a.role, active: a.active, branchIds: a.branchIds, all: a.all }, today: todayIST(ctx.now) };
}
