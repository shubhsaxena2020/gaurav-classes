/** Run-plan template for "research X": search, read, brief. Pure data; the engine runs it, staff review the result. */
import type { Budget } from "../core/contract";
import type { PlanStep } from "../runtime/state";

export function researchPlan(topic: string, terms: readonly string[] = []): PlanStep[] {
  return [
    { id: "s1", name: "web_search", title: "Search public sources", args: { topic, terms }, estSeconds: 15 },
    { id: "s2", name: "read_page", title: "Read the top pages", args: { fromSearch: 2, question: topic }, estSeconds: 40 },
    { id: "s3", name: "research_brief", title: "Prepare quoted notes for review", args: { topic }, estSeconds: 2 },
  ];
}
/** Budget a research run needs (the engine default for webCalls is 0, which would refuse the first search). */
export const RESEARCH_BUDGET: Partial<Budget> = { steps: 6, webCalls: 6, modelCalls: 3, proCalls: 0 };
export const researchStartInput = (topic: string, terms: readonly string[] = []) => ({ actor: { purpose: "research", inputRefs: [] as string[] }, mode: "chat" as const, plan: researchPlan(topic, terms), budget: RESEARCH_BUDGET });
