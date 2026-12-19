/** Web-call accounting. Every provider call is a paid unit: reserve FIRST (against the run budget and the daily cap, WP-02 ledger), then call. */
import type { DB } from "@/db";
import { BudgetExceededError, NotSentError } from "../runtime/errors";
import { reserve, settle } from "../runtime/ledger";
import { LIMITS, type Limits } from "../runtime/state";

export interface WebSpend {
  /** Reserves `units` web calls, runs `call`, settles. Throws BudgetExceededError (before `call`) when a limit would be crossed. */
  paid<T>(units: number, call: () => Promise<T>): Promise<T>;
}

/** Inside a run step: the engine's own `ctx.paid` already reserves against the run budget and the daily cap, fenced. Preferred path. */
export const stepSpend = (ctx: { paid<T>(kind: "web", units: number, call: () => Promise<T>): Promise<T> }): WebSpend => ({ paid: (units, call) => ctx.paid("web", units, call) });

/** Outside the step executor (tools, scripts, tests): same WP-02 ledger rows, in the tool's own transactions. */
export function ledgerSpend(db: DB, at: { runId: string; stepIdx: number; gen: number }, now: () => Date = () => new Date(), limits: Limits = LIMITS): WebSpend {
  return {
    async paid(units, call) {
      const usageId = await db.transaction((tx) => reserve(tx, at.runId, at.stepIdx, at.gen, "web", units, now(), limits));
      try {
        const v = await call();
        await settle(db, at.runId, usageId, "web", units, now(), "ok");
        return v;
      } catch (e) {
        await settle(db, at.runId, usageId, "web", units, now(), "failed", e);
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
