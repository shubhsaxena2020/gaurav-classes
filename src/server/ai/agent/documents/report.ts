import { formatDate, isRealDate, todayIST } from "@/lib/money";
import type { CardSource, ChartCard } from "../events";
import { refreshReport } from "../reports";
import type { ToolCtx } from "../tools";
import { WorkResults, type Cell, type CellType, type WorkResult } from "../work";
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

function personSummary(tables: WorkResult[]): Grid {
  const payments = tables.find(t => t.source.args.table === "Collections and refunds handled");
  if (payments?.rows.length) {
    const groups = Map.groupBy(payments.rows, row => String(row.mode));
    return { type: "chart", title: "Net collections by payment method", basis: "Refunds deducted", kind: "bar",
      columns: [{ key: "mode", label: "Method", type: "text" }, { key: "amount", label: "Net", type: "rupees" }],
      rows: Array.from(groups, ([mode, rows]) => [mode, rows.reduce((n, r) => n + Math.round(Number(r.amount) * 100), 0) / 100]) };
  }
  for (const [section, key, value] of [["Monthly attendance", "month", "percent"], ["Batches", "batch", "students"],
    ["Test results", "test", "score"], ["Active fees", "batch", "balance"]]) {
    const t = tables.find(t => t.source.args.table === section);
    if (!t) continue;
    const label = t.columns.find(c => c.key === key), series = t.columns.find(c => c.key === value);
    const rows = t.rows.filter(row => typeof row[value] === "number").slice(0, 6);
    if (!label || !series || !rows.length) continue;
    if (key === "month") rows.reverse();
    return grid({ ...t, rows, basis: "Up to six recorded entries" }, [label, series], section === "Batches" ? "Students by batch" : section, "bar");
  }
  return { type: "chart", title: "Records by section", basis: "", kind: "bar",
    columns: [{ key: "section", label: "Section", type: "text" }, { key: "count", label: "Records", type: "number" }],
    rows: tables.filter(t => t.source.args.table !== "Profile").slice(0, 5).map(t => [String(t.source.args.table), t.rows.length]) };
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
  if (source.tool === "person_report") {
    const filled = tables.filter(t => t.rows.length);
    const missing = tables.filter(t => !t.rows.length).map(t => t.source.args.table);
    if (!card.stats.length) blocks.push({ type: "stats", items: tables.filter(t => t.source.args.table !== "Profile").slice(0, 3).map(t => ({
      label: String(t.source.args.table), value: t.rows.length, unit: "number" })) });
    const alerts = card.sections.filter(s => s.text && !s.columns).map(s => s.text).join(" ");
    blocks.push({ type: "heading", text: "Needs attention" },
      { type: "paragraph", text: alerts || "No alerts were recorded for this report." }, personSummary(tables), { type: "page_break" });
    for (const t of filled) blocks.push(grid({ ...t, basis: card.sections.find(s => s.heading === t.source.args.table)?.text ?? "" },
      t.columns, String(t.source.args.table)));
    if (missing.length) blocks.push({ type: "paragraph", text: "Not recorded — " + missing.join(", ") + "." });
    return { title: card.title, subtitle: card.subtitle, date, blocks };
  }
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
  for (const r of tables) blocks.push(grid(r));
  return { title: card.title, subtitle: card.subtitle, date, blocks };
}
