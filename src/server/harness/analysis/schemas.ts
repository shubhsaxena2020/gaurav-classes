/**
 * Output schemas for the model-facing metric tools. Concrete (no unknown), every string bounded, so they pass the registry lint, and
 * deliberately MINIMAL (H5-01, H5-02, H5N-01, H5N-02): TOTALS only (no per-batch, per-day or per-mode breakdown that could expose a small group),
 * no batch names or ids, no student rows, no row ids. A suppressed answer carries NO value, NO row counts in provenance and NO counts in lineage
 * (the schema forbids them). Student-level and exact private detail stay in the server-side API (the owner panel reads it directly).
 * One outcome per metric binds the metric key to its value shape, and `suppressed` decides whether a value must (false) or must not (true) be present (H5-18).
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
/** Provenance of a suppressed answer: the same, but with no source row counts at all. */
export const SuppressedProvenanceSchema = SafeProvenanceSchema.extend({ sources: z.array(z.object({ table: s(40), rows: int })).max(0) });
/** Mirrors core `Lineage`: where the numbers came from, as counts. */
export const LineageSchema = z.object({ label: z.enum(["trusted", "semi", "untrusted"]), data: z.enum(DATA_CLASSES), from: z.array(s(90)).max(12) });

const paise = int;
export const FeesDueValue = z.object({ outstandingPaise: paise, studentsWithBalance: int, enrolmentsWithBalance: int });
export const FeesOverdueValue = z.object({ overduePaise: paise, studentsOverdue: int, enrolmentsOverdue: int });
export const CollectionsValue = z.object({ receivedPaise: paise, refundedPaise: paise, netPaise: paise, paymentCount: int, refundCount: int });
export const AttendanceValue = z.object({ classes: int, absent: int, late: int, leave: int, medical: int, ratePercent: int.nullable(), students: int, sheets: int });
export const StreaksValue = z.object({ minDays: int, lookbackDays: int, total: int });
const Avg = z.object({ attempts: int, avgPercent: int.nullable() });
export const TrendValue = z.object({ current: Avg, previous: Avg, deltaPoints: int.nullable() });
export const FillValue = z.object({ totalCapacity: int, totalEnrolled: int, fillPercent: int.nullable() });

/** Lineage of a suppressed answer: the metric id only, no counts. */
export const SuppressedLineageSchema = LineageSchema.extend({ from: z.array(s(90)).max(1) });

/** One success outcome bound to its metric key: shown (`suppressed: false`, value REQUIRED) or suppressed (no value, no counts anywhere). */
export const okVariant = <M extends string, V extends z.ZodType>(metric: M, value: V) =>
  z.union([
    z.object({ ok: z.literal(true), metric: z.literal(metric), suppressed: z.literal(true), provenance: SuppressedProvenanceSchema, lineage: SuppressedLineageSchema }).strict(),
    z.object({ ok: z.literal(true), metric: z.literal(metric), suppressed: z.literal(false), value, provenance: SafeProvenanceSchema, lineage: LineageSchema }).strict(),
  ]);
/** The shared failure outcome, bound to the metric names ONE tool can fail for. */
export const failFor = <M extends [string, ...string[]]>(...metrics: M) =>
  z.object({ ok: z.literal(false), metric: z.enum(metrics), code: z.enum(["denied", "invalid", "unavailable"]), reason: s(200) });
