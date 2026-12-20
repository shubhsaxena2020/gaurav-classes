/**
 * DEFERRED, NOT PART OF RELEASE 1. The WP-05 monthly report tools live here, outside the *.tool.ts glob, so they are NOT in the generated tool manifest
 * and cannot be launched. Report delivery (authorizeReportDelivery in ./reports.ts) is deliberately unwired. To enable later: rename this file to
 * src/server/harness/tools/metric-report.tool.ts (fix the imports), run `npm run gen:tools`, and wire authorizeReportDelivery into the download path.
 */
import { z } from "zod";
import { defineHarnessTool } from "../core/tool";
import { attendanceReport, collectionReport, reportEnvelope } from "./reports";
import { envFromCtx } from "./env";
import { LineageSchema, SafeProvenanceSchema, failFor } from "./schemas";
import { deniedResult, failResult, lineageFor, permitted, safeProvenance } from "./tool-util";

const Input = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), batchId: z.string().uuid().optional() });
type In = z.infer<typeof Input>;

/** Each tool's output binds its own metric name to its own report kind (H5-18); the document itself is never part of it. */
const outputFor = <N extends string, K extends "collection_report" | "attendance_report">(name: N, kind: K) =>
  z.union([
    z.object({ ok: z.literal(true), metric: z.literal(name), kind: z.literal(kind), title: z.string().max(120), blocks: z.number(), digest: z.string().max(64).regex(/^[0-9a-f]{64}$/), provenance: SafeProvenanceSchema, lineage: LineageSchema }).strict(),
    failFor(name),
  ]);

const make = <N extends string, K extends "collection_report" | "attendance_report">(name: N, kind: K, perm: string, description: string, build: typeof collectionReport) => {
  const Output = outputFor(name, kind);
  type Out = z.infer<typeof Output>;
  return defineHarnessTool<In, Out>({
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
      if (!r.ok) return failResult(name, r);
      // The document itself stays server-side (private report). The model gets a handle-like summary: what was built and the digest of the exact snapshot.
      const env = reportEnvelope(r.value);
      return { ok: true as const, metric: name, kind, title: r.value.title.slice(0, 120), blocks: env.doc.blocks.length, digest: env.digest, provenance: safeProvenance(r.provenance), lineage: lineageFor(r.provenance) };
    },
  });
};

/** Fixed monthly reports. The collection report needs fees.view (teachers never get it); the attendance report is role-scoped. The document is never returned to the model. */
export const metricReportCollectionTool = make("metric_report_collection", "collection_report", "fees.view", "Build the fixed monthly fee collection report (kept server-side for rendering). Admins only.", collectionReport);
export const metricReportAttendanceTool = make("metric_report_attendance", "attendance_report", "attendance.mark", "Build the fixed monthly attendance report (kept server-side for rendering). Teachers get only their own batches.", attendanceReport);
export const tools = [metricReportCollectionTool, metricReportAttendanceTool];
