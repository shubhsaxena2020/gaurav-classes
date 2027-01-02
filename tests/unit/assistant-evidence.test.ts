import { expect, it } from "vitest";
import { WorkResults, type Column } from "@/server/ai/agent/work";
import { Boundary, outbound } from "@/server/ai/boundary";
import { extractPdfText } from "@/server/ai/testgen/extract";
import { pdf } from "@/server/ai/agent/documents/pdf";
import { checkedAnswer, splitAnswer } from "@/server/ai/agent/answer";
import { checkPages, rowBars, webAnswer } from "@/server/ai/agent/evidence";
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

it("grounds dated scores and changes in the same person's test results", () => {
  const results = new WorkResults();
  results.add({ title: "Progress", basis: "Individual results", asOf: "2026-12-28",
    source: { tool: "person_report", args: { table: "Test results" } },
    columns: (["date", "test", "score", "maximum"] as const).map(key => ({
      key, label: key, type: key === "date" ? "date" : key === "test" ? "text" : "number",
    })),
    rows: [
      { date: "2026-12-24", test: "Winter final", score: 370, maximum: 400 },
      { date: "2026-12-18", test: "Midterm", score: 230, maximum: 400 },
      { date: "2026-11-04", test: "First paper", score: 161, maximum: 350 },
    ] });
  const line = "Midterm on 18 Dec was 57.5%. Winter final on 24 December 2026 was 92.5%. " +
    "The latest two tests show a rise of 140 marks or 35 percentage points. " +
    "First paper to Winter final improved by 46.5 percentage points. Total score was 761.";
  const check = (s: string) => checkedAnswer(s, "Test results", results.all());
  expect(check(line)).toBe(line);
  expect(check("Midterm to Winter final improved by 46.5 percentage points.")).not.toContain("46.5");
  expect(check("The latest two tests show a rise of 141 marks.")).not.toContain("141");
  expect(check("Total score was 762.")).not.toContain("762");
});

it("preserves crore-scale collections, batch shares and growth through the outbound check, chart and PDF", async () => {
  const results = new WorkResults();
  const ctx = { results } as ToolCtx;
  const data = results.add({ title: "Annual collections", asOf: "2026-12-28", basis: "This year",
    source: { tool: "query_data", args: { dataset: "payments" } },
    columns: [{ key: "batch", label: "Batch", type: "text" }, { key: "net", label: "Net", type: "rupees" }],
    rows: [{ batch: "Morning", net: 7200000 }, { batch: "Evening", net: 4800000 }] });
  const calculate = toolByName("calculate")!;
  const amount = { ref: data.ref, column: "net" };
  async function compute(operation: string, ...values: (number | typeof amount)[]) {
    const result = await calculate.prepare(ctx, calculate.schema.parse({ operation, values }));
    if (result.kind !== "answer") throw new Error("Expected a calculation");
    return (result.model as { value: number }).value;
  }
  const total = await compute("sum", amount);
  const shares = await Promise.all(data.rows.map(row => compute("share", Number(row.net), amount)));
  const growth = await compute("percentage_change", 10000000, amount);
  const values = { rows: data.rows, total, shares, growth };
  const [message] = outbound(new Boundary(), [{ role: "tool", tool_call_id: "fees", content: JSON.stringify(values) }]);
  expect(JSON.parse(message.content!)).toEqual({ ...values, total: 12000000, shares: [60, 40], growth: 20 });
  const line = "Total collected was ₹1,20,00,000.";
  expect(checkedAnswer(line, message.content!, [data])).toBe(line);
  const chart = await toolByName("make_chart")!.prepare(ctx, { ref: data.ref, kind: "bar", label: "batch", values: ["net"] });
  expect(chart).toMatchObject({ card: { series: [{ values: [7200000, 4800000] }] } });
  const table = grid({ ...data, rows: [...data.rows, { batch: "Total", net: total }] });
  const file = await pdf({ title: data.title, date: data.asOf, blocks: [table] });
  const text = (await extractPdfText(file.bytes)).pages.join(" ").replace(/[,\s]/g, "");
  for (const n of ["7200000", "4800000", "12000000"]) expect(text).toContain(n);
});

it("removes bracketed display notices and preserves links, figures and ordinary brackets", () => {
  const text = "Fees by batch\n[Bar chart displayed]\n[Table shown below]\n[Card displayed]\n[File attached]\n" +
    "[Download file](/file)\n[Fees rose by 12%]\nSee [chart] above.";
  for (const streaming of [true, false]) expect(splitAnswer(text, streaming).text)
    .toBe("Fees by batch\n[Download file](/file)\n[Fees rose by 12%]\nSee [chart] above.");
});

