/**
 * Read side of the workspace (WP-09): the caller's own recent runs and the emergency gate. Raw SQL like the runtime; the owner
 * filter is part of the query, so another actor's run is never listed. Events are NOT read here: the browser gets them only from
 * the WP-02 poll endpoint, so there is one event path.
 */
import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import { rows } from "../runtime/db";

export type RunListItem = { runId: string; purpose: string; status: string; stopReason: string | null; lastSeq: number; createdAt: string; advanceable: boolean };
export type GateInfo = { engaged: boolean; reason: string | null };

export async function listRecentRuns(db: DB, actorId: string, limit = 12): Promise<RunListItem[]> {
  const r = await rows<Record<string, unknown>>(
    db,
    sql`select id, purpose, status, stop_reason, event_seq,
      to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at,
      (status in ('queued','paused') or (status = 'running' and (lease_until is null or lease_until < clock_timestamp()))) as advanceable
    from harness_runs where actor_id = ${actorId}::uuid order by created_at desc limit ${Math.max(1, Math.min(50, limit))}`,
  );
  return r.map((x) => ({ runId: x.id as string, purpose: x.purpose as string, status: x.status as string, stopReason: (x.stop_reason as string | null) ?? null, lastSeq: Number(x.event_seq), createdAt: x.created_at as string, advanceable: x.advanceable === true }));
}

export async function readGate(db: DB): Promise<GateInfo> {
  const r = await rows<{ engaged: boolean; reason: string | null }>(db, sql`select engaged, reason from harness_gate where id = 1`);
  return { engaged: r[0]?.engaged === true, reason: r[0]?.reason ?? null };
}
