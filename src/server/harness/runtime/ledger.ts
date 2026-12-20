/** Cost ledger: a RESERVATION precedes every paid call. Both the per-run budget and the per-day global cap are conditional UPDATEs, so N parallel callers cannot all pass. */
import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import { BudgetExceededError, NotSentError } from "./errors";
import { rows, type Q } from "./db";
import { istDay, LIMITS, type Limits } from "./state";

export type PaidKind = "model" | "pro" | "web";
const COL: Record<PaidKind, string> = { model: "model_left", pro: "pro_left", web: "web_left" };

/** Reserve inside the caller's fenced transaction. Throws BudgetExceededError (rolling the whole transaction back) when either limit would be crossed. */
export async function reserve(tx: Q, runId: string, stepIdx: number, gen: number, kind: PaidKind, units: number, now: Date, limits: Limits = LIMITS): Promise<number> {
  if (!Number.isInteger(units) || units < 1) throw new BudgetExceededError(["units"]);
  const col = sql.raw(COL[kind]);
  const run = await rows(tx, sql`update harness_runs set ${col} = ${col} - ${units}, updated_at = now() where id = ${runId} and ${col} >= ${units} returning id`);
  if (!run.length) throw new BudgetExceededError([`run.${kind}`]);
  const scope = `day:${istDay(now)}:${kind}`;
  await tx.execute(sql`insert into harness_budgets (scope, cap, used) values (${scope}, ${limits.dailyCaps[kind]}, 0) on conflict (scope) do nothing`);
  const day = await rows(tx, sql`update harness_budgets set used = used + ${units} where scope = ${scope} and used + ${units} <= cap returning scope`);
  if (!day.length) throw new BudgetExceededError([`day.${kind}`]);
  const u = await rows<{ id: string | number }>(tx, sql`insert into harness_usage (run_id, step_idx, kind, units, state, gen, day) values (${runId}, ${stepIdx}, ${kind}, ${units}, 'reserved', ${gen}, ${istDay(now)}) returning id`);
  return Number(u[0].id);
}

/** After the call: settled when it ran, released (refunded) only when it provably never left, otherwise `unknown` and still counted as billed (H-06). */
export async function settle(db: DB, runId: string, usageId: number, kind: PaidKind, units: number, now: Date, outcome: "ok" | "failed", err?: unknown): Promise<void> {
  if (outcome === "failed" && err instanceof NotSentError) {
    await db.transaction(async (tx) => {
      // Same order as claim (run, then usage). A reservation a takeover already swept to 'unknown' is still provably unsent here, so it is refunded too.
      await tx.execute(sql`select 1 from harness_runs where id = ${runId} for update`);
      const done = await rows<{ day: string | null }>(tx, sql`update harness_usage set state = 'released', settled_at = now() where id = ${usageId} and state in ('reserved', 'unknown') returning day`);
      if (!done.length) return;
      const col = sql.raw(COL[kind]);
      await tx.execute(sql`update harness_runs set ${col} = ${col} + ${units} where id = ${runId}`);
      await tx.execute(sql`update harness_budgets set used = greatest(0, used - ${units}) where scope = ${`day:${done[0].day ?? istDay(now)}:${kind}`}`);
    });
    return;
  }
  await db.execute(sql`update harness_usage set state = ${outcome === "ok" ? "settled" : "unknown"}, settled_at = now() where id = ${usageId} and state = 'reserved'`);
}

/** A crash leaves `reserved` rows from an older generation: nothing proves the call did not happen, so they become `unknown` (counted). */
export async function sweepStaleReservations(tx: Q, runId: string, currentGen: number): Promise<number> {
  const r = await rows(tx, sql`update harness_usage set state = 'unknown', settled_at = now() where run_id = ${runId} and state = 'reserved' and gen < ${currentGen} returning id`);
  return r.length;
}
