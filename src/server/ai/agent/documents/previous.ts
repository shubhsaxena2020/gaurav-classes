import { UserError } from "@/lib/errors";
import { recentMessages, restoreRefs, type MemoryCard } from "../memory";
import { toolsFor, type ToolCtx } from "../tools";
import { internalId, WorkResults } from "../work";
import { records } from "./presets";
import { fileSpec, type Spec } from "./spec";

// Use the last answer's scoped read plans. Never print unchecked assistant prose.
export async function previousAnswer(ctx: ToolCtx) {
  const message = (await recentMessages(ctx.db, ctx.scope.userId)).find(row => row.role === "assistant");
  const card = (message?.cards as MemoryCard[] | undefined)?.find(c => c.type === "assistant_results");
  if (!card || card.child !== ctx.child || !card.branches.every(b => ctx.scope.all || ctx.scope.branchIds.includes(b)))
    throw new UserError("Open the answer in the same account and conversation first.");
  const saved = new Map(card.results.filter(r => r.source.tool === "query_data").map(r => [r.ref, r]));
  if (!saved.size) throw new UserError("Choose an answer that includes a records table.");
  const results = new WorkResults();
  await restoreRefs({ ...ctx, results }, toolsFor(ctx.scope.role), saved, [...saved.keys()]);
  const blocks: Spec["blocks"] = [];
  const wanted = new Set(card.verified);
  for (const r of results.all()) {
    if (!r.rows.length) continue;
    const columns = r.columns.filter(c => !internalId(c));
    const visible = new Set(r.rows.flatMap(row => columns.map(c => row[c.key])));
    const items = [];
    for (const c of columns) {
      if (c.type !== "rupees" && (c.type !== "number" || !/^(count|sum)(_|$)/.test(c.key))) continue;
      const total = r.rows.reduce((n, row) => n + Math.round(Number(row[c.key]) * 100), 0) / 100;
      if (r.rows.length > 1 && (wanted.has(total) || c.type === "rupees"))
        items.push({ ref: r.ref, label: "Total " + c.label, measure: "sum:" + c.key });
    }
    if (wanted.has(r.rows.length) && !visible.has(r.rows.length)) items.push({ ref: r.ref, label: "Records", measure: "count" });
    if (items.length) blocks.push({ type: "stats", items });
    // A detailed answer can also quote subtotals absent from every individual row.
    // Store real grouped read plans so later refreshes recompute them with the same access.
    const args = r.source.args;
    for (const key of ["batch", "date"]) {
      if (!columns.some(c => c.key === key) || !wanted.size) continue;
      const groups = Map.groupBy(r.rows, row => row[key]);
      if (groups.size < 2 || groups.size === r.rows.length) continue;
      const measures = columns.filter(c => c.type === "rupees" && [...groups.values()].some(rows => {
        const subtotal = rows.reduce((n, row) => n + Math.round(Number(row[c.key]) * 100), 0) / 100;
        return rows.length > 1 && wanted.has(subtotal) && !visible.has(subtotal);
      })).map(c => ({ fn: "sum", column: c.key.replace(/^sum_/, "") }));
      if (!measures.length) continue;
      const totals = await records(ctx, String(args.dataset), { filters: args.filters, from: args.from, to: args.to,
        period: args.period, group_by: [key], measures });
      blocks.push({ type: "table", ref: results.add(totals).ref, caption: "Totals by " + key });
    }
    blocks.push({ type: "table", ref: r.ref });
  }
  if (!blocks.length) throw new UserError("There are no matching records left to print.");
  return { results, spec: fileSpec.parse({ format: "pdf", title: "Records summary", blocks }) };
}
