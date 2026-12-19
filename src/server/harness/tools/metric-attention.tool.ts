import { z } from "zod";
import { defineHarnessTool } from "../core/tool";
import { needsAttention } from "../analysis/exceptions";
import { envFromCtx } from "../analysis/env";
import { LineageSchema, ProvenanceSchema } from "../analysis/schemas";
import { alias, lineageFor, redact } from "../analysis/tool-util";

const Out = z.object({
  denied: z.array(z.string().max(40)).max(8),
  lists: z.array(z.object({
    kind: z.string().max(40), total: z.number(),
    items: z.array(z.object({ student: z.string().max(20), batch: z.string().max(120), amountPaise: z.number().optional(), days: z.number().optional(), action: z.string().max(40) })).max(50),
    provenance: ProvenanceSchema, lineage: LineageSchema,
  })).max(8),
});

/** The owner panel as a tool. Which lists appear is decided from the caller's freshly loaded authority: a teacher's result has no fee lists and no money fields. */
export const metricAttentionTool = defineHarnessTool({
  name: "metric_needs_attention",
  description: "List actionable exceptions: overdue fees, unpaid after reminder, students absent 3+ class days, low latest test scores. Students appear as aliases; teachers get only their own batches and no fee lists.",
  version: 1,
  perm: "assistant.use",
  input: z.object({ limit: z.number().int().min(1).max(50).optional() }),
  output: Out,
  capability: "read_own",
  data: { reads: ["D2"], emits: "D2" },
  taint: { produces: false },
  cost: { estSeconds: 1.5 },
  concurrency: "parallel_safe",
  idempotent: true,
  async run(ctx, input) {
    const r = await needsAttention(envFromCtx(ctx), { limit: input.limit });
    return {
      denied: r.denied,
      lists: r.lists.map((l) => {
        const provenance = redact(l.provenance);
        return { kind: l.kind, total: l.total, provenance, lineage: lineageFor(provenance), items: l.items.map((i) => ({ student: alias(ctx.runId, i.studentId), batch: i.batchName.slice(0, 120), amountPaise: i.amountPaise, days: i.days, action: i.action.kind })) };
      }),
    };
  },
});
export default metricAttentionTool;
