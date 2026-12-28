import { supportsStep } from "./step-relevance";
import { internalId } from "./work";
import type { WorkResult } from "./work";
import type { TurnCard } from "./loop";
import type { ToolCall } from "./llm";
import { pageFor } from "./operations";
import type { Scope } from "../../scope";

export type NextStep = { label: string; tool: string; args: Record<string, unknown> };
export function nextSteps(scope: Scope, question: string, cards: TurnCard[], records: WorkResult[], tools: string[]) {
  const result: NextStep[] = [];
  const add = (label: string, tool: string, args: Record<string, unknown>) => {
    if (tools.includes(tool) && question.toLowerCase() !== label.toLowerCase() && supportsStep(cards, label, question)) result.push({ label, tool, args });
  };
  if (cards.some(c => ["choices", "preview", "paper"].includes(c.type))) return [];
  const files = cards.filter(c => c.type === "file");
  if (files.length) {
    const file = files[0];
    const tables = records.filter(r => r.source.tool === "query_data" && r.rows.length);
    const table = tables.length === 1 ? tables[0] : undefined;
    if (files.length === 1 && table && !("origin" in file) && !("answerKey" in file) && ["csv", "xlsx", "pdf"].includes(file.format)) {
      const pdf = file.format !== "pdf";
      add(pdf ? "Make a PDF" : "Make an Excel file", "make_file", {
        format: pdf ? "pdf" : "xlsx", title: table.title, blocks: [{ type: "table", ref: table.ref }],
      });
    }
    return result;
  }
  const first = records.find(r => r.source.tool === "person_report") ?? records.find(r => r.source.tool === "query_data" && r.rows.length);
  if (first) {
    const person = first.source.tool === "person_report";
    const chart = cards.find(c => c.type === "chart");
    const { ref, rows } = first;
    const columns = first.columns.filter(c => !internalId(c));
    const title = (person ? first.title.split(" · ")[0] + " report" : first.title).slice(0, 170);
    const block = chart?.source?.args.ref === ref ? { type: "chart", ref, kind: chart.kind,
      label: chart.source.args.label, values: chart.source.args.values } : { type: person ? "person_report" : "table", ref };
    if ((person || chart || rows.length > 1) && !/\b(?:pdf|download|export|excel|file)\b/i.test(question))
      add("Make a PDF", "make_file", { format: "pdf", title, blocks: [block] });
    if (!person && !chart && rows.length > 1 && rows.length <= 60 && columns.length === 2 &&
        ["date", "text"].includes(columns[0].type) && ["number", "rupees", "percent"].includes(columns[1].type) &&
        rows.every(r => r[columns[0].key] != null && typeof r[columns[1].key] === "number") &&
        new Set(rows.map(r => r[columns[0].key])).size === rows.length)
      add("Graph it", "make_chart", { ref, kind: columns[0].type === "date" ? "line" : "bar", label: columns[0].key, values: [columns[1].key] });
    const page = String(first.source.args.dataset ?? "");
    if (question.split(/\s+/).length > 1 && !cards.some(c => c.type === "link") && ["students", "fees", "attendance", "batches", "homework", "tests", "orders"].includes(page)) {
      try { add(pageFor({ scope }, page).label, "open_page", { page }); } catch { /* no page permission */ }
    }
  }
  if (cards.some(c => c.type === "sources") && question.length < 210 && /\b(?:more|weightage|compar\w*|further|multiple|sources)\b/i.test(question)) {
    add("Find more sources", "research", { question, depth: "deep" });
    if (/\b(?:tier\s*1|weightage)\b/i.test(question) && !/tier\s*2/i.test(question))
      add("Research Tier 2", "research", { question: question.replace(/tier\s*1/i, "") + " Tier 2" });
  }
  return result.slice(0, 3);
}

export function chooseStep(text: string, steps: NextStep[], tools: string[]): ToolCall | undefined {
  const step = steps.find(s => s.label === text && tools.includes(s.tool));
  if (step) return { id: crypto.randomUUID(), type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args) } };
}
