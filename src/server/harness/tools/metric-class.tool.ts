import { z } from "zod";
import { defineHarnessTool, type Card } from "../core/tool";
import { absenceStreaks, attendanceRate, batchFill, testScoreTrend } from "../analysis/metrics";
import { envFromCtx } from "../analysis/env";
import { AttendanceValue, FillValue, StreaksValue, TrendValue, failFor, okVariant } from "../analysis/schemas";
import { deniedResult, failResult, isSmall, lineageFor, permitted, safeProvenance } from "../analysis/tool-util";
import { IsoDate } from "../analysis/types";

const Batch = z.string().uuid().optional();
const Input = z.discriminatedUnion("metric", [
  z.object({ metric: z.literal("attendance_rate"), from: IsoDate, to: IsoDate, batchId: Batch }),
  z.object({ metric: z.literal("absence_streaks"), minDays: z.number().int().min(1).max(60).optional(), batchId: Batch }),
  z.object({ metric: z.literal("test_score_trend"), days: z.number().int().min(1).max(180).optional(), batchId: Batch }),
  z.object({ metric: z.literal("batch_fill"), batchId: Batch }),
]);
type In = z.infer<typeof Input>;
const Output = z.union([okVariant("attendance_rate", AttendanceValue), okVariant("absence_streaks", StreaksValue), okVariant("test_score_trend", TrendValue), okVariant("batch_fill", FillValue), failFor("attendance_rate", "absence_streaks", "test_score_trend", "batch_fill")]);
type Out = z.infer<typeof Output>;
const PERM = "attendance.mark";

/**
 * Class metrics for staff, private (D2) and minimal: TOTALS only: no per-batch rows (a one-student batch could be singled out), no student rows, batch ids or names. A teacher
 * gets only the batches they teach (assignment is re-checked inside every SQL statement). A group of 1 or 2 is suppressed, and a suppressed answer carries no counts. Student-level lists
 * (who is absent, who scored low) are available only to the server-side panel.
 */
export const metricClassTool = defineHarnessTool<In, Out>({
  name: "metric_class",
  description: "Exact class metrics with provenance: attendance rate, how many students have an absence streak, test score trend and batch fill. Teachers see only their own batches. Small groups are suppressed.",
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
    const shown = <M extends string, V>(metric: M, suppressed: boolean, value: V, p: Parameters<typeof safeProvenance>[0]) =>
      suppressed
        ? ({ ok: true as const, metric, suppressed: true as const, provenance: safeProvenance(p, true), lineage: lineageFor(p, true) })
        : ({ ok: true as const, metric, suppressed: false as const, value, provenance: safeProvenance(p), lineage: lineageFor(p) });
    switch (input.metric) {
      case "attendance_rate": {
        const r = await attendanceRate(env, input);
        if (!r.ok) return failResult("attendance_rate", r);
        const v = r.value;
        return shown("attendance_rate", isSmall(v.students), { classes: v.classes, absent: v.absent, late: v.late, leave: v.leave, medical: v.medical, ratePercent: v.ratePercent, students: v.students, sheets: v.sheets }, r.provenance);
      }
      case "absence_streaks": {
        const r = await absenceStreaks(env, input);
        if (!r.ok) return failResult("absence_streaks", r);
        return shown("absence_streaks", isSmall(r.value.total), { minDays: r.value.minDays, lookbackDays: r.value.lookbackDays, total: r.value.total }, r.provenance);
      }
      case "test_score_trend": {
        const r = await testScoreTrend(env, input);
        if (!r.ok) return failResult("test_score_trend", r);
        const v = r.value;
        return shown("test_score_trend", isSmall(v.current.attempts) || isSmall(v.previous.attempts), { current: v.current, previous: v.previous, deltaPoints: v.deltaPoints }, r.provenance);
      }
      case "batch_fill": {
        const r = await batchFill(env, input);
        if (!r.ok) return failResult("batch_fill", r);
        const v = r.value;
        return shown("batch_fill", isSmall(v.totalEnrolled), { totalCapacity: v.totalCapacity, totalEnrolled: v.totalEnrolled, fillPercent: v.fillPercent }, r.provenance);
      }
    }
  },
  render(o): Card[] {
    return [{ type: "result", title: `Class: ${o.metric}`, text: o.ok ? (o.suppressed ? "Too few records to show." : JSON.stringify(o.value).slice(0, 600)) : `Not available: ${o.reason}` }];
  },
});
export default metricClassTool;
