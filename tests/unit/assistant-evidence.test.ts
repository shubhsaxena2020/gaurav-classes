import { expect, it } from "vitest";
import { WorkResults, type Column } from "@/server/ai/agent/work";
import { checkedAnswer } from "@/server/ai/agent/answer";
import { rowBars, webAnswer } from "@/server/ai/agent/evidence";
import { queryCard } from "@/server/ai/agent/datasets/query";
import { csv } from "@/server/ai/agent/documents/sheets";
import { grid } from "@/server/ai/agent/documents/spec";
import { toolByName, type ToolCtx } from "@/server/ai/agent/tools";
import "@/server/ai/agent/loop";

it("keeps overdue fees, attendance and marks identical in text, card, chart and CSV", async () => {
  const results = new WorkResults();
  const chart = toolByName("make_chart")!;
  const fields: Column[] = [{ key: "batch", type: "text", label: "Class" },
    { key: "overdue", type: "rupees", label: "Overdue" }, { key: "percent", type: "percent", label: "Attendance" },
    { key: "score", type: "number", label: "Marks" }];
  const data = results.add({ title: "Progress", columns: fields, basis: "Named batch", asOf: "2026-12-28",
    source: { tool: "query_data", args: {} }, rows: [{ batch: "Morning", overdue: 4231, percent: 87.5, score: 73 }] });
  const card = queryCard(data);
  const file = csv({ title: data.title, date: data.asOf, blocks: [grid(data)] }).bytes.toString("utf8");
  const line = "Morning has ₹4,231 overdue. Attendance is 87.5%. Marks are 73.";
  const answer = checkedAnswer(line + " Attendance is 31.9%.", JSON.stringify(data.rows), [data]);
  expect(answer).toBe(line);
  const numbers = (s: string) => (s.replace(/(\d),(?=\d{3}\b)/g,"$1").match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  const expected = [4231, 87.5, 73];
  expect(numbers(answer)).toEqual(expected);
  expect(numbers(card.sections[0].rows[0].join(" "))).toEqual(expected);
  expect(file).toContain('"Morning",4231,87.5,73');
  for (const [i, field] of fields.slice(1).entries()) {
    const result = await chart.prepare({ results } as ToolCtx, { ref: data.ref, kind: "bar", label: "batch", values: [field.key] });
    expect(result).toMatchObject({ card: { series: [{ values: [expected[i]] }] } });
  }
  const bars = rowBars({ ...data, rows: Array.from({ length: 14 }, (_, i) => ({ batch: "Group " + i, percent: 50 + i })) }, "batch", ["percent"]);
  expect(bars?.title).toContain("10 of 14 shown");
  expect(bars?.series[0].values).toEqual([63,62,61,60,59,58,57,56,55,54]);
});

it.each(["fee", "results", "attendance", "students", "marks"].flatMap(field =>
  ["Regional", "National"].map(scope => scope + " examination " + field)))("preserves sourced public %s figures", subject => {
  const sentence = subject + " total is 215.";
  expect(webAnswer(sentence, [{ url: "https://exams.gov.in/notice", text: sentence }])).toBe(sentence + " [Source](https://exams.gov.in/notice)");
});

it("keeps the confirmed sentence when an adjacent date is unsupported", () => {
  const answer = webAnswer("The fee is 430. Registration ends 9 May 2026.",
    [{ url: "https://exams.gov.in/fee", text: "The registration fee is 430." }]);
  expect(answer).toContain("The fee is 430.");
  expect(answer).not.toContain("9 May");
});
