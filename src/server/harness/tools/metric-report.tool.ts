import { z } from "zod";
import { defineHarnessTool } from "../core/tool";
import { attendanceReport, collectionReport, reportEnvelope } from "../analysis/reports";
import { envFromCtx } from "../analysis/env";
import { LineageSchema, SafeProvenanceSchema, failVariant } from "../analysis/schemas";
import { deniedResult, lineageFor, permitted, safeProvenance } from "../analysis/tool-util";

const Input = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), batchId: z.string().uuid().optional() });
const Output = z.union([
  z.object({ ok: z.literal(true), metric: z.string().max(48), kind: z.enum(["collection_report", "attendance_report"]), title: z.string().max(120), blocks: z.number(), digest: z.string().max(64).regex(/^[0-9a-f]{64}$/), provenance: SafeProvenanceSchema, lineage: LineageSchema }),
  failVariant,
]);
type In = z.infer<typeof Input>;
type Out = z.infer<typeof Output>;

const make = (name: string, perm: string, description: string, build: typeof collectionReport) =>
  defineHarnessTool<In, Out>({
    name, description, version: 2, perm,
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
      // The document itself stays server-side (private report). The model gets a handle-like summary: what was built and the digest of the exact snapshot.
      const env = reportEnvelope(r.value);
      return { ok: true, metric: name, kind: r.value.kind, title: r.value.title.slice(0, 120), blocks: env.doc.blocks.length, digest: env.digest, provenance: safeProvenance(r.provenance), lineage: lineageFor(r.provenance) };
    },
  });

/** Fixed monthly reports. The collection report needs fees.view (teachers never get it); the attendance report is role-scoped. The document is never returned to the model. */
export const metricReportCollectionTool = make("metric_report_collection", "fees.view", "Build the fixed monthly fee collection report (kept server-side for rendering). Admins only.", collectionReport);
export const metricReportAttendanceTool = make("metric_report_attendance", "attendance.mark", "Build the fixed monthly attendance report (kept server-side for rendering). Teachers get only their own batches.", attendanceReport);
export const tools = [metricReportCollectionTool, metricReportAttendanceTool];
