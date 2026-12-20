import { z } from "zod";
import { defineHarnessTool } from "../core/tool";
import { needsAttention } from "../analysis/exceptions";
import { envFromCtx } from "../analysis/env";
import { LineageSchema, SafeProvenanceSchema, SuppressedLineageSchema, SuppressedProvenanceSchema, failFor } from "../analysis/schemas";
import { isSmall, lineageFor, safeProvenance } from "../analysis/tool-util";

const NAME = "metric_needs_attention";
const kind = z.string().max(40);
/** A list shown with its count, or a suppressed list (1 or 2 items): no total and no row counts anywhere in its metadata (H5N-01). */
const List = z.union([
  z.object({ kind, suppressed: z.literal(true), total: z.null(), provenance: SuppressedProvenanceSchema, lineage: SuppressedLineageSchema }).strict(),
  z.object({ kind, suppressed: z.literal(false), total: z.number(), provenance: SafeProvenanceSchema, lineage: LineageSchema }).strict(),
]);
const Out = z.union([
  z.object({ ok: z.literal(true), asOf: z.string().max(10), denied: z.array(z.string().max(40)).max(10), timedOut: z.array(z.string().max(40)).max(10), unavailable: z.array(z.string().max(60)).max(10), lists: z.array(List).max(10) }),
  failFor(NAME),
]);
type O = z.infer<typeof Out>;

/**
 * The owner panel as a tool, COUNTS ONLY: how many items are in each exception list. Who they are (names, amounts, aliases) is shown to the
 * authorised staff member by the server-side panel; it is never sent to a model. Which lists exist comes from freshly loaded authority; a
 * caller denied every list gets an explicit denied result, not an empty panel. A section whose query timed out is named in `timedOut`.
 */
export const metricAttentionTool = defineHarnessTool<{ limit?: number }, O>({
  name: NAME,
  description: "Count the centre's actionable exceptions (overdue fees, unpaid after reminder, absence streaks, low scores, pending admissions, unclosed cash, unmarked classes). Counts only; a list of 1 or 2 is suppressed; teachers see only their own batches and no fee lists.",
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
    if (r.lists.length === 0 && r.denied.length > 0 && r.timedOut.length === 0) return { ok: false, metric: NAME, code: "denied", reason: "Your role cannot see any exception list." };
    return {
      ok: true, asOf: r.asOf, denied: r.denied, timedOut: r.timedOut, unavailable: [...r.unavailable],
      lists: r.lists.map((l) => {
        const suppressed = isSmall(l.total);
        return suppressed
          ? { kind: l.kind, suppressed: true as const, total: null, provenance: safeProvenance(l.provenance, true), lineage: lineageFor(l.provenance, true) }
          : { kind: l.kind, suppressed: false as const, total: l.total, provenance: safeProvenance(l.provenance), lineage: lineageFor(l.provenance) };
      }),
    };
  },
});
export default metricAttentionTool;
