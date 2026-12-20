/**
 * Durable effects with idempotency receipts (H-06).
 *  - `db` effects: the work and the `committed` receipt share one fenced transaction. Exactly once.
 *  - `external` effects (object storage, a provider, a message): a `started` receipt is committed first, the call is made with the
 *    effect key as provider idempotency key, then the receipt is committed. A crash in between leaves `started`; the next claim runs
 *    `reconcile` (did it happen?) and either adopts the result or, only if provably absent, repeats. No reconcile and no
 *    `idempotentProvider` means the outcome is `unknown` and the run stops for a human, never a blind second effect.
 */
import { sql } from "drizzle-orm";
import { EffectUnknownError } from "./errors";
import { fromJson, rows, toJsonb, type Q, type Tx } from "./db";
import { LIMITS } from "./state";

export type DbEffect<T> = { kind: "db"; key: string; /** Domain permission re-checked on freshly loaded authority inside the effect transaction (H9-07). */ perm?: string; apply: (tx: Tx) => Promise<T> };
export type ExternalEffect<T> = {
  kind: "external";
  key: string;
  perm?: string;
  /** Receives the effect key to use as the provider idempotency key. */
  apply: (idempotencyKey: string) => Promise<T>;
  /** Ask the outside world whether the effect for this key already happened. */
  reconcile?: (idempotencyKey: string) => Promise<{ found: true; result: T } | { found: false }>;
  /** True when the provider itself dedupes on the key, so repeating `apply` is safe without reconciling. */
  idempotentProvider?: boolean;
};
export type EffectSpec<T> = DbEffect<T> | ExternalEffect<T>;

type Receipt = { state: "started" | "committed" | "unknown"; attempts: number; result: unknown };
const receipt = async (tx: Q, runId: string, key: string): Promise<Receipt | null> => {
  const r = await rows<{ state: Receipt["state"]; attempts: number; result: unknown }>(tx, sql`select state, attempts, result from harness_effects where run_id = ${runId} and effect_key = ${key} for update`);
  return r[0] ? { state: r[0].state, attempts: Number(r[0].attempts), result: fromJson(r[0].result) } : null;
};
const roundTrip = <T>(v: T): T => (v === undefined ? (null as T) : (JSON.parse(JSON.stringify(v)) as T));

export type EffectRuntime = {
  /** Runs `fn` in a transaction that first re-checks authority, the gate and the fence. */
  guarded<R>(fn: (tx: Tx) => Promise<R>, perm?: string, fresh?: boolean): Promise<R>;
  runId: string;
  stepIdx: number;
  gen: number;
  maxAttempts?: number;
};

export async function runEffect<T>(rt: EffectRuntime, spec: EffectSpec<T>): Promise<T> {
  const key = spec.key;
  if (key.length < 1 || key.length > 120) throw new Error("effect key must be 1-120 chars");
  if (spec.kind === "db") {
    return rt.guarded(async (tx) => {
      const have = await receipt(tx, rt.runId, key);
      if (have?.state === "committed") return have.result as T;
      const result = roundTrip(await spec.apply(tx));
      await tx.execute(sql`insert into harness_effects (run_id, effect_key, step_idx, state, gen, result) values (${rt.runId}, ${key}, ${rt.stepIdx}, 'committed', ${rt.gen}, ${toJsonb(result)})
        on conflict (run_id, effect_key) do update set state = 'committed', result = excluded.result, gen = excluded.gen, updated_at = now()`);
      return result;
    }, spec.perm, true);
  }

  const max = rt.maxAttempts ?? LIMITS.maxEffectAttempts;
  // 1. intent
  const plan = await rt.guarded(async (tx) => {
    const have = await receipt(tx, rt.runId, key);
    if (!have) {
      await tx.execute(sql`insert into harness_effects (run_id, effect_key, step_idx, state, gen) values (${rt.runId}, ${key}, ${rt.stepIdx}, 'started', ${rt.gen})`);
      return { mode: "fresh" as const };
    }
    if (have.state === "committed") return { mode: "done" as const, result: have.result as T };
    await tx.execute(sql`update harness_effects set attempts = attempts + 1, gen = ${rt.gen}, updated_at = now() where run_id = ${rt.runId} and effect_key = ${key}`);
    return { mode: "recover" as const, attempts: have.attempts + 1 };
  }, spec.perm);
  if (plan.mode === "done") return plan.result;

  const markUnknown = async () => {
    await rt.guarded(async (tx) => {
      await tx.execute(sql`update harness_effects set state = 'unknown', updated_at = now() where run_id = ${rt.runId} and effect_key = ${key}`);
    }, spec.perm);
    throw new EffectUnknownError(key);
  };
  const commit = (result: T) =>
    rt.guarded(async (tx) => {
      await tx.execute(sql`update harness_effects set state = 'committed', result = ${toJsonb(result)}, gen = ${rt.gen}, updated_at = now() where run_id = ${rt.runId} and effect_key = ${key}`);
      return result;
    }, spec.perm);

  // 2. recovery: ask the world before doing anything twice
  if (plan.mode === "recover") {
    if (spec.reconcile) {
      const found = await spec.reconcile(key);
      if (found.found) return commit(roundTrip(found.result));
      if (plan.attempts > max) return markUnknown();
    } else if (!spec.idempotentProvider) {
      return markUnknown();
    } else if (plan.attempts > max) {
      return markUnknown();
    }
  }
  // 3. the effect itself, outside any transaction, then 4. the receipt. Stop, fence and authority are checked again at dispatch: a stop committed after the intent receipt means the call is never made (the receipt stays `started` for reconcile).
  await rt.guarded(async () => undefined, spec.perm, true);
  const result = roundTrip(await spec.apply(key));
  return commit(result);
}
