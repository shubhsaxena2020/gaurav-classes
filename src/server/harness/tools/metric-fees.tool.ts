import { z } from "zod";
import { defineHarnessTool, type Card } from "../core/tool";
import { collections, feesDue, feesOverdue } from "../analysis/metrics";
import { envFromCtx } from "../analysis/env";
import { CollectionsValue, FeesDueValue, FeesOverdueValue, failVariant, okVariant } from "../analysis/schemas";
import { deniedResult, isSmall, lineageFor, permitted, safeProvenance } from "../analysis/tool-util";
import { IsoDate } from "../analysis/types";

const Batch = z.string().uuid().optional();
const Input = z.discriminatedUnion("metric", [
  z.object({ metric: z.literal("fees_due"), batchId: Batch }),
  z.object({ metric: z.literal("fees_overdue"), batchId: Batch }),
  z.object({ metric: z.literal("collections"), from: IsoDate, to: IsoDate, batchId: Batch }),
]);
type In = z.infer<typeof Input>;
const Output = z.union([okVariant("fees_due", FeesDueValue), okVariant("fees_overdue", FeesOverdueValue), okVariant("collections", CollectionsValue), failVariant]);
type Out = z.infer<typeof Output>;
const PERM = "fees.view";

/**
 * Fee metrics. Private (D2): the serializer denies them to a provider unless a field is individually approved, so nothing here reaches a model by
 * default. Permission fees.view: teachers are dropped at offer time and denied again here at execute time. Counts of 1 or 2 are suppressed.
 */
export const metricFeesTool = defineHarnessTool<In, Out>({
  name: "metric_fees",
  description: "Exact fee numbers with provenance: fees due, fees overdue, and collections for a date window (IST). Admins only; never available to teachers. Small groups are suppressed.",
  version: 2,
  perm: PERM,
  input: Input as z.ZodType<In>,
  output: Output,
  capability: "read_own",
  data: { reads: ["D2"], emits: "D2" },
  taint: { produces: false },
  cost: { estSeconds: 1 },
  concurrency: "parallel_safe",
  idempotent: true,
  async run(ctx, input) {
    if (!permitted(ctx, PERM)) return deniedResult(input.metric);
    const env = envFromCtx(ctx);
    switch (input.metric) {
      case "fees_due": {
        const r = await feesDue(env, input);
        if (!r.ok) return { ok: false, metric: input.metric, code: r.code, reason: r.reason.slice(0, 200) };
        const suppressed = isSmall(r.value.enrolmentsWithBalance);
        return { ok: true, metric: "fees_due", suppressed, ...(suppressed ? {} : { value: r.value }), provenance: safeProvenance(r.provenance), lineage: lineageFor(r.provenance) };
      }
      case "fees_overdue": {
        const r = await feesOverdue(env, input);
        if (!r.ok) return { ok: false, metric: input.metric, code: r.code, reason: r.reason.slice(0, 200) };
        const suppressed = isSmall(r.value.enrolmentsOverdue);
        return { ok: true, metric: "fees_overdue", suppressed, ...(suppressed ? {} : { value: r.value }), provenance: safeProvenance(r.provenance), lineage: lineageFor(r.provenance) };
      }
      case "collections": {
        const r = await collections(env, input);
        if (!r.ok) return { ok: false, metric: input.metric, code: r.code, reason: r.reason.slice(0, 200) };
        const suppressed = isSmall(r.value.paymentCount + r.value.refundCount);
        return { ok: true, metric: "collections", suppressed, ...(suppressed ? {} : { value: r.value }), provenance: safeProvenance(r.provenance), lineage: lineageFor(r.provenance) };
      }
    }
  },
  render(o): Card[] {
    return [{ type: "result", title: `Fees: ${o.metric}`, text: o.ok ? (o.suppressed ? "Too few records to show." : JSON.stringify(o.value).slice(0, 600)) : `Not available: ${o.reason}` }];
  },
});
export default metricFeesTool;
