/**
 * Fixed collection and attendance reports, emitted as DocSpec-shaped DATA for WP-03 to render (no layout, no model text).
 * DocSpec is not part of contract v0 yet: `ReportDocSpec` below is the minimal subset (heading, paragraph, table, page-break) and is the
 * Use `toDocSpec` below to convert to the canonical WP-03 DocSpec. Every number is a string formatted by code.
 */
import { attendanceRate, collections } from "./metrics";
import type { Block, DocSpec } from "../artifacts/docspec";
import { monthWindow, denied, invalid, type MetricEnv, type MetricOutcome, type Provenance } from "./types";

export type DocBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; text: string }
  | { type: "table"; columns: string[]; rows: string[][]; align?: ("left" | "right")[] };
export type ReportDocSpec = { version: 1; kind: "collection_report" | "attendance_report"; title: string; blocks: DocBlock[]; provenance: Provenance };

const money = (paise: number) => (paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const prov = (p: Provenance) => `Source: ${p.sources.map((s) => `${s.rows} ${s.table}`).join(", ")}. Window: ${p.window ? `${p.window.from} to ${p.window.to} (IST)` : "as of today"}. As of ${p.asOf}. ${p.definition}`;

export async function collectionReport(env: MetricEnv, o: { month: string; batchId?: string }): Promise<MetricOutcome<ReportDocSpec>> {
  const w = monthWindow(o.month);
  if (!w) return invalid("Month must look like 2026-12.");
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
        { type: "table", columns: ["Mode", "Net (Rs)"], rows: v.byMode.map((m) => [m.mode, money(m.netPaise)]), align: ["left", "right"] },
        { type: "heading", level: 2, text: "By day" },
        { type: "table", columns: ["Date", "Received (Rs)", "Refunded (Rs)", "Net (Rs)"], rows: v.byDay.map((d) => [d.day, money(d.receivedPaise), money(d.refundedPaise), money(d.netPaise)]), align: ["left", "right", "right", "right"] },
        { type: "paragraph", text: prov(r.provenance) },
      ],
    },
  };
}

export async function attendanceReport(env: MetricEnv, o: { month: string; batchId?: string }): Promise<MetricOutcome<ReportDocSpec>> {
  const w = monthWindow(o.month);
  if (!w) return invalid("Month must look like 2026-12.");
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
        { type: "paragraph", text: `Overall ${pct(v.ratePercent)}: ${v.classes} student-classes, ${v.absent} absent, ${v.late} late.` },
        { type: "table", columns: ["Batch", "Student-classes", "Absent", "Rate"], rows: v.perBatch.map((b) => [b.batchName, String(b.classes), String(b.absent), pct(b.ratePercent)]), align: ["left", "right", "right", "right"] },
        { type: "paragraph", text: prov(r.provenance) },
      ],
    },
  };
}

/**
 * Adapter to the canonical WP-03 DocSpec (artifacts/docspec.ts), so a report can be rendered to PDF/CSV/HTML.
 * Column alignment and provenance metadata are not part of DocSpec: the provenance line already sits in the last paragraph,
 * and renderers own layout. Output is validated by the DocSpec schema at render time (renderDocSpec).
 */
export function toDocSpec(report: ReportDocSpec): DocSpec {
  return {
    v: 1,
    title: report.title,
    confidentiality: "Confidential: Gaurav Classes staff only",
    blocks: report.blocks.map((b): Block => (b.type === "table" ? { type: "table", columns: b.columns, rows: b.rows } : b)),
  };
}
