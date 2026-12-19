import { z } from "zod";
import { defineHarnessTool, type Card } from "../core/tool";
import { absenceStreaks, attendanceRate, batchFill, testScoreTrend } from "../analysis/metrics";
import { envFromCtx } from "../analysis/env";
import { AttendanceValue, FillValue, StreaksValue, TrendValue, failVariant, okVariant } from "../analysis/schemas";
import { batchLabel, deniedResult, isSmall, lineageFor, permitted, safeProvenance } from "../analysis/tool-util";
import { IsoDate } from "../analysis/types";

const Batch = z.string().uuid().optional();
const Input = z.discriminatedUnion("metric", [
  z.object({ metric: z.literal("attendance_rate"), from: IsoDate, to: IsoDate, batchId: Batch }),
  z.object({ metric: z.literal("absence_streaks"), minDays: z.number().int().min(1).max(60).optional(), batchId: Batch }),
  z.object({ metric: z.literal("test_score_trend"), days: z.number().int().min(1).max(180).optional(), batchId: Batch }),
  z.object({ metric: z.literal("batch_fill"), batchId: Batch }),
]);
type In = z.infer<typeof Input>;
const Output = z.union([okVariant("attendance_rate", AttendanceValue), okVariant("absence_streaks", StreaksValue), okVariant("test_score_trend", TrendValue), okVariant("batch_fill", FillValue), failVariant]);
type Out = z.infer<typeof Output>;
const PERM = "attendance.mark";
const fail = (metric: string, r: { code: "denied" | "invalid"; reason: string }) => ({ ok: false as const, metric, code: r.code, reason: r.reason.slice(0, 200) });

/**
 * Class metrics for staff, private (D2) and minimal: aggregates with server-owned "Batch n" labels, NO student rows, batch ids or names. A teacher
 * gets only the batches they teach (assignment is re-checked inside every SQL statement). Counts of 1 or 2 are suppressed. Student-level lists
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
    switch (input.metric) {
      case "attendance_rate": {
        const r = await attendanceRate(env, input);
        if (!r.ok) return fail(input.metric, r);
        const v = r.value;
        const suppressed = isSmall(v.students);
        return { ok: true, metric: "attendance_rate", suppressed, ...(suppressed ? {} : { value: { classes: v.classes, absent: v.absent, late: v.late, leave: v.leave, medical: v.medical, ratePercent: v.ratePercent, students: v.students, sheets: v.sheets, batchesTruncated: v.batchesTruncated, perBatch: v.perBatch.map((b, i) => ({ label: batchLabel(i), classes: b.classes, absent: b.absent, ratePercent: b.ratePercent })) } }), provenance: safeProvenance(r.provenance), lineage: lineageFor(r.provenance) };
      }
      case "absence_streaks": {
        const r = await absenceStreaks(env, input);
        if (!r.ok) return fail(input.metric, r);
        const suppressed = isSmall(r.value.total);
        return { ok: true, metric: "absence_streaks", suppressed, ...(suppressed ? {} : { value: { minDays: r.value.minDays, lookbackDays: r.value.lookbackDays, total: r.value.total } }), provenance: safeProvenance(r.provenance), lineage: lineageFor(r.provenance) };
      }
      case "test_score_trend": {
        const r = await testScoreTrend(env, input);
        if (!r.ok) return fail(input.metric, r);
        const v = r.value;
        const suppressed = isSmall(v.current.attempts) || isSmall(v.previous.attempts);
        return { ok: true, metric: "test_score_trend", suppressed, ...(suppressed ? {} : { value: { current: v.current, previous: v.previous, deltaPoints: v.deltaPoints, batchesTruncated: v.batchesTruncated, perBatch: v.perBatch.map((b, i) => ({ label: batchLabel(i), attempts: b.attempts, avgPercent: b.avgPercent, previousAvgPercent: b.previousAvgPercent })) } }), provenance: safeProvenance(r.provenance), lineage: lineageFor(r.provenance) };
      }
      case "batch_fill": {
        const r = await batchFill(env, input);
        if (!r.ok) return fail(input.metric, r);
        const v = r.value;
        const suppressed = isSmall(v.totalEnrolled);
        return { ok: true, metric: "batch_fill", suppressed, ...(suppressed ? {} : { value: { totalCapacity: v.totalCapacity, totalEnrolled: v.totalEnrolled, fillPercent: v.fillPercent, batchesTruncated: v.batchesTruncated, batches: v.batches.map((b, i) => ({ label: batchLabel(i), capacity: b.capacity, enrolled: b.enrolled, fillPercent: b.fillPercent })) } }), provenance: safeProvenance(r.provenance), lineage: lineageFor(r.provenance) };
      }
    }
  },
  render(o): Card[] {
    return [{ type: "result", title: `Class: ${o.metric}`, text: o.ok ? (o.suppressed ? "Too few records to show." : JSON.stringify(o.value).slice(0, 600)) : `Not available: ${o.reason}` }];
  },
});
export default metricClassTool;
