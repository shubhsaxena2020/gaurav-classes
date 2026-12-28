import { expect, it } from "vitest";
import "@/server/ai/agent/loop";
import { toolByName, toolDefs, toolsFor } from "@/server/ai/agent/tools";

// The model fills in every optional field. Without a first choice that changes nothing,
// a question about an exam became a news quiz and a question about fees was limited to today.
const usual: Record<string, string> = { // the first value is what happens when the field is left out
  "create_paper.difficulty": "mixed", "generate_test.difficulty": "mixed", "query_data.period": "any",
  "read_attachment.purpose": "read", "study_help.start": "today",
};
const free = new Set(["research.depth"]); // only how long it searches
type Schema = { properties?: Record<string, Schema>; required?: string[]; enum?: string[]; items?: Schema; anyOf?: Schema[]; oneOf?: Schema[] };

it("every optional choice of every tool starts with one that changes nothing", () => {
  const wrong = new Set<string>();
  function walk(schema: Schema, path: string) {
    for (const [name, field] of Object.entries(schema.properties ?? {})) {
      const here = path + "." + name;
      if (field.enum && !schema.required?.includes(name) && !free.has(here) && field.enum[0] !== (usual[here] ?? "auto")) wrong.add(here);
      walk(field, here);
    }
    for (const part of [schema.items, ...schema.anyOf ?? [], ...schema.oneOf ?? []]) if (part) walk(part, path);
  }
  for (const role of ["super_admin", "branch_admin", "teacher", "student", "parent"] as const)
    for (const tool of toolDefs(toolsFor(role))) walk(tool.function.parameters as Schema, tool.function.name);
  expect([...wrong]).toEqual([]);
});

it("a filled-in but unused news setting leaves a search a search", () => {
  const args = toolByName("research")!.schema.parse({ question: "How many posts does SSC CGL have?", queries: ["SSC CGL notice"], currentAffairs: "auto", quizSize: 0 });
  expect(args).toMatchObject({ currentAffairs: undefined, quizSize: undefined });
});
