import { createHash } from "node:crypto";
import { authorizeEffect } from "../core/contract";
import type { ToolContext } from "../core/tool";
import type { Provenance } from "./types";

/** Run-scoped alias for a student id (stub of the WP-06a tokeniser: same inputs, no reverse map here). Student-level fields are D3; only aliases leave. */
export const alias = (runId: string | undefined, id: string) => `stu_${createHash("sha256").update(`${runId ?? "norun"}:${id}`).digest("hex").slice(0, 10)}`;

/** Execute-time permission check (the offer-time check is the registry's). Teachers fail fees.view here and at offer time. */
export const permitted = (ctx: ToolContext, perm: string) => authorizeEffect(ctx.authority, perm);

export const deniedResult = (metric: string, reason = "Your role cannot use this metric.") => ({ ok: false as const, metric, code: "denied" as const, reason });

/** Row identifiers (enrolment, payment, attempt ids) stay server-side: the model sees counts, window and definition only. */
export const redact = (p: Provenance): Provenance => ({ ...p, sources: p.sources.map((s) => ({ ...s, ids: [], truncated: false })) });

/** Lineage of a metric answer: trusted (DB rows through scoped queries), D2 (aliased aggregates); from = metric id and the row counts per source table. */
export function lineageFor(p: Provenance): { label: "trusted"; data: "D2"; from: string[] } {
  return { label: "trusted", data: "D2", from: [`metric:${p.metric}@${p.version}`, ...p.sources.map((s) => `${s.table}:${s.rows}rows`)] };
}
