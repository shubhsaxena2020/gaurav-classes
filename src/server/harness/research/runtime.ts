/**
 * Wiring seam for the research tools. WP-02/09 integration registers a factory that builds ResearchDeps for one tool call (store over
 * the DB, spend bound to the step's ledger, providers from env, reader model if any). Until then, and whenever the flag is off, the
 * tools refuse. The guard below is the C-02 rule in code: a research run cannot do domain writes, and cannot start from private data.
 */
import type { ToolContext } from "../core/tool";
import { researchEnabled, RESEARCH_FLAG } from "./flag";
import type { ResearchDeps } from "./pipeline";
import { NO_KEY_MESSAGE } from "./pipeline";

export type ResearchRuntimeFactory = (ctx: ToolContext) => Promise<ResearchDeps | null>;
const g = globalThis as unknown as { __gcResearchRuntime?: ResearchRuntimeFactory };
export const registerResearchRuntime = (f: ResearchRuntimeFactory | undefined): void => {
  g.__gcResearchRuntime = f;
};

export type Guard = { ok: true; deps: ResearchDeps } | { ok: false; status: "disabled" | "refused" | "unavailable"; reason: string };

export async function researchGuard(ctx: ToolContext, env: Record<string, string | undefined> = process.env): Promise<Guard> {
  if (!researchEnabled(env)) return { ok: false, status: "disabled", reason: `Web research is switched off (${RESEARCH_FLAG}).` };
  if (ctx.mode !== "chat") return { ok: false, status: "refused", reason: "Web research only runs in an interactive chat run." };
  // Research mode: public material only. A run that already holds private data, or has written anything, must not research.
  if (ctx.ledger.heldPrivate) return { ok: false, status: "refused", reason: "This run already holds private student data; start a separate research run." };
  if (ctx.ledger.counts.write_domain > 0 || ctx.ledger.counts.write_money > 0 || ctx.ledger.counts.egress > 0) return { ok: false, status: "refused", reason: "This run has already changed or sent data; start a separate research run." };
  if (ctx.budget.webCalls < 1) return { ok: false, status: "refused", reason: "No web calls left in this run's budget." };
  const f = g.__gcResearchRuntime;
  const deps = f ? await f(ctx) : null;
  if (!deps) return { ok: false, status: "unavailable", reason: f ? NO_KEY_MESSAGE : "Web research is not wired yet." };
  return { ok: true, deps };
}
