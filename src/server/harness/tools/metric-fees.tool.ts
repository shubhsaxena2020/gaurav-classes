import { z } from "zod";
import { defineHarnessTool, type Card } from "../core/tool";
import { collections, feesDue, feesOverdue } from "../analysis/metrics";
import { envFromCtx } from "../analysis/env";
import { CollectionsValue, FeesDueValue, FeesOverdueValue, metricResult } from "../analysis/schemas";
import { deniedResult, lineageFor, permitted, redact } from "../analysis/tool-util";
import { IsoDate } from "../analysis/types";

const Batch = z.string().uuid().optional();
const Input = z.discriminatedUnion("metric", [
  z.object({ metric: z.literal("fees_due"), batchId: Batch }),
  z.object({ metric: z.literal("fees_overdue"), batchId: Batch }),
  z.object({ metric: z.literal("collections"), from: IsoDate, to: IsoDate, batchId: Batch }),
]);
type In = z.infer<typeof Input>;
const Output = metricResult(z.union([FeesDueValue, FeesOverdueValue, CollectionsValue]));
type Out = z.infer<typeof Output>;
const PERM = "fees.view";

/** Fee metrics. Permission fees.view: teachers are dropped at offer time and denied again here at execute time. */
export const metricFeesTool = defineHarnessTool<In, Out>({
  name: "metric_fees",
  description: "Exact fee numbers with provenance: fees due, fees overdue, and collections for a date window (IST). Admins only; never available to teachers.",
  version: 1,
  perm: PERM,
  input: Input as z.ZodType<In>,
  output: Output,
  capability: "read_own",
  data: { reads: ["D2"], emits: "D1" },
  taint: { produces: false },
  cost: { estSeconds: 1 },
  concurrency: "parallel_safe",
  idempotent: true,
  async run(ctx, input) {
    if (!permitted(ctx, PERM)) return deniedResult(input.metric);
    const env = envFromCtx(ctx);
    const r = input.metric === "fees_due" ? await feesDue(env, input) : input.metric === "fees_overdue" ? await feesOverdue(env, input) : await collections(env, input);
    if (!r.ok) return { ok: false, metric: input.metric, code: r.code, reason: r.reason.slice(0, 200) };
    return { ok: true, metric: input.metric, value: r.value, provenance: redact(r.provenance), lineage: lineageFor(r.provenance) } as Out;
  },
  render(o): Card[] {
    return [{ type: "result", title: `Fees: ${o.metric}`, text: o.ok ? JSON.stringify(o.value).slice(0, 600) : `Not available: ${o.reason ?? o.code}` }];
  },
});
export default metricFeesTool;
