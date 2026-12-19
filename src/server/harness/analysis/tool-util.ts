import { authorizeEffect } from "../core/contract";
import type { ToolContext } from "../core/tool";
import type { Provenance } from "./types";

/** Counts of 1 or 2 are suppressed in anything the model may see (small-n re-identification, plan: suppress groups under 3). */
export const SMALL_N = 3;
export const isSmall = (n: number): boolean => n > 0 && n < SMALL_N;

/** Execute-time permission check (the offer-time check is the registry's). Teachers fail fees.view here and at offer time. */
export const permitted = (ctx: ToolContext, perm: string) => authorizeEffect(ctx.authority, perm);

export const deniedResult = <M extends string>(metric: M, reason = "Your role cannot use this metric.") => ({ ok: false as const, metric, code: "denied" as const, reason });
export const failResult = <M extends string>(metric: M, r: { code: "denied" | "invalid" | "unavailable"; reason: string }) => ({ ok: false as const, metric, code: r.code, reason: r.reason.slice(0, 200) });

/**
 * Provenance with the identifiers removed: window, definition and role. Row counts are included ONLY for a shown answer; a suppressed answer
 * (a group under SMALL_N) carries no counts, so the small number cannot leak through metadata (H5N-01). Ids, names stay server-side.
 */
export function safeProvenance(p: Provenance, suppressed = false) {
  return {
    metric: p.metric, version: p.version, asOf: p.asOf, window: p.window,
    scope: { role: p.scope.role, branches: p.scope.branchIds === "all" ? ("all" as const) : p.scope.branchIds.length, restrictedToBatches: p.scope.batchIds !== null },
    sources: suppressed ? [] : p.sources.map((s) => ({ table: s.table, rows: s.rows })),
    definition: p.definition.slice(0, 700),
  };
}

/** Lineage of a metric answer: trusted (DB rows through scoped queries), D2 (private aggregates); from = metric id and the row counts per source table. */
export function lineageFor(p: Provenance, suppressed = false): { label: "trusted"; data: "D2"; from: string[] } {
  return { label: "trusted", data: "D2", from: [`metric:${p.metric}@${p.version}`, ...(suppressed ? [] : p.sources.map((s) => `${s.table}:${s.rows}rows`))] };
}

/** Server-owned label for the n-th batch of a response ("Batch 1"): batch names are staff-authored free text and never go to the model. */
export const batchLabel = (i: number): string => `Batch ${i + 1}`;
