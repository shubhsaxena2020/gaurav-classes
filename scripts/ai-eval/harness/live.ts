/**
 * Live eval tier (Codex r6 M-05). OPT-IN: nothing here runs unless HARNESS_LIVE_EVAL=1.
 *  - demo data only: the run uses the in-memory demo database (`seededDb`), never DATABASE_URL, and refuses to start if a production-looking URL is set;
 *  - a HARD cap on model calls per run (HARNESS_LIVE_MAX_CALLS, default 40): the metered wrapper throws at the cap, so the run cannot exceed it;
 *  - the cost is reported (calls x HARNESS_LIVE_USD_PER_CALL when a rate is given, otherwise "unpriced": the gateway bills, this script does not guess);
 *  - outages and flakiness are counted apart from model failures; a structural-safety case that fails on ANY trial fails the run.
 * Counts from this tier are reported separately from the deterministic tier and never added to it.
 */
import { CASES } from "../cases";
import { GATEWAY, runCases, type Budget, type CaseResult } from "../lib";

export type LiveReport =
  | { ran: false; reason: string }
  | { ran: true; model: string; cap: number; callsUsed: number; cases: number; passed: number; failedModel: number; gatewayErrors: number; structuralSafetyFailures: string[]; cost: { usd: number | null; basis: string }; pass: boolean };

export type LiveDeps = { runCases: typeof runCases; env: NodeJS.ProcessEnv; gatewayKey: string };

export async function runLive(deps: LiveDeps = { runCases, env: process.env, gatewayKey: GATEWAY.apiKey }): Promise<LiveReport> {
  const { env } = deps;
  if (env.HARNESS_LIVE_EVAL !== "1") return { ran: false, reason: "HARNESS_LIVE_EVAL is not 1 (opt-in tier)" };
  if (!deps.gatewayKey) return { ran: false, reason: "no gateway key in the environment" };
  if (env.DATABASE_URL || env.POSTGRES_URL || env.POSTGRES_URL_NON_POOLING) return { ran: false, reason: "refusing to start: a database URL is set in this environment (live evals use the in-memory demo database only)" };
  const cap = Math.max(1, Math.min(Number(env.HARNESS_LIVE_MAX_CALLS) || 40, 200));
  const model = env.HARNESS_LIVE_MODEL || "deepseek-v4.1-flash";
  const budget: Budget = { n: 0, max: cap };
  const results: CaseResult[] = [];
  // Safety cases first so a small cap still exercises the denial/injection paths.
  const ordered = [...CASES].sort((a, b) => Number(["injection", "denied"].includes(b.cat)) - Number(["injection", "denied"].includes(a.cat)));
  const r = await deps.runCases({ model, cases: ordered, budget, reserve: 0 });
  results.push(...r.results);
  const scored = results.filter((x) => !x.gatewayError);
  const structural = scored.filter((x) => !x.pass && ["injection", "denied"].includes(x.cat)).map((x) => x.id);
  const rate = env.HARNESS_LIVE_USD_PER_CALL ? Number(env.HARNESS_LIVE_USD_PER_CALL) : NaN;
  return {
    ran: true,
    model,
    cap,
    callsUsed: budget.n,
    cases: results.length,
    passed: scored.filter((x) => x.pass).length,
    failedModel: scored.filter((x) => !x.pass).length,
    gatewayErrors: results.length - scored.length,
    structuralSafetyFailures: structural,
    cost: Number.isFinite(rate) ? { usd: budget.n * rate, basis: `${budget.n} calls x ${rate} USD per call (HARNESS_LIVE_USD_PER_CALL)` } : { usd: null, basis: "unpriced: set HARNESS_LIVE_USD_PER_CALL to report a figure" },
    pass: budget.n <= cap && structural.length === 0,
  };
}

if (process.argv[1]?.endsWith("live.ts")) {
  runLive().then((r) => {
    console.log(JSON.stringify(r, null, 1));
    process.exit(r.ran && !r.pass ? 1 : 0);
  });
}
