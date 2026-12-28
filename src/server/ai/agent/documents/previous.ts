import { UserError } from "@/lib/errors";
import { recentMessages, restoreRefs, type MemoryCard } from "../memory";
import { toolsFor, type ToolCtx } from "../tools";
import { internalId, WorkResults } from "../work";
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
      if (!visible.has(total) && (wanted.has(total) || c.type === "rupees"))
        items.push({ ref: r.ref, label: "Total " + c.label, measure: "sum:" + c.key });
    }
    if (wanted.has(r.rows.length) && !visible.has(r.rows.length)) items.push({ ref: r.ref, label: "Records", measure: "count" });
    if (items.length) blocks.push({ type: "stats", items });
    blocks.push({ type: "table", ref: r.ref });
  }
  if (!blocks.length) throw new UserError("There are no matching records left to print.");
  return { results, spec: fileSpec.parse({ format: "pdf", title: "Records summary", blocks }) };
}