it("checks weekly minutes from recurring slots across noon and excludes empty cells", () => {
  const results = new WorkResults();
  const weekly = results.add({ title: "Staff", basis: "Normal week", asOf: "2026-12-28",
    source: { tool: "person_report", args: { table: "Weekly timetable" } },
    columns: ["time", "mon", "tue"].map(key => ({ key, label: key, type: "text" })),
    rows: [{ time: "11:30 am – 1 pm", mon: "Class A", tue: "Class B" }, { time: "3–4:15 pm", mon: "Class B", tue: "–" }] });
  const reply = "Regular teaching time is 255 minutes.";
  expect(checkedAnswer(reply, "Timetable", [weekly])).toBe(reply);
  expect(checkedAnswer("Regular teaching time is 330 minutes.", "Timetable", [weekly])).not.toContain("330");
});

it("keeps a verified instalment product and shortfall, never a fabricated divisor or extra amount", () => {
  const text = "Three payments of ₹1,600";
  const reply = "3 × ₹1,600 = ₹4,800. Shortfall is ₹900.";
  const check = (s: string) => checkedAnswer(s, "Outstanding balance ₹5,700", [], text);
  expect(check(reply)).toBe(reply);
  expect(check(reply + " Remaining ₹940.")).not.toContain("940");
  expect(check("4 × ₹1,600 = ₹6,400.")).not.toContain("6,400");
});

it("does not count a previous payment as the balance or a percentage multiplier as money", () => {
  const facts = "Balance remaining is ₹7,600 after payments of ₹6,400.";
  const reply = "3 × ₹1,800 = ₹5,400. Shortfall is ₹2,200.";
  expect(checkedAnswer(reply + " Shortfall is ₹1,000.", facts, [], "three payments of 1800")).toBe(reply);
  expect(checkedAnswer("25 ÷ 50 × 100 = 50% and ₹100.", "25 of 50")).not.toContain("₹100");
});

it("checks a proposed total in prose when an attempted data reference was unavailable", () => {
  const answer = "Four payments of **₹1,250 each** total **₹5,000**.\nShortfall is ₹380.";
  const facts = "Balance remaining is ₹5,380 after payments of ₹2,400.";
  const check = (s: string) => checkedAnswer(s, facts, [], "Can I pay four instalments of 1250?");
  expect(check(answer)).toBe(answer);
  expect(check(answer.replace("5,000", "6,250"))).not.toContain("6,250");
  expect(check(answer.replace("380", "480"))).not.toContain("480");
});

it("checks fee labels and abbreviations without moving amounts between categories", () => {
  const page = { url: "https://example.org/fees", text: "Application Fees: Rs. 150 for SC/ST/PwBD candidates. Rs. 790 for all others." };
  const check = (s: string) => checkPages(s, [page]);
  for (const s of ["Application fee: ₹150.", "Application fees: Rs. 790.", "ST fee ₹150.", "Rs. 790 for all others."])
    expect(check(s).unknown, s).toEqual([]);
  const compact = [{ ...page, text: "Application fees: ₹150 for SC/ST, ₹790 for all others." }];
  expect(checkPages("ST fee ₹790.", compact).unknown).toEqual(["790"]);
  expect(checkPages("Fee for all others ₹790.", compact).unknown).toEqual([]);
  for (const s of ["Application fee for SC: ₹790.", "₹150 for all others.", "PwBD candidates pay ₹790.", "OBC fee ₹150."])
    expect(check(s).unknown, s).not.toEqual([]);
});

it("keeps plan headings and cites the fact after a list number", () => {
  const a = { url: "https://example.org/first", text: "One vacancy 1." };
  const b = { url: "https://example.org/second", text: "Published 12 October 2025. Total vacancies 145." };
  const plan = "### Week 2 — Revision\n1. **145 vacancies**";
  expect(checkPages(plan, [a, b]).text).toBe(plan + " [Source](" + b.url + ")");
  expect(checkPages("Week 1: 321 vacancies", [a, b]).unknown).toEqual(["321"]);
  const hindi = "१२ अक्टूबर २०२५ को रीमा ने पद संभाला।";
  expect(checkPages(hindi, [b]).text).toContain(hindi);
  expect(checkPages("13 अक्टूबर 2025 को रीमा ने पद संभाला।", [b]).unknown).toHaveLength(1);
});
