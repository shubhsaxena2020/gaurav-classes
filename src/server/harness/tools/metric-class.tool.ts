import { z } from "zod";
import { defineHarnessTool, type Card } from "../core/tool";
import { absenceStreaks, attendanceRate, batchFill, testScoreTrend } from "../analysis/metrics";
import { envFromCtx } from "../analysis/env";
import { AttendanceValue, FillValue, StreaksValue, TrendValue, metricResult } from "../analysis/schemas";
import { alias, deniedResult, lineageFor, permitted, redact } from "../analysis/tool-util";
import { IsoDate } from "../analysis/types";

const Batch = z.string().uuid().optional();
const Input = z.discriminatedUnion("metric", [
  z.object({ metric: z.literal("attendance_rate"), from: IsoDate, to: IsoDate, batchId: Batch }),
  z.object({ metric: z.literal("absence_streaks"), minDays: z.number().int().min(1).max(60).optional(), batchId: Batch }),
  z.object({ metric: z.literal("test_score_trend"), days: z.number().int().min(1).max(180).optional(), batchId: Batch }),
  z.object({ metric: z.literal("batch_fill"), batchId: Batch }),
]);
type In = z.infer<typeof Input>;
const Output = metricResult(z.union([AttendanceValue, StreaksValue, TrendValue, FillValue]));
type Out = z.infer<typeof Output>;
const PERM = "attendance.mark";

/** Class metrics for staff. A teacher gets only the batches they teach (resolved from the database at execute time); other batches are denied. */
export const metricClassTool = defineHarnessTool<In, Out>({
  name: "metric_class",
  description: "Exact class metrics with provenance: attendance rate, absence streaks, test score trend and batch fill. Teachers see only their own batches. Students appear as aliases.",
  version: 1,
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
    let value: unknown;
    let provenance;
    switch (input.metric) {
      case "attendance_rate": { const r = await attendanceRate(env, input); if (!r.ok) return fail(input.metric, r); value = r.value; provenance = r.provenance; break; }
      case "test_score_trend": { const r = await testScoreTrend(env, input); if (!r.ok) return fail(input.metric, r); value = r.value; provenance = r.provenance; break; }
      case "batch_fill": { const r = await batchFill(env, input); if (!r.ok) return fail(input.metric, r); value = r.value; provenance = r.provenance; break; }
      case "absence_streaks": {
        const r = await absenceStreaks(env, input);
        if (!r.ok) return fail(input.metric, r);
        value = { minDays: r.value.minDays, lookbackDays: r.value.lookbackDays, total: r.value.total, rows: r.value.rows.map((x) => ({ student: alias(ctx.runId, x.studentId), streakDays: x.streakDays, batch: x.batchName.slice(0, 120), lastClassOn: x.lastClassOn })) };
        provenance = r.provenance;
        break;
      }
    }
    return { ok: true, metric: input.metric, value, provenance: redact(provenance), lineage: lineageFor(provenance) } as Out;
  },
  render(o): Card[] {
    return [{ type: "result", title: `Class: ${o.metric}`, text: o.ok ? JSON.stringify(o.value).slice(0, 600) : `Not available: ${o.reason ?? o.code}` }];
  },
});
const fail = (metric: string, r: { code: "denied" | "invalid"; reason: string }) => ({ ok: false as const, metric, code: r.code, reason: r.reason.slice(0, 200) });
export default metricClassTool;
