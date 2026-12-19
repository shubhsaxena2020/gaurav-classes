import { z } from "zod";
import { createHash } from "node:crypto";
import { defineHarnessTool, type Card } from "../core/tool";
import { absenceStreaks, attendanceRate, batchFill, collections, feesDue, feesOverdue, testScoreTrend } from "../analysis/metrics";
import { needsAttention } from "../analysis/exceptions";
import { attendanceReport, collectionReport } from "../analysis/reports";
import { envFromCtx } from "../analysis/env";
import { IsoDate } from "../analysis/types";

/** Run-scoped alias for a student id (stub of the WP-06a tokeniser: same inputs, no reverse map here). */
const alias = (runId: string | undefined, id: string) => `stu_${createHash("sha256").update(`${runId ?? "norun"}:${id}`).digest("hex").slice(0, 10)}`;

const Batch = z.string().uuid().optional();
const Input = z.discriminatedUnion("metric", [
  z.object({ metric: z.literal("fees_due"), batchId: Batch }),
  z.object({ metric: z.literal("fees_overdue"), batchId: Batch }),
  z.object({ metric: z.literal("collections"), from: IsoDate, to: IsoDate, batchId: Batch }),
  z.object({ metric: z.literal("attendance_rate"), from: IsoDate, to: IsoDate, batchId: Batch }),
  z.object({ metric: z.literal("absence_streaks"), minDays: z.number().int().min(1).max(60).optional(), batchId: Batch }),
  z.object({ metric: z.literal("test_score_trend"), days: z.number().int().min(1).max(180).optional(), batchId: Batch }),
  z.object({ metric: z.literal("batch_fill"), batchId: Batch }),
]);
export type MetricQueryInput = z.infer<typeof Input>;

const Output = z.object({
  ok: z.boolean(),
  metric: z.string().max(40),
  code: z.enum(["denied", "invalid"]).optional(),
  reason: z.string().max(200).optional(),
  /** Numbers and aggregates only; any student rows carry run-scoped aliases, never names or phones. */
  value: z.record(z.string().max(40), z.unknown()).optional(),
  provenance: z.unknown().optional(),
});
type Out = z.infer<typeof Output>;

export const metricQueryTool = defineHarnessTool<MetricQueryInput, Out>({
  name: "metric_query",
  description: "Compute one vetted centre metric (fees due/overdue, collections, attendance rate, absence streaks, test score trend, batch fill). Returns exact numbers with provenance. Teachers: own batches, no fee metrics.",
  version: 1,
  perm: "assistant.use",
  input: Input as z.ZodType<MetricQueryInput>,
  output: Output,
  capability: "read_own",
  data: { reads: ["D1", "D2"], emits: "D2" },
  taint: { produces: false },
  cost: { estSeconds: 1 },
  concurrency: "parallel_safe",
  idempotent: true,
  async run(ctx, input) {
    const env = envFromCtx(ctx);
    const out = await (async () => {
      switch (input.metric) {
        case "fees_due": return feesDue(env, input);
        case "fees_overdue": return feesOverdue(env, input);
        case "collections": return collections(env, input);
        case "attendance_rate": return attendanceRate(env, input);
        case "absence_streaks": return absenceStreaks(env, input);
        case "test_score_trend": return testScoreTrend(env, input);
        case "batch_fill": return batchFill(env, input);
      }
    })();
    if (!out.ok) return { ok: false, metric: input.metric, code: out.code, reason: out.reason.slice(0, 200) };
    let value = out.value as unknown as Record<string, unknown>;
    if (input.metric === "absence_streaks") {
      const v = out.value as { rows: { studentId: string; streakDays: number; batchName: string; lastClassOn: string }[] };
      value = { ...v, rows: v.rows.map((r) => ({ student: alias(ctx.runId, r.studentId), streakDays: r.streakDays, batch: r.batchName.slice(0, 60), lastClassOn: r.lastClassOn })) };
    }
    return { ok: true, metric: input.metric, value, provenance: out.provenance };
  },
  render(o): Card[] {
    return [{ type: "result", title: `Metric: ${o.metric}`, text: o.ok ? JSON.stringify(o.value).slice(0, 600) : `Not available: ${o.reason ?? o.code}` }];
  },
});

// Needs-attention panel and fixed reports as tools (aliases only; the UI panel calls the analysis functions directly for names).
const NA = z.object({ limit: z.number().int().min(1).max(50).optional() });
export const needsAttentionTool = defineHarnessTool({
  name: "needs_attention",
  description: "List the centre's actionable exceptions: overdue fees, unpaid after reminder, students absent 3+ days, low latest test scores. Students appear as aliases.",
  version: 1,
  perm: "assistant.use",
  input: NA,
  output: z.object({
    denied: z.array(z.string().max(40)).max(8),
    lists: z.array(z.object({ kind: z.string().max(40), total: z.number(), items: z.array(z.object({ student: z.string().max(20), batch: z.string().max(60), amountPaise: z.number().optional(), days: z.number().optional(), action: z.string().max(40) })).max(50), provenance: z.unknown() })).max(8),
  }),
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
      lists: r.lists.map((l) => ({ kind: l.kind, total: l.total, provenance: l.provenance, items: l.items.map((i) => ({ student: alias(ctx.runId, i.studentId), batch: i.batchName.slice(0, 60), amountPaise: i.amountPaise, days: i.days, action: i.action.kind })) })),
    };
  },
});

const Rep = z.object({ report: z.enum(["collection", "attendance"]), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), batchId: Batch });
export const metricReportTool = defineHarnessTool({
  name: "metric_report",
  description: "Build the fixed monthly collection or attendance report as a document spec (rendered by the document tools).",
  version: 1,
  perm: "assistant.use",
  input: Rep,
  output: z.object({ ok: z.boolean(), reason: z.string().max(200).optional(), doc: z.unknown().optional() }),
  capability: "compute",
  data: { reads: ["D1", "D2"], emits: "D2" },
  taint: { produces: false },
  cost: { estSeconds: 1 },
  concurrency: "parallel_safe",
  idempotent: true,
  async run(ctx, input) {
    const env = envFromCtx(ctx);
    const r = input.report === "collection" ? await collectionReport(env, input) : await attendanceReport(env, input);
    return r.ok ? { ok: true, doc: r.value } : { ok: false, reason: r.reason.slice(0, 200) };
  },
});

export const tools = [metricQueryTool, needsAttentionTool, metricReportTool];
export default metricQueryTool;
