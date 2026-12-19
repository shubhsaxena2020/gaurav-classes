/**
 * Output schemas for the model-facing metric tools. Concrete (no unknown), every string bounded, so they pass the registry lint, and
 * deliberately MINIMAL (H5-01, H5-02): aggregates only, server-owned safe labels instead of batch names or ids, no student rows, no scope ids,
 * no row ids, and small counts (1 or 2) are suppressed. Student-level and exact private detail stay in the server-side API (the owner panel
 * reads it directly). One discriminated outcome per metric binds the metric key to its value shape (H5-18).
 */
import { z } from "zod";
import { DATA_CLASSES } from "../core/ids";

const s = (n: number) => z.string().max(n);
const date = s(10);
const int = z.number();

/** Provenance as the model may see it: which definition, window, as-of, row COUNTS, role. No ids. */
export const SafeProvenanceSchema = z.object({
  metric: s(48), version: int, asOf: date,
  window: z.object({ from: date, to: date, tz: s(20) }).nullable(),
  scope: z.object({ role: s(20), branches: z.union([z.literal("all"), z.number()]), restrictedToBatches: z.boolean() }),
  sources: z.array(z.object({ table: s(40), rows: int })).max(6),
  definition: s(700),
});
/** Mirrors core `Lineage`: where the numbers came from, as counts. */
export const LineageSchema = z.object({ label: z.enum(["trusted", "semi", "untrusted"]), data: z.enum(DATA_CLASSES), from: z.array(s(90)).max(12) });

const paise = int;
export const FeesDueValue = z.object({ outstandingPaise: paise, studentsWithBalance: int, enrolmentsWithBalance: int });
export const FeesOverdueValue = z.object({ overduePaise: paise, studentsOverdue: int, enrolmentsOverdue: int });
export const CollectionsValue = z.object({
  receivedPaise: paise, refundedPaise: paise, netPaise: paise, paymentCount: int, refundCount: int,
  byMode: z.array(z.object({ mode: s(12), netPaise: paise })).max(8),
  byDay: z.array(z.object({ day: date, receivedPaise: paise, refundedPaise: paise, netPaise: paise })).max(370),
});
export const AttendanceValue = z.object({
  classes: int, absent: int, late: int, leave: int, medical: int, ratePercent: int.nullable(), students: int, sheets: int, batchesTruncated: z.boolean(),
  perBatch: z.array(z.object({ label: s(20), classes: int, absent: int, ratePercent: int.nullable() })).max(200),
});
export const StreaksValue = z.object({ minDays: int, lookbackDays: int, total: int });
const Avg = z.object({ attempts: int, avgPercent: int.nullable() });
export const TrendValue = z.object({
  current: Avg, previous: Avg, deltaPoints: int.nullable(), batchesTruncated: z.boolean(),
  perBatch: z.array(z.object({ label: s(20), attempts: int, avgPercent: int.nullable(), previousAvgPercent: int.nullable() })).max(200),
});
export const FillValue = z.object({
  totalCapacity: int, totalEnrolled: int, fillPercent: int.nullable(), batchesTruncated: z.boolean(),
  batches: z.array(z.object({ label: s(20), capacity: int, enrolled: int, fillPercent: int.nullable() })).max(200),
});

/** One success variant bound to its metric key, plus the shared denied/invalid variant. */
export const okVariant = <M extends string, V extends z.ZodType>(metric: M, value: V) =>
  z.object({ ok: z.literal(true), metric: z.literal(metric), suppressed: z.boolean(), value: value.optional(), provenance: SafeProvenanceSchema, lineage: LineageSchema });
export const failVariant = z.object({ ok: z.literal(false), metric: s(48), code: z.enum(["denied", "invalid"]), reason: s(200) });
