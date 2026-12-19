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
import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import { authorizeEffect, type Authority } from "../core/contract";
import { audienceCond, uuidList, type Audience } from "./access";
import { attendanceRate, collections } from "./metrics";
import { monthWindow, denied, invalid, run, type MetricEnv, type MetricOutcome, type Provenance } from "./types";

export type Cell = string | number | null;
export type DocBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; text: string }
  | { type: "table"; columns: string[]; rows: Cell[][]; align?: ("left" | "right")[] };
export type ReportDocSpec = {
  version: 1; kind: "collection_report" | "attendance_report"; title: string; blocks: DocBlock[]; provenance: Provenance;
  /** Server-only: the batches whose data is in the document (attendance report), so delivery can re-check each one. */
  batchIds: string[];
  /** True when more batches contributed than `batchIds` lists; such a report cannot be proven deliverable to a teacher. */
  batchIdsTruncated: boolean;
};

/** Structurally the canonical WP-03 DocSpec subset used by reports (heading, paragraph, table; cells string | number | null). */
export type CanonicalBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; text: string }
  | { type: "table"; columns: string[]; rows: Cell[][] };
export type CanonicalDocSpec = { v: 1; title: string; confidentiality: string; blocks: CanonicalBlock[] };

/** Rupees as an exact number: paise are integers, so paise / 100 has at most two decimals. */
const rupeesNum = (paise: number) => Math.round(paise) / 100;
const money = (paise: number) => (paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Display text for a table cell: control characters removed, bounded well under the DocSpec 300-character cell limit (stored names may be longer, H5N-06). */
export const cellText = (s: string, max = 120): string => {
  const clean = s.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};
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
      version: 1, kind: "collection_report", title: `Collections ${o.month}`, provenance: r.provenance, batchIds: [], batchIdsTruncated: false,
      blocks: [
        { type: "heading", level: 1, text: `Fee collections, ${o.month}` },
        { type: "paragraph", text: `Received Rs ${money(v.receivedPaise)}, refunded Rs ${money(v.refundedPaise)}, net Rs ${money(v.netPaise)} from ${v.paymentCount} payments and ${v.refundCount} refunds.` },
        { type: "heading", level: 2, text: "By mode (net)" },
        { type: "table", columns: ["Mode", "Net (Rs)"], rows: v.byMode.map((m) => [cellText(m.mode, 40), rupeesNum(m.netPaise)]), align: ["left", "right"] },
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
      version: 1, kind: "attendance_report", title: `Attendance ${o.month}`, provenance: r.provenance, batchIds: v.perBatch.map((b) => b.batchId), batchIdsTruncated: v.batchesTruncated,
      blocks: [
        { type: "heading", level: 1, text: `Attendance, ${o.month}` },
        { type: "paragraph", text: `Overall ${pct(v.ratePercent)}: ${v.classes} student-classes over ${v.sheets} class sheets and ${v.students} students, ${v.absent} absent, ${v.late} late.` },
        { type: "table", columns: ["Batch", "Student-classes", "Absent", "Rate"], rows: v.perBatch.map((b) => [cellText(b.batchName), b.classes, b.absent, pct(b.ratePercent)]), align: ["left", "right", "right", "right"] },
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

/** The DocSpec limits that apply to report cells (mirrors WP-03 artifacts/docspec.ts + limits.ts); returns problems, empty when the document would parse. */
export function canonicalProblems(d: CanonicalDocSpec): string[] {
  const out: string[] = [];
  const bad = (s: string, max: number) => s.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s);
  if (bad(d.title, 300) || bad(d.confidentiality, 300)) out.push("title or confidentiality line");
  if (d.blocks.length < 1 || d.blocks.length > 400) out.push("block count");
  d.blocks.forEach((b, i) => {
    if (b.type === "heading" && bad(b.text, 300)) out.push(`block ${i} heading`);
    if (b.type === "paragraph" && bad(b.text, 8000)) out.push(`block ${i} paragraph`);
    if (b.type === "table") {
      if (b.columns.length > 12 || b.columns.some((c) => bad(c, 300))) out.push(`block ${i} columns`);
      if (b.rows.length > 500 || b.rows.some((r) => r.length > 12 || r.some((c) => (typeof c === "string" && bad(c, 300)) || (typeof c === "number" && !Number.isFinite(c))))) out.push(`block ${i} rows`);
    }
  });
  return out;
}

/**
 * Source rights of a report. `requires` uses the artifact layer's right strings ("branch:<id>", "batch:<id>") so the manifest can carry them
 * as-is; `permission` is the role permission needed. `actorId` is who the snapshot was built for.
 */
export type ReportRights = { category: "fees" | "attendance"; role: string; actorId: string; branchIds: string[] | "all"; batchIds: string[]; batchIdsComplete: boolean; asOf: string; permission: "fees.view" | "attendance.mark"; requires: string[]; sensitivity: "private" };
/** `source` is the full server-side provenance (metric version, sources, scope); it is part of the digest, so two different snapshots never share one. */
export type ReportEnvelope = { doc: CanonicalDocSpec; rights: ReportRights; source: Provenance; digest: string };

/** Deterministic JSON: object keys sorted at every level, so the digest survives a JSONB round-trip (which reorders keys). */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as object).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
const digestOf = (e: Pick<ReportEnvelope, "doc" | "rights" | "source">) => createHash("sha256").update(canonical({ v: 1, doc: e.doc, rights: e.rights, source: e.source })).digest("hex");

/** Canonical doc + the rights it was built under + the exact source provenance + a SHA-256 of all three. */
export function reportEnvelope(report: ReportDocSpec): ReportEnvelope {
  const doc = toDocSpec(report);
  const p = report.provenance;
  const fees = report.kind === "collection_report";
  const batchIds = [...new Set(report.batchIds)].sort();
  const requires = [
    ...(p.scope.branchIds === "all" ? [] : p.scope.branchIds.map((b) => `branch:${b}`)),
    ...batchIds.map((b) => `batch:${b}`),
  ];
  const rights: ReportRights = {
    category: fees ? "fees" : "attendance", role: p.scope.role, actorId: p.scope.actorId, branchIds: p.scope.branchIds, batchIds, batchIdsComplete: !report.batchIdsTruncated,
    asOf: p.asOf, permission: fees ? "fees.view" : "attendance.mark", requires, sensitivity: "private",
  };
  return { doc, rights, source: p, digest: digestOf({ doc, rights, source: p }) };
}
export const verifyReportEnvelope = (e: ReportEnvelope): boolean => digestOf(e) === e.digest;

/**
 * Delivery-time decision (H5-05, H5-04): the digest must match AND the actor must STILL hold every source right right now: active account, same
 * person the report was built for, the permission, every branch live and in scope, and (teachers) every contributing batch still assigned.
 * Revoking a teacher's batch, deactivating a branch or disabling the account therefore blocks a later download of an older snapshot.
 */
export async function authorizeReportDelivery(db: DB, e: ReportEnvelope, auth: Authority | null): Promise<{ ok: true } | { ok: false; why: "no_authority" | "inactive" | "tampered" | "other_actor" | "permission" | "right_revoked" | "incomplete" }> {
  if (!auth) return { ok: false, why: "no_authority" };
  if (!auth.active) return { ok: false, why: "inactive" };
  if (!verifyReportEnvelope(e)) return { ok: false, why: "tampered" };
  if (auth.actorId !== e.rights.actorId) return { ok: false, why: "other_actor" };
  if (!authorizeEffect(auth, e.rights.permission)) return { ok: false, why: "permission" };
  if (e.rights.branchIds === "all" && !auth.all) return { ok: false, why: "right_revoked" };
  if (auth.role === "teacher" && !e.rights.batchIdsComplete) return { ok: false, why: "incomplete" };
  const audience: Audience = { branchIds: auth.all ? "all" : auth.branchIds, batchIds: null, ...(auth.role === "teacher" ? { teacherId: auth.actorId } : {}) };
  const branches = e.rights.requires.filter((r) => r.startsWith("branch:")).map((r) => r.slice(7));
  const batchIds = e.rights.requires.filter((r) => r.startsWith("batch:")).map((r) => r.slice(6));
  const uuid = /^[0-9a-f-]{36}$/i;
  if ([...branches, ...batchIds].some((x) => !uuid.test(x))) return { ok: false, why: "right_revoked" };
  if (branches.length) {
    const rows = await run<{ id: string }>(db, sql`select b.id::text from branches b where b.id in (${uuidList(branches)}) and ${audienceCond(audience, "b.id", null)}`);
    if (rows.length !== branches.length) return { ok: false, why: "right_revoked" };
  }
  if (batchIds.length) {
    const rows = await run<{ id: string }>(db, sql`select b.id::text from batches b where b.id in (${uuidList(batchIds)}) and b.deleted_at is null and ${audienceCond(audience, "b.branch_id", "b.id")}`);
    if (rows.length !== batchIds.length) return { ok: false, why: "right_revoked" };
  }
  return { ok: true };
}
