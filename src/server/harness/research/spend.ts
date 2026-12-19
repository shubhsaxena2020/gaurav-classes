/** Web-call accounting. Every provider call is a paid unit: reserve FIRST (against the run budget and the daily cap, WP-02 ledger), then call. */
import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import { BudgetExceededError, FencedError, NotSentError } from "../runtime/errors";
import { reserve, settle } from "../runtime/ledger";
import { rows } from "../runtime/db";
import { LIMITS, type Limits } from "../runtime/state";

export interface WebSpend {
  /** Reserves `units` calls, runs `call`, settles. Throws BudgetExceededError (before `call`) when a limit would be crossed. */
  paid<T>(units: number, call: () => Promise<T>): Promise<T>;
}

/** Inside a run step: the engine's own `ctx.paid` already reserves against the run budget and the daily cap, fenced. Preferred path. */
export const stepSpend = (ctx: { paid<T>(kind: "web", units: number, call: () => Promise<T>): Promise<T> }): WebSpend => ({ paid: (units, call) => ctx.paid("web", units, call) });
/** Same, for the reader's model call (counts against model_left and the daily model cap). */
export const stepModelSpend = (ctx: { paid<T>(kind: "model", units: number, call: () => Promise<T>): Promise<T> }): WebSpend => ({ paid: (units, call) => ctx.paid("model", units, call) });

/**
 * Outside the step executor (tools, scripts, tests): same WP-02 ledger rows. The reservation is FENCED: it locks the run row and
 * refuses unless the run is still `running` at the generation this worker holds (H4-08). The settle uses the reservation-time clock, so
 * a refund near IST midnight returns to the bucket that was charged (H4-09).
 */
export function ledgerSpend(db: DB, at: { runId: string; stepIdx: number; gen: number }, now: () => Date = () => new Date(), limits: Limits = LIMITS, kind: "web" | "model" = "web"): WebSpend {
  return {
    async paid(units, call) {
      const reservedAt = now();
      const usageId = await db.transaction(async (tx) => {
        const r = await rows<{ generation: number; status: string }>(tx, sql`select generation, status from harness_runs where id = ${at.runId} for update`);
        if (!r[0] || Number(r[0].generation) !== at.gen || r[0].status !== "running") throw new FencedError(r[0]?.status ?? "missing");
        return reserve(tx, at.runId, at.stepIdx, at.gen, kind, units, reservedAt, limits);
      });
      try {
        const v = await call();
        await settle(db, at.runId, usageId, kind, units, reservedAt, "ok");
        return v;
      } catch (e) {
        await settle(db, at.runId, usageId, kind, units, reservedAt, "failed", e);
        throw e;
      }
    },
  };
}

/** In-memory ledger with the same refusal semantics, for unit tests and the opt-in live smoke test (hard cap on real calls). */
export function memorySpend(cap: number): WebSpend & { used: number; calls: number } {
  const s = {
    used: 0,
    calls: 0,
    async paid<T>(units: number, call: () => Promise<T>): Promise<T> {
      if (!Number.isInteger(units) || units < 1 || s.used + units > cap) throw new BudgetExceededError(["run.web"]);
      s.used += units;
      s.calls += 1;
      try {
        return await call();
      } catch (e) {
        if (e instanceof NotSentError) s.used -= units;
        throw e;
      }
    },
  };
  return s;
}
