import { z } from "zod";
import { defineHarnessTool } from "../core/tool";
import { needsAttention } from "../analysis/exceptions";
import { envFromCtx } from "../analysis/env";
import { LineageSchema, SafeProvenanceSchema, failVariant } from "../analysis/schemas";
import { isSmall, lineageFor, safeProvenance } from "../analysis/tool-util";

const List = z.object({ kind: z.string().max(40), total: z.number().nullable(), suppressed: z.boolean(), provenance: SafeProvenanceSchema, lineage: LineageSchema });
const Out = z.union([
  z.object({ ok: z.literal(true), asOf: z.string().max(10), denied: z.array(z.string().max(40)).max(10), unavailable: z.array(z.string().max(60)).max(10), lists: z.array(List).max(10) }),
  failVariant,
]);
type O = z.infer<typeof Out>;

/**
 * The owner panel as a tool, COUNTS ONLY: how many items are in each exception list. Who they are (names, amounts, aliases) is shown to the
 * authorised staff member by the server-side panel; it is never sent to a model. Which lists exist comes from freshly loaded authority; a
 * caller denied every list gets an explicit denied result, not an empty panel.
 */
export const metricAttentionTool = defineHarnessTool<{ limit?: number }, O>({
  name: "metric_needs_attention",
  description: "Count the centre's actionable exceptions (overdue fees, unpaid after reminder, absence streaks, low scores, pending admissions, unclosed cash, unmarked classes). Counts only; teachers see only their own batches and no fee lists.",
  version: 2,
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
    if (r.lists.length === 0 && r.denied.length > 0) return { ok: false, metric: "metric_needs_attention", code: "denied", reason: "Your role cannot see any exception list." };
    return {
      ok: true, asOf: r.asOf, denied: r.denied, unavailable: [...r.unavailable],
      lists: r.lists.map((l) => { const suppressed = isSmall(l.total); return { kind: l.kind, total: suppressed ? null : l.total, suppressed, provenance: safeProvenance(l.provenance), lineage: lineageFor(l.provenance) }; }),
    };
  },
});
export default metricAttentionTool;
