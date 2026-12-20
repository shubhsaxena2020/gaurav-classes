/**
 * Read side of the workspace (WP-09): the caller's own recent runs and the emergency gate. Raw SQL like the runtime; the owner
 * filter is part of the query, so another actor's run is never listed. Events are NOT read here: the browser gets them only from
 * the WP-02 poll endpoint, so there is one event path.
 */
import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import type { Role } from "@/lib/permissions";
import { agentDisabled } from "@/server/ai/agent/llm";
import { rows } from "../runtime/db";
import { canViewRun } from "./access";

export type RunListItem = { runId: string; purpose: string; status: string; stopReason: string | null; lastSeq: number; createdAt: string; advanceable: boolean };
export type GateInfo = { engaged: boolean; reason: string | null };

/**
 * The caller's runs: the latest `limit`, PLUS every run still waiting on them (an approval must never fall off a time-ordered list,
 * H9-21). Runs of a skill the role may no longer use are not listed at all (H9-08).
 */
export async function listRecentRuns(db: DB, actorId: string, role: Role, limit = 12): Promise<RunListItem[]> {
  const lim = Math.max(1, Math.min(50, limit));
  const r = await rows<Record<string, unknown>>(
    db,
    sql`select id, purpose, status, stop_reason, event_seq,
      to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at,
      (status in ('queued','paused') or (status = 'running' and (lease_until is null or lease_until < clock_timestamp()))) as advanceable
    from harness_runs where actor_id = ${actorId}::uuid
      and (status = 'awaiting_input' or id in (select id from harness_runs where actor_id = ${actorId}::uuid order by created_at desc limit ${lim}))
    order by created_at desc limit 60`,
  );
  return r
    .filter((x) => canViewRun(x.purpose as string, { role }))
    .map((x) => ({ runId: x.id as string, purpose: x.purpose as string, status: x.status as string, stopReason: (x.stop_reason as string | null) ?? null, lastSeq: Number(x.event_seq), createdAt: x.created_at as string, advanceable: x.advanceable === true }));
}

export async function readGate(db: DB): Promise<GateInfo> {
  const r = await rows<{ engaged: boolean; reason: string | null }>(db, sql`select engaged, reason from harness_gate where id = 1`);
  // The coarse operator switch counts as the stop too (same rule as the runtime gate).
  if (agentDisabled()) return { engaged: true, reason: "The AI assistant has been switched off by the administrator." };
  return { engaged: r[0]?.engaged === true, reason: r[0]?.reason ?? null };
}
