import { expect, it } from "vitest";
import { fileSpec, resolveSpec } from "@/server/ai/agent/documents/spec";
import { WorkResults } from "@/server/ai/agent/work";

// A "count" box over a summary line must print the count in that line, never the number of lines.
const box = async (measure: string, columns: unknown[], rows: unknown[], args: object) => {
  const results = new WorkResults();
  const saved = results.add({ title: "Fees", columns, rows, source: { tool: "query_data", args: { dataset: "fees", ...args } } } as never);
  const ref = (saved as { ref?: string } | undefined)?.ref ?? results.all()[0].ref;
  const doc = await resolveSpec(fileSpec.parse({ format: "pdf", title: "Fees", blocks: [{ type: "stats", items: [{ label: "Students with overdue fees", ref, measure }] }] }), results, new Date("2027-01-02"), undefined as never);
  const block = doc.blocks[0];
  return block.type === "stats" ? block.items[0].value : undefined;
};
const overdue = { key: "sum_overdue", label: "Total Overdue", type: "rupees" }, people = { key: "count_distinct_student_id", label: "Students", type: "number" }, batch = { key: "batch", label: "Batch", type: "text" };
const measures = [{ column: "overdue", fn: "sum" }, { column: "student_id", fn: "count_distinct" }];

it("prints the count held by a single summary line", async () => {
  expect(await box("count", [overdue, people], [{ sum_overdue: 152200, count_distinct_student_id: 31 }], { measures })).toBe(31);
});
it("asks for a column when the summary line has no count, or more than one", async () => {
  await expect(box("count", [overdue], [{ sum_overdue: 152200 }], { measures: measures.slice(0, 1) })).rejects.toThrow(/summary/i);
  await expect(box("count", [people, { key: "count", label: "Count", type: "number" }], [{ count_distinct_student_id: 31, count: 33 }], { measures })).rejects.toThrow(/summary/i);
});
it("keeps groups and the records inside them apart", async () => {
  const rows = [{ batch: "A", count_distinct_student_id: 20 }, { batch: "B", count_distinct_student_id: 11 }];
  const grouped = { measures: measures.slice(1), group_by: ["batch"] };
  await expect(box("count", [batch, people], rows, grouped)).rejects.toThrow(/count:batch/);
  expect(await box("count:batch", [batch, people], rows, grouped)).toBe(2);
});
it("still counts the lines of a plain list", async () => {
  expect(await box("count", [batch, overdue], [{ batch: "A", sum_overdue: 1 }, { batch: "A", sum_overdue: 2 }, { batch: "B", sum_overdue: 3 }], {})).toBe(3);
});

it("refuses a box whose figure is nowhere in the summary it names", async () => {
  await expect(box("count:count_distinct_student_id", [overdue, people], [{ sum_overdue: 152200, count_distinct_student_id: 31 }], { measures })).rejects.toThrow(/not a figure/);
});

it("draws only the ten asked for and says what is left out", async () => {
  const results = new WorkResults();
  const name = { key: "student", label: "Student", type: "text" };
  results.add({ title: "Overdue", basis: "Current enrolments.", columns: [name, overdue], rows: Array.from({ length: 31 }, (_, i) => ({ student: "Pupil " + i, sum_overdue: 100 + i })), source: { tool: "query_data", args: { dataset: "fees" } } } as never);
  const doc = await resolveSpec(fileSpec.parse({ format: "pdf", title: "Fees", blocks: [{ type: "chart", ref: results.all()[0].ref, kind: "bar", label: "student", values: ["sum_overdue"], top: 10 }] }), results, new Date("2027-01-02"), undefined as never);
  const chart = doc.blocks[0] as { rows: unknown[][]; basis: string };
  expect(chart.rows).toHaveLength(10);
  expect(chart.basis).toContain("Top 10 of 31");
});
