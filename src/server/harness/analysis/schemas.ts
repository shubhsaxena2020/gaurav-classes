/** Output schemas for the metric tools. Concrete (no unknown), every string bounded, so they pass the registry's output lint. */
import { z } from "zod";
import { DATA_CLASSES } from "../core/ids";

const s = (n: number) => z.string().max(n);
const date = s(10);
const int = z.number();

export const ProvenanceSchema = z.object({
  metric: s(48), version: int, asOf: date,
  window: z.object({ from: date, to: date, tz: s(20) }).nullable(),
  scope: z.object({ branchIds: z.union([z.literal("all"), z.array(z.string().uuid()).max(100)]), batchIds: z.array(z.string().uuid()).max(500).nullable(), role: s(20) }),
  sources: z.array(z.object({ table: s(40), rows: int, ids: z.array(s(40)).max(50), truncated: z.boolean() })).max(6),
  definition: s(600),
});
/** Mirrors core `Lineage`: where the numbers came from, outside the model. */
export const LineageSchema = z.object({ label: z.enum(["trusted", "semi", "untrusted"]), data: z.enum(DATA_CLASSES), from: z.array(s(90)).max(120) });

const paise = int;
export const FeesDueValue = z.object({ outstandingPaise: paise, studentsWithBalance: int, enrolmentsWithBalance: int });
export const FeesOverdueValue = z.object({ overduePaise: paise, studentsOverdue: int, enrolmentsOverdue: int });
export const CollectionsValue = z.object({
  receivedPaise: paise, refundedPaise: paise, netPaise: paise, paymentCount: int, refundCount: int,
  byMode: z.array(z.object({ mode: s(12), netPaise: paise })).max(8),
  byDay: z.array(z.object({ day: date, receivedPaise: paise, refundedPaise: paise, netPaise: paise })).max(370),
});
export const AttendanceValue = z.object({
  classes: int, absent: int, late: int, leave: int, medical: int, ratePercent: int.nullable(), students: int,
  perBatch: z.array(z.object({ batchId: z.string().uuid(), batchName: s(120), classes: int, absent: int, ratePercent: int.nullable() })).max(200),
});
export const StreaksValue = z.object({
  minDays: int, lookbackDays: int, total: int,
  rows: z.array(z.object({ student: s(20), streakDays: int, batch: s(120), lastClassOn: date })).max(100),
});
const Avg = z.object({ attempts: int, avgPercent: int.nullable() });
export const TrendValue = z.object({
  current: Avg, previous: Avg, deltaPoints: int.nullable(),
  perBatch: z.array(z.object({ batchId: z.string().uuid(), batchName: s(120), attempts: int, avgPercent: int.nullable(), previousAvgPercent: int.nullable() })).max(200),
});
export const FillValue = z.object({
  totalCapacity: int, totalEnrolled: int, fillPercent: int.nullable(),
  batches: z.array(z.object({ batchId: z.string().uuid(), batchName: s(120), capacity: int, enrolled: int, fillPercent: int.nullable() })).max(200),
});

export const metricResult = <V extends z.ZodType>(value: V) =>
  z.object({ ok: z.boolean(), metric: s(48), code: z.enum(["denied", "invalid"]).optional(), reason: s(200).optional(), value: value.optional(), provenance: ProvenanceSchema.optional(), lineage: LineageSchema.optional() });

export const DocBlockSchema = z.union([
  z.object({ type: z.literal("heading"), level: z.union([z.literal(1), z.literal(2), z.literal(3)]), text: s(200) }),
  z.object({ type: z.literal("paragraph"), text: s(1500) }),
  z.object({ type: z.literal("table"), columns: z.array(s(60)).max(12), rows: z.array(z.array(s(120)).max(12)).max(400), align: z.array(z.enum(["left", "right"])).max(12).optional() }),
]);
export const ReportDocSchema = z.object({ version: z.literal(1), kind: z.enum(["collection_report", "attendance_report"]), title: s(120), blocks: z.array(DocBlockSchema).max(40), provenance: ProvenanceSchema });
