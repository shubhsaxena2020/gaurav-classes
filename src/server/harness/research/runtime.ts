/**
 * Wiring seam for the research tools. WP-02/09 integration registers a factory that builds ResearchDeps for one tool call (store over
 * the DB, fenced spend bound to the step ledger, providers from env, StepCtx.checkpoint, reader model plus model spend if any).
 * Until then, and whenever the flag is off, the tools refuse. The guard below is the C-02 rule in code: a research run cannot do
 * domain writes, cannot start from private data, and runs with the run's deadline.
 *
 * NOTE (H4-03): the real invariant needs a server-owned research run MODE in the engine (closed tool set, batch admission, lineage
 * across resumes). That lives in WP-02/WP-06b. What this package provides for that integration: RESEARCH_TOOLS and
 * `validateResearchPlan` (a research plan may contain only research steps) plus the per-call guard below.
 */
import { msLeft } from "../core/contract";
import type { ToolContext } from "../core/tool";
import { researchEnabled, RESEARCH_FLAG } from "./flag";
import type { ResearchDeps } from "./pipeline";
import { NO_KEY_MESSAGE } from "./pipeline";

export const RESEARCH_TOOLS: readonly string[] = ["web_search", "read_page", "research_brief"];
/** A plan that includes any research step must contain ONLY research steps. Returns the offending step names. */
export const validateResearchPlan = (steps: readonly { name: string }[]): string[] => (steps.some((s) => RESEARCH_TOOLS.includes(s.name)) ? steps.filter((s) => !RESEARCH_TOOLS.includes(s.name)).map((s) => s.name) : []);

export type ResearchRuntimeFactory = (ctx: ToolContext) => Promise<ResearchDeps | null>;
const g = globalThis as unknown as { __gcResearchRuntime?: ResearchRuntimeFactory };
export const registerResearchRuntime = (f: ResearchRuntimeFactory | undefined): void => {
  g.__gcResearchRuntime = f;
};

export type Guard = { ok: true; deps: ResearchDeps } | { ok: false; status: "disabled" | "refused" | "unavailable"; reason: string };
const MIN_MS_LEFT = 10_000;

/** Note: no web-budget check here. Cache hits and brief assembly cost nothing; the ledger reservation refuses paid calls (H4-24). */
export async function researchGuard(ctx: ToolContext, env: Record<string, string | undefined> = process.env): Promise<Guard> {
  if (!researchEnabled(env)) return { ok: false, status: "disabled", reason: `Web research is switched off (${RESEARCH_FLAG}).` };
  if (ctx.mode !== "chat") return { ok: false, status: "refused", reason: "Web research only runs in an interactive chat run." };
  if (ctx.ledger.heldPrivate) return { ok: false, status: "refused", reason: "This run already holds private student data; start a separate research run." };
  if (ctx.ledger.counts.write_domain > 0 || ctx.ledger.counts.write_money > 0 || ctx.ledger.counts.egress > 0 || ctx.ledger.counts.read_own > 0) return { ok: false, status: "refused", reason: "This run has already read or changed centre data; start a separate research run." };
  if (msLeft(ctx.deadline) < MIN_MS_LEFT || ctx.deadline.signal.aborted) return { ok: false, status: "refused", reason: "Not enough time left in this step to start web work." };
  const f = g.__gcResearchRuntime;
  const deps = f ? await f(ctx) : null;
  if (!deps) return { ok: false, status: "unavailable", reason: f ? NO_KEY_MESSAGE : "Web research is not wired yet." };
  const signal = deps.signal ? AbortSignal.any([deps.signal, ctx.deadline.signal]) : ctx.deadline.signal;
  return { ok: true, deps: { ...deps, signal } };
}
