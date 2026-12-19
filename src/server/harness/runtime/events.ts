import { sql } from "drizzle-orm";
import { HarnessEventSchema } from "../core/contract";
import { rows, toJsonb, type Q } from "./db";

/** Append one event. Runs inside the caller's transaction, so the sequence is allocated on commit with the state change it describes. */
export async function emit(q: Q, runId: string, type: string, data: unknown): Promise<number> {
  const bumped = await rows<{ event_seq: number }>(q, sql`update harness_runs set event_seq = event_seq + 1, updated_at = now() where id = ${runId} returning event_seq`);
  if (!bumped.length) throw new Error("emit: unknown run");
  const seq = Number(bumped[0].event_seq);
  // The shared envelope (contract v0) is the only shape allowed in; a bad event is a programming error and aborts the transaction.
  HarnessEventSchema.parse({ v: 1, runId, seq, at: new Date().toISOString(), type, data });
  await q.execute(sql`insert into harness_events (run_id, seq, type, data) values (${runId}, ${seq}, ${type}, ${toJsonb(data)})`);
  return seq;
}

export function terminalEvent(status: string, reason: string): { type: string; data: unknown } {
  if (status === "completed") return { type: "run.completed", data: { summary: reason.slice(0, 500) } };
  if (status === "cancelled") return { type: "run.cancelled", data: {} };
  return { type: "run.failed", data: { code: (status === "failed" ? reason : status).slice(0, 40), message: `Run stopped: ${status} (${reason})`.slice(0, 500) } };
}
