/** Run-plan template for "research X": search, read, brief. Pure data; the engine runs it, staff review the result. */
import type { PlanStep } from "../runtime/state";

export function researchPlan(topic: string, terms: readonly string[] = []): PlanStep[] {
  return [
    { id: "s1", name: "web_search", title: "Search public sources", args: { topic, terms }, estSeconds: 15 },
    { id: "s2", name: "read_page", title: "Read the top pages", args: { fromSearch: 2 }, estSeconds: 40 },
    { id: "s3", name: "research_brief", title: "Prepare quoted notes for review", args: {}, estSeconds: 2 },
  ];
}
