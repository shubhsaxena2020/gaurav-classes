/**
 * Model routing (plan 2.3): a pure function of (task, budget left, attempt). No I/O; env is read only by `resolveModelName`.
 * Escalation rule: a failed flash attempt escalates to pro exactly once; after that the step fails visibly.
 */
import { harnessConfig, type HarnessConfig, type RouteTask } from "../core/config";
import type { ModelTier } from "../core/ids";

export type RouteBudget = {
  /** Pro calls still allowed for this step (config.limits.maxProCallsPerStep minus used). */
  proCallsLeft: number;
};
export type RouteDecision =
  | { tier: "flash" | "pro" | "code"; escalated: boolean; reason: string }
  | { tier: "stop"; escalated: boolean; reason: string };

/**
 * @param attempt 0 for the first try of this task; 1 after one failure (timeout, 5xx, repair failure); and so on.
 */
export function route(task: RouteTask | (string & {}), budget: RouteBudget, attempt = 0, cfg: HarnessConfig = harnessConfig): RouteDecision {
  const base: ModelTier | undefined = cfg.routing[task];
  if (!base) return { tier: "stop", escalated: false, reason: `unknown task "${task}"` };
  if (!Number.isInteger(attempt) || attempt < 0) return { tier: "stop", escalated: false, reason: "invalid attempt" };
  if (base === "code") return attempt === 0 ? { tier: "code", escalated: false, reason: "deterministic evaluator" } : { tier: "stop", escalated: false, reason: "code evaluator failed" };

  const proOk = budget.proCallsLeft > 0;
  if (base === "pro") {
    if (!proOk) return { tier: "stop", escalated: false, reason: "pro budget exhausted" };
    // pro tasks get the same single retry on pro (modelRetries), never a downgrade to flash.
    return attempt <= cfg.limits.modelRetries ? { tier: "pro", escalated: false, reason: attempt ? "retry on pro" : "task routed to pro" } : { tier: "stop", escalated: false, reason: "retries exhausted" };
  }
  // base is flash: first try flash, one retry on flash, then one escalation to pro, then stop.
  const flashTries = 1 + cfg.limits.modelRetries;
  if (attempt < flashTries) return { tier: "flash", escalated: false, reason: attempt ? "retry on flash" : "task routed to flash" };
  if (attempt === flashTries && proOk) return { tier: "pro", escalated: true, reason: "escalated after flash failed" };
  return { tier: "stop", escalated: attempt > flashTries, reason: proOk ? "escalation already used" : "pro budget exhausted" };
}

/** Gateway model name for a tier. Same key for both; env overrides the config default. */
export function resolveModelName(tier: "flash" | "pro", env: Record<string, string | undefined> = process.env, cfg: HarnessConfig = harnessConfig): string {
  const m = cfg.models[tier];
  return env[m.envVar]?.trim() || m.default;
}
