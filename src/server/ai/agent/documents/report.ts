import { formatDate, isRealDate, todayIST } from "@/lib/money";
import { listTests } from "@/server/tests";
import type { CardSource, ChartCard } from "../events";
import { refreshReport } from "../reports";
import type { ToolCtx } from "../tools";
import { WorkResults, type Cell, type CellType, type WorkResult } from "../work";
import { cellValue, chartKind, grid, readableMonths, type Block, type DocumentSpec, type Grid } from "./spec";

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
  return { type: c.labels.length >= 3 ? "chart" : "table", kind: chartKind(c.kind, c.labels), title: readableMonths(c.title), basis: readableMonths(c.note ?? ""),
    columns: [{ key: "label", label: "Category", type: "text" }, ...c.series.map((s, i) => ({
      label: s.name, key: String(i), type: c.unit === "count" ? "number" as const : c.unit }))],
    rows: c.labels.map((label, i) => [readableMonths(label), ...c.series.map(s => s.values[i])]) };
}

function personSummary(tables: WorkResult[]): Grid | undefined {
  const payments = tables.find(t => t.source.args.table === "Collections and refunds handled");
  if (payments?.rows.length) {
    const groups = Map.groupBy(payments.rows, row => String(row.mode));
    return { type: "chart", title: "Net collections by payment method", basis: "Refunds deducted", kind: "bar",
      columns: [{ key: "mode", label: "Method", type: "text" }, { key: "amount", label: "Net", type: "rupees" }],
      rows: Array.from(groups, ([mode, rows]) => [cellValue(mode, { key: "mode", label: "Method", type: "text" }),
        rows.reduce((n, r) => n + Math.round(Number(r.amount) * 100), 0) / 100]) };
  }
  for (const [section, key, value] of [["Monthly attendance", "month", "percent"], ["Batches", "batch", "students"],
    ["Test results", "test", "score"], ["Active fees", "batch", "balance"]]) {
    const t = tables.find(t => t.source.args.table === section);
    if (!t) continue;
    const label = t.columns.find(c => c.key === key), series = t.columns.find(c => c.key === value);
    const rows = t.rows.filter(row => typeof row[value] === "number").slice(0, 6);
    if (!label || !series || rows.length < 3) continue;
    if (key === "month") rows.reverse();
    return grid({ ...t, rows, basis: "Up to six recorded entries" }, [label, series], section === "Batches" ? "Students by batch" : section, "bar");
  }
}

/** Only the read descriptor comes from the browser. Never accept cached card content. */
export async function reportDocument(ctx: ToolCtx, source: CardSource): Promise<DocumentSpec> {
  const results = new WorkResults();
  const card = await refreshReport({ ...ctx, results }, source);
  const blocks: Block[] = [];
  const date = formatDate(todayIST(ctx.now));
  if (card.type === "chart") return { title: card.title, date, blocks: [chart(card)] };
  const tables = results.all();
  const topics = tables.find(t => t.source.args.table === "Weak and strong topics");
  const stats = card.stats.filter(s => !/^(Lowest|Highest) topic$/.test(s.label) || (topics?.rows.length ?? 0) >= 2);
  if (stats.length) blocks.push({ type: "stats", items: stats.map(s => ({ label: s.label, ...parse(s.value) })) });
  if (source.tool === "person_report") {
    const filled = tables.filter(t => t.rows.length);
    const missing = tables.filter(t => !t.rows.length).map(t => t.source.args.table);
    if (!stats.length) blocks.push({ type: "stats", items: tables.filter(t => t.source.args.table !== "Profile").slice(0, 3).map(t => ({
      label: String(t.source.args.table), value: t.rows.length, unit: "number" })) });
    const overdue = tables.find(t => t.source.args.table === "Instalments")?.rows
      .filter(r => r.status === "overdue" && Number(r.balance) > 0).map(r => String(r.date)).sort();
    let alerts = card.sections.filter(s => s.heading === "Needs attention").map(s => s.text).join(" ");
    if (overdue?.length) {
      const since = new Set(overdue).size === 1 ? " since " : ", oldest instalment due on ";
      alerts = alerts.replace(" overdue.", " overdue" + since + formatDate(overdue[0]) + ". Please contact the accounts team.");
    }
    blocks.push({ type: "heading", text: "Needs attention" },
      { type: "paragraph", text: readableMonths(alerts) || "No alerts were recorded for this report." });
    const summary = personSummary(tables);
    if (summary && summary.rows.length >= 3) blocks.push(summary);
    for (const t of filled) {
      const title = String(t.source.args.table);
      const g = grid({ ...t, basis: card.sections.find(s => s.heading === title)?.text ?? "" }, t.columns, title);
      if (title === "Profile" && source.args.kind === "student")
        g.columns = g.columns.map(c => c.key === "date" ? { ...c, label: "Joined" } : c);
      if (title === "Other batch tests") {
        const tests = await listTests(ctx.db, ctx.scope, ctx.now);
        g.columns = [{ key: "batch", label: "Batch", type: "text" }, { key: "test", label: "Test", type: "text" },
          { key: "schedule", label: "Schedule", type: "text" }];
        g.rows = t.rows.map(r => {
          const match = tests.find(test => test.batchName === r.batch && test.title === r.test && todayIST(test.endsAt) === r.date);
          const schedule = r.status === "upcoming" && match ? "Starts " + formatDate(todayIST(match.startsAt))
            : (r.status === "open" ? "Open until " : r.status === "upcoming" ? "Ends " : "Closed ") + formatDate(String(r.date));
          return [r.batch, r.test, schedule];
        });
      }
      blocks.push(g);
    }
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
