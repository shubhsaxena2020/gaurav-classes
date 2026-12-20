/** Tiny raw-SQL helpers. The engine uses SQL directly (conditional UPDATEs, row locks, DB clock) rather than the query builder. */
import { sql, type SQL } from "drizzle-orm";
import type { DB } from "@/db";
import { TERMINAL_STATUSES, type RunStatus } from "./state";

export type Q = Pick<DB, "execute">;
export type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];

/** Run any statement and return its rows (postgres.js returns an array, PGlite `{rows}`). */
export async function rows<T = Record<string, unknown>>(q: Q, s: SQL): Promise<T[]> {
  const r = (await q.execute(s)) as unknown;
  return (Array.isArray(r) ? r : ((r as { rows?: T[] }).rows ?? [])) as T[];
}
/** jsonb arrives as a string through drizzle's postgres.js driver; parse defensively. */
export const fromJson = <T>(v: unknown): T => (typeof v === "string" ? (JSON.parse(v) as T) : (v as T));
export const toJsonb = (v: unknown): SQL => sql`${JSON.stringify(v ?? null)}::jsonb`;
export const TERMINAL_SQL = sql.raw(TERMINAL_STATUSES.map((s) => `'${s}'`).join(","));

export type RunRow = {
  id: string;
  actorId: string;
  purpose: string;
  mode: string;
  status: RunStatus;
  stopReason: string | null;
  plan: { id: string; name: string; title: string; args?: unknown; estSeconds: number }[];
  cursor: number;
  generation: number;
  leaseOwner: string | null;
  leaseUntilMs: number | null;
  nowMs: number;
  deadlineMs: number;
  hops: number;
  maxHops: number;
  stepsLeft: number;
  modelLeft: number;
  proLeft: number;
  webLeft: number;
  eventSeq: number;
  resumeCount: number;
  pending: { question?: string; options?: string[]; pendingId?: string; execId?: string; authKey?: string; perms?: string[]; changes?: { label: string; value: string }[]; expiresAt?: string; answered?: boolean; answer?: unknown } | null;
  inputRefs: string[];
};

const RUN_COLS = sql.raw(`id, actor_id, purpose, mode, status, stop_reason, plan, cursor, generation, lease_owner,
  (extract(epoch from lease_until)*1000)::float8 as lease_until_ms, (extract(epoch from clock_timestamp())*1000)::float8 as now_ms,
  (extract(epoch from deadline_at)*1000)::float8 as deadline_ms, hops, max_hops, steps_left, model_left, pro_left, web_left,
  event_seq, resume_count, pending, input_refs`);

type Raw = Record<string, unknown>;
export const toRun = (r: Raw): RunRow => ({
  id: r.id as string,
  actorId: r.actor_id as string,
  purpose: r.purpose as string,
  mode: r.mode as string,
  status: r.status as RunStatus,
  stopReason: (r.stop_reason as string | null) ?? null,
  plan: fromJson(r.plan),
  cursor: Number(r.cursor),
  generation: Number(r.generation),
  leaseOwner: (r.lease_owner as string | null) ?? null,
  leaseUntilMs: r.lease_until_ms == null ? null : Number(r.lease_until_ms),
  nowMs: Number(r.now_ms),
  deadlineMs: Number(r.deadline_ms),
  hops: Number(r.hops),
  maxHops: Number(r.max_hops),
  stepsLeft: Number(r.steps_left),
  modelLeft: Number(r.model_left),
  proLeft: Number(r.pro_left),
  webLeft: Number(r.web_left),
  eventSeq: Number(r.event_seq),
  resumeCount: Number(r.resume_count),
  pending: r.pending == null ? null : fromJson(r.pending),
  inputRefs: fromJson(r.input_refs) ?? [],
});

export async function getRun(q: Q, runId: string, lock = false): Promise<RunRow | null> {
  // Take the row lock FIRST, then read: the decision clock (now_ms) must be read after any lock wait, not before it.
  if (lock) await q.execute(sql`select 1 from harness_runs where id = ${runId} for update`);
  const r = await rows(q, sql`select ${RUN_COLS} from harness_runs where id = ${runId}`);
  return r[0] ? toRun(r[0]) : null;
}
