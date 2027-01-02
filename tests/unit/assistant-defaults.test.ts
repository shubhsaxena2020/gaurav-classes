import { expect, it } from "vitest";
import { repairedQuery, toolArguments } from "@/server/ai/agent/loop";
import { toolByName, toolDefs } from "@/server/ai/agent/tools";

// Simulate the provider filling every optional parameter, including zero for optional positive numbers.
it.each([
  ["ask_user", { question: "Which date?" }, { options: [] }],
  ["action_help", {}, {}],
  ["list_paper_sources", {}, {}],
  ["record_fee", { student: "Sam", mode: "cash" }, {}],
  ["mark_attendance", { batch: "Maths" }, { allPresentExcept: false, present: [], absent: [], leave: [], medical: [], late: [] }],
  ["add_student", { name: "Sam", phone: "9111122222" }, { allowDuplicatePhone: false }],
  ["post_notice", { title: "Hall", body: "Closed", target: "all" }, { category: undefined }],
  ["open_page", { page: "fees" }, { only: false }],
  ["timetable", {}, {}],
  ["create_homework", { batch: "Class 8", title: "Read", subject: "English", dueOn: "2027-01-02" }, {}],
  ["generate_test", { batch: "Maths" }, { difficulty: "mixed", negative: 0, useWeb: false }],
  ["create_paper", {}, { difficulty: "mixed", topics: [], bilingual: false, answer_key_file: false }],
  ["write_notes", { batch: "Maths", chapter: "Shapes", topic: "Area" }, {}],
  ["publish_material", { batch: "Maths", chapter: "Shapes" }, {}],
  ["read_attachment", {}, { purpose: "read" }],
  ["study_help", { intent: "notes" }, { topic: "auto", start: "today" }],
  ["ask_teacher", { question: "What is gravity?" }, {}],
] as const)("keeps safe defaults for %s", (name, required, defaults) => {
  const tool = toolByName(name)!;
  const schema = toolDefs([tool])[0].function.parameters as { properties: Record<string, { enum?: string[]; type?: string }> };
  const raw: Record<string, unknown> = { ...required };
  for (const [field, def] of Object.entries(schema.properties)) {
    if (field in raw) continue;
    raw[field] = def.enum?.[0] ?? (field === "pages" || def.type === "array" ? [] :
      field === "file" || def.type === "integer" || def.type === "number" ? 0 : def.type === "boolean" ? false : "");
  }
  expect(tool.schema.parse(toolArguments(name, raw))).toEqual({ ...required, ...defaults });
});

it("repairs the date selection on the same dataset and preserves the scoped filters", () => {
  const query = { dataset: "batches", filters: [{ column: "status", op: "is", value: "active" }], show: true };
  expect(repairedQuery("This dataset has no date. Use period any with empty from and to.",
    { ...query, period: "session", from: "2026-01-01" })).toEqual({ ...query, period: "any" });
  expect(repairedQuery("Choose a column from name, status.", { ...query, columns: ["name", "foo"] }))
    .toEqual({ ...query, columns: ["name"] });
  expect(repairedQuery("Access denied", query)).toBeUndefined();
});
