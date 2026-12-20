/** Emergency gate (kill switch). Engaging it stops in-flight runs at their next fenced write and refuses every new start, claim and resume. */
import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import type { AuthorityLoader } from "../core/contract";
import { agentDisabled } from "@/server/ai/agent/llm";
import { authorise } from "./authority";
import { rows, TERMINAL_SQL, type Q } from "./db";
import { emit, terminalEvent } from "./events";

export async function gateEngaged(q: Q, lock = false): Promise<boolean> {
  // The coarse operator switch (AI_AGENT_DISABLED) stops harness work exactly like the DB gate: start, claim, step, effect, resume. Cancel stays available.
  if (agentDisabled()) return true;
  const r = await rows<{ engaged: boolean }>(q, sql`select engaged from harness_gate where id = 1 ${lock ? sql`for share` : sql``}`);
  return r[0]?.engaged === true;
}

/** Only an active super admin may flip the gate. */
export async function setGate(db: DB, loader: AuthorityLoader, actorId: string, engaged: boolean, reason: string): Promise<{ ok: true; killed: number } | { ok: false; denied: true }> {
  const a = await authorise(loader, actorId, "assistant.use");
  if (!a || a.role !== "super_admin") return { ok: false, denied: true };
  return db.transaction(async (tx) => {
    await tx.execute(sql`update harness_gate set engaged = ${engaged}, reason = ${reason.slice(0, 200)}, set_by = ${actorId}::uuid, set_at = now() where id = 1`);
    let killed = 0;
    if (engaged) {
      const live = await rows<{ id: string }>(tx, sql`update harness_runs set status = 'killed', stop_reason = 'kill_switch', lease_owner = null, lease_until = null, pending = null, finished_at = now(), updated_at = now() where status not in (${TERMINAL_SQL}) returning id`);
      for (const r of live) {
        const e = terminalEvent("killed", "kill_switch");
        await emit(tx, r.id, e.type, e.data);
      }
      killed = live.length;
    }
    return { ok: true as const, killed };
  });
}
