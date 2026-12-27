import type { TurnCard } from "./loop";
import type { CardSource } from "./events";

// Resolve a chart back to the dataset behind it. A label alone is never evidence.
export function supportsStep(cards: TurnCard[], label: string, question: string): boolean | undefined {
  if (/^Open (Students|Fees|Attendance|Batches|Homework|Tests|Orders)$/i.test(label)) {
    const page = label.slice(5).toLowerCase();
    return cards.some(c => {
      const source = c.type === "report" ? c.source : c.type === "chart" ? c.source?.args.input as CardSource | undefined : undefined;
      return source?.tool === "query_data" && source.args.dataset === page;
    });
  }
  if (label === "Make a PDF" || label === "Make an Excel file") {
    return cards.some(c => c.type === "file" ? (label === "Make a PDF" ? ["csv", "xlsx"].includes(c.format) : c.format === "pdf")
      : label === "Make a PDF" && (c.type === "chart" || (c.type === "report" && !!c.source)));
  }
  if (label === "Graph it") return cards.some(c => c.type === "report" && c.source?.tool === "query_data" &&
    c.sections.some(s => s.columns?.length === 2 && (s.rows?.length ?? 0) > 1));
  if (label === "Find more sources" || label === "Research Tier 2")
    return cards.some(c => c.type === "sources" && c.items.length) &&
      (label === "Find more sources" || (/\b(?:tier\s*1|weightage)\b/i.test(question) && !/tier\s*2/i.test(question)));
}
