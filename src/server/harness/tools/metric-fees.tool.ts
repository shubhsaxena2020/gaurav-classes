import { z } from "zod";
import { defineHarnessTool, type Card } from "../core/tool";
import { collections, feesDue, feesOverdue } from "../analysis/metrics";
import { envFromCtx } from "../analysis/env";
import { CollectionsValue, FeesDueValue, FeesOverdueValue, failFor, okVariant } from "../analysis/schemas";
import { deniedResult, failResult, isSmall, lineageFor, permitted, safeProvenance } from "../analysis/tool-util";
import { IsoDate } from "../analysis/types";

const Batch = z.string().uuid().optional();
const Input = z.discriminatedUnion("metric", [
  z.object({ metric: z.literal("fees_due"), batchId: Batch }),
  z.object({ metric: z.literal("fees_overdue"), batchId: Batch }),
  z.object({ metric: z.literal("collections"), from: IsoDate, to: IsoDate, batchId: Batch }),
]);
type In = z.infer<typeof Input>;
const Output = z.union([okVariant("fees_due", FeesDueValue), okVariant("fees_overdue", FeesOverdueValue), okVariant("collections", CollectionsValue), failFor("fees_due", "fees_overdue", "collections")]);
type Out = z.infer<typeof Output>;
const PERM = "fees.view";

/**
 * Fee metrics. Private (D2): the serializer denies them to a provider unless a field is individually approved, so nothing here reaches a model by
 * default. Permission fees.view: teachers are dropped at offer time and denied again here at execute time. A group of 1 or 2 is suppressed, and a suppressed answer carries no counts.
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
    const shown = <M extends "fees_due" | "fees_overdue" | "collections", V>(metric: M, suppressed: boolean, value: V, p: Parameters<typeof safeProvenance>[0]) =>
      suppressed
        ? ({ ok: true as const, metric, suppressed: true as const, provenance: safeProvenance(p, true), lineage: lineageFor(p, true) })
        : ({ ok: true as const, metric, suppressed: false as const, value, provenance: safeProvenance(p), lineage: lineageFor(p) });
    switch (input.metric) {
      case "fees_due": {
        const r = await feesDue(env, input);
        if (!r.ok) return failResult("fees_due", r);
        // Small is judged on distinct students AND enrolments, so neither count can expose a group of 1 or 2 people.
        return shown("fees_due", isSmall(r.value.enrolmentsWithBalance) || isSmall(r.value.studentsWithBalance), r.value, r.provenance);
      }
      case "fees_overdue": {
        const r = await feesOverdue(env, input);
        if (!r.ok) return failResult("fees_overdue", r);
        return shown("fees_overdue", isSmall(r.value.enrolmentsOverdue) || isSmall(r.value.studentsOverdue), r.value, r.provenance);
      }
      case "collections": {
        const r = await collections(env, input);
        if (!r.ok) return failResult("collections", r);
        const { receivedPaise, refundedPaise, netPaise, paymentCount, refundCount } = r.value;
        // Totals only (no per-day or per-mode rows, which could single out one transaction); each leg is judged on its own count, so a lone refund is hidden too.
        return shown("collections", isSmall(paymentCount) || isSmall(refundCount), { receivedPaise, refundedPaise, netPaise, paymentCount, refundCount }, r.provenance);
      }
    }
  },
  render(o): Card[] {
    return [{ type: "result", title: `Fees: ${o.metric}`, text: o.ok ? (o.suppressed ? "Too few records to show." : JSON.stringify(o.value).slice(0, 600)) : `Not available: ${o.reason}` }];
  },
});
export default metricFeesTool;
