/**
 * Fixed collection and attendance reports, emitted as DATA (no layout, no model text) and converted by `toDocSpec` to the canonical
 * WP-03 DocSpec (`v: 1`, artifacts/docspec.ts). Table cells are TYPED: money is a signed number of rupees (never locale-formatted text),
 * so a CSV export stays numeric and a refund-only day is `-10`, not the text "-10.00" with an apostrophe (H5-17). Prose lines format money
 * for reading only.
 *
 * Reports are private. `reportEnvelope` pairs the canonical doc with the source rights it was built under (audience role, category, branches,
 * as-of date) and a digest of the exact snapshot, so the artifact layer can bind ACL/expiry and detect any change (H5-05).
 * The canonical shape is declared locally (structurally identical to WP-03's) because the branches merge at integration.
 */
import { createHash } from "node:crypto";
import { attendanceRate, collections } from "./metrics";
import { monthWindow, denied, invalid, type MetricEnv, type MetricOutcome, type Provenance } from "./types";

export type Cell = string | number | null;
export type DocBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; text: string }
  | { type: "table"; columns: string[]; rows: Cell[][]; align?: ("left" | "right")[] };
export type ReportDocSpec = { version: 1; kind: "collection_report" | "attendance_report"; title: string; blocks: DocBlock[]; provenance: Provenance };

/** Structurally the canonical WP-03 DocSpec subset used by reports (heading, paragraph, table; cells string | number | null). */
export type CanonicalBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; text: string }
  | { type: "table"; columns: string[]; rows: Cell[][] };
export type CanonicalDocSpec = { v: 1; title: string; confidentiality: string; blocks: CanonicalBlock[] };

/** Rupees as an exact number: paise are integers, so paise / 100 has at most two decimals. */
const rupeesNum = (paise: number) => Math.round(paise) / 100;
const money = (paise: number) => (paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const prov = (p: Provenance) => `Source: ${p.sources.map((s) => `${s.rows} ${s.table}`).join(", ")}. Window: ${p.window ? `${p.window.from} to ${p.window.to} (IST)` : "as of today"}. As of ${p.asOf}. ${p.definition}`;

export async function collectionReport(env: MetricEnv, o: { month: string; batchId?: string }): Promise<MetricOutcome<ReportDocSpec>> {
  const w = monthWindow(o.month);
  if (!w) return invalid("Month must look like 2026-12 (a year from 1900 to 2200).");
  const r = await collections(env, { from: w.from, to: w.to, batchId: o.batchId });
  if (!r.ok) return r;
  const v = r.value;
  return {
    ok: true, provenance: r.provenance,
    value: {
      version: 1, kind: "collection_report", title: `Collections ${o.month}`, provenance: r.provenance,
      blocks: [
        { type: "heading", level: 1, text: `Fee collections, ${o.month}` },
        { type: "paragraph", text: `Received Rs ${money(v.receivedPaise)}, refunded Rs ${money(v.refundedPaise)}, net Rs ${money(v.netPaise)} from ${v.paymentCount} payments and ${v.refundCount} refunds.` },
        { type: "heading", level: 2, text: "By mode (net)" },
        { type: "table", columns: ["Mode", "Net (Rs)"], rows: v.byMode.map((m) => [m.mode, rupeesNum(m.netPaise)]), align: ["left", "right"] },
        { type: "heading", level: 2, text: "By day" },
        { type: "table", columns: ["Date", "Received (Rs)", "Refunded (Rs)", "Net (Rs)"], rows: v.byDay.map((d) => [d.day, rupeesNum(d.receivedPaise), rupeesNum(d.refundedPaise), rupeesNum(d.netPaise)]), align: ["left", "right", "right", "right"] },
        { type: "paragraph", text: prov(r.provenance) },
      ],
    },
  };
}

export async function attendanceReport(env: MetricEnv, o: { month: string; batchId?: string }): Promise<MetricOutcome<ReportDocSpec>> {
  const w = monthWindow(o.month);
  if (!w) return invalid("Month must look like 2026-12 (a year from 1900 to 2200).");
  const r = await attendanceRate(env, { from: w.from, to: w.to, batchId: o.batchId });
  if (!r.ok) return r.code === "denied" ? denied(r.reason) : r;
  const v = r.value;
  const pct = (n: number | null) => (n === null ? "no classes" : `${n}%`);
  return {
    ok: true, provenance: r.provenance,
    value: {
      version: 1, kind: "attendance_report", title: `Attendance ${o.month}`, provenance: r.provenance,
      blocks: [
        { type: "heading", level: 1, text: `Attendance, ${o.month}` },
        { type: "paragraph", text: `Overall ${pct(v.ratePercent)}: ${v.classes} student-classes over ${v.sheets} class sheets and ${v.students} students, ${v.absent} absent, ${v.late} late.` },
        { type: "table", columns: ["Batch", "Student-classes", "Absent", "Rate"], rows: v.perBatch.map((b) => [b.batchName, b.classes, b.absent, pct(b.ratePercent)]), align: ["left", "right", "right", "right"] },
        ...(v.batchesTruncated ? [{ type: "paragraph" as const, text: "Only the first 200 batches are listed; totals above cover every batch." }] : []),
        { type: "paragraph", text: prov(r.provenance) },
      ],
    },
  };
}

/**
 * Convert a report to the canonical WP-03 DocSpec. Column alignment is a renderer concern and is dropped; the provenance line stays in the last
 * paragraph; the confidentiality line states the audience and as-of date (printed on every export).
 */
export function toDocSpec(report: ReportDocSpec): CanonicalDocSpec {
  const p = report.provenance;
  return {
    v: 1,
    title: report.title,
    confidentiality: `Confidential: Gaurav Classes staff only. Prepared for ${p.scope.role} as of ${p.asOf}.`,
    blocks: report.blocks.map((b): CanonicalBlock => (b.type === "table" ? { type: "table", columns: b.columns, rows: b.rows } : b)),
  };
}

export type ReportRights = { category: "fees" | "attendance"; role: string; branchIds: string[] | "all"; batchIds: string[] | null; asOf: string; requires: "fees.view" | "attendance.mark"; sensitivity: "private" };
export type ReportEnvelope = { doc: CanonicalDocSpec; rights: ReportRights; digest: string };
const canonical = (v: unknown): string => JSON.stringify(v);

/** Canonical doc + the rights it was built under + a SHA-256 of the exact snapshot. The digest is recomputed by `verifyReportEnvelope` at delivery. */
export function reportEnvelope(report: ReportDocSpec): ReportEnvelope {
  const doc = toDocSpec(report);
  const p = report.provenance;
  const fees = report.kind === "collection_report";
  const rights: ReportRights = { category: fees ? "fees" : "attendance", role: p.scope.role, branchIds: p.scope.branchIds, batchIds: p.scope.batchIds, asOf: p.asOf, requires: fees ? "fees.view" : "attendance.mark", sensitivity: "private" };
  return { doc, rights, digest: createHash("sha256").update(canonical({ doc, rights })).digest("hex") };
}
export const verifyReportEnvelope = (e: ReportEnvelope): boolean => createHash("sha256").update(canonical({ doc: e.doc, rights: e.rights })).digest("hex") === e.digest;
