import { z } from "zod";
import { defineHarnessTool } from "../core/tool";
import { attendanceReport, collectionReport } from "../analysis/reports";
import { envFromCtx } from "../analysis/env";
import { LineageSchema, ReportDocSchema } from "../analysis/schemas";
import { deniedResult, lineageFor, permitted, redact } from "../analysis/tool-util";

const Input = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), batchId: z.string().uuid().optional() });
const Output = z.object({ ok: z.boolean(), metric: z.string().max(48), code: z.enum(["denied", "invalid"]).optional(), reason: z.string().max(200).optional(), doc: ReportDocSchema.optional(), lineage: LineageSchema.optional() });
type In = z.infer<typeof Input>;
type Out = z.infer<typeof Output>;

const make = (name: string, perm: string, description: string, build: typeof collectionReport) =>
  defineHarnessTool<In, Out>({
    name, description, version: 1, perm,
    input: Input, output: Output,
    capability: "compute",
    data: { reads: ["D2"], emits: "D2" },
    taint: { produces: false },
    cost: { estSeconds: 1 },
    concurrency: "parallel_safe",
    idempotent: true,
    async run(ctx, input) {
      if (!permitted(ctx, perm)) return deniedResult(name);
      const r = await build(envFromCtx(ctx), input);
      if (!r.ok) return { ok: false, metric: name, code: r.code, reason: r.reason.slice(0, 200) };
      return { ok: true, metric: name, doc: { ...r.value, provenance: redact(r.value.provenance) }, lineage: lineageFor(r.provenance) };
    },
  });

/** Fixed monthly reports as document data for the WP-03 renderer. The collection report needs fees.view (teachers never get it); the attendance report is per-role scoped. */
export const metricReportCollectionTool = make("metric_report_collection", "fees.view", "Build the fixed monthly fee collection report as a document spec. Admins only.", collectionReport);
export const metricReportAttendanceTool = make("metric_report_attendance", "attendance.mark", "Build the fixed monthly attendance report as a document spec. Teachers get only their own batches.", attendanceReport);
export const tools = [metricReportCollectionTool, metricReportAttendanceTool];
