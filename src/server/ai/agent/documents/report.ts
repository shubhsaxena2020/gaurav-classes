import { formatDate, isRealDate, todayIST } from "@/lib/money";
import type { CardSource, ChartCard } from "../events";
import { refreshReport } from "../reports";
import type { ToolCtx } from "../tools";
import { WorkResults, type Cell, type CellType } from "../work";
import { grid, type Block, type DocumentSpec, type Grid } from "./spec";

// Older refresh tools return formatted cells only. Rehydrate their units on the server.
function parse(s: string): { value: Cell; unit: CellType } {
  if (!s || s === "—") return { value: null, unit: "text" };
  if (isRealDate(s)) return { value: s, unit: "date" };
  const n = s.replaceAll(",", "").replace("−", "-");
  if (/^-?₹?\d+(\.\d+)?%?$/.test(n)) return {
    value: Number(n.replace(/[₹%]/g, "")), unit: n.includes("₹") ? "rupees" : n.endsWith("%") ? "percent" : "number",
  };
  return { value: s, unit: "text" };
}

function chart(c: ChartCard): Grid {
  return { type: "chart", kind: c.kind, title: c.title, basis: c.note ?? "",
    columns: [{ key: "label", label: "Category", type: "text" }, ...c.series.map((s, i) => ({
      label: s.name, key: String(i), type: c.unit === "count" ? "number" as const : c.unit }))],
    rows: c.labels.map((label, i) => [label, ...c.series.map(s => s.values[i])]) };
}

/** Only the read descriptor comes from the browser. Never accept cached card content. */
export async function reportDocument(ctx: ToolCtx, source: CardSource): Promise<DocumentSpec> {
  const results = new WorkResults();
  const card = await refreshReport({ ...ctx, results }, source);
  const blocks: Block[] = [];
  const date = formatDate(todayIST(ctx.now));
  if (card.type === "chart") return { title: card.title, date, blocks: [chart(card)] };
  if (card.stats.length) blocks.push({ type: "stats", items: card.stats.map(s => ({ label: s.label, ...parse(s.value) })) });
  const tables = results.all();
  for (const section of card.sections) {
    if (section.text && (!tables.length || !section.columns)) blocks.push({ type: "heading", text: section.heading }, { type: "paragraph", text: section.text });
    if (section.chart) blocks.push(chart(section.chart));
    if (tables.length || !section.columns?.length) continue;
    const data = (section.rows ?? []).map(row => row.map(parse));
    const columns = section.columns.map((label, i) => {
      const units = new Set(data.flatMap(row => row[i]?.value == null ? [] : [row[i].unit]));
      return { label, key: String(i), type: units.size === 1 ? [...units][0] : "text" as const };
    });
    blocks.push({ type: "table", title: section.heading, basis: "", columns,
      rows: data.map((row, j) => columns.map((c, i) => c.type === "text" ? section.rows![j][i] ?? null : row[i]?.value ?? null)) });
  }
  // Cards can be display-limited. Export every result row, even when the screen shows a sample.
  for (const r of tables) {
    if (r.rows.length || source.tool !== "person_report") blocks.push(grid(r));
    else blocks.push({ type: "paragraph", text: (r.source.args.table || r.title) + " — Not recorded." });
  }
  return { title: card.title, subtitle: card.subtitle, date, blocks };
}
