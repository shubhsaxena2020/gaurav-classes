/**
 * Per-browser poll (H-15, no SSE): ONE request carries every run the browser follows, each with its last-seen seq.
 * Authority is re-checked on every call and only the caller's own runs are visible. The reply says when to poll next
 * (3 s while something moves, backing off on silence, null when nothing is active) and whether a unit is waiting to be
 * triggered; the browser then calls advance/resume. Nothing runs unless a signed-in browser asks.
 */
import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import type { Authority, AuthorityLoader } from "../core/contract";
import { authorise } from "./authority";
import { fromJson, rows } from "./db";
import { isTerminalStatus, MAX_POLLED_RUNS, POLL_MIN_GAP_MS, pollDelayMs } from "./state";

export type PollCursor = { runId: string; afterSeq: number };
export type PolledRun = {
  runId: string;
  status: string;
  stopReason: string | null;
  lastSeq: number;
  /** True when a claim would succeed now (queued, paused, or a crashed lease): the browser should POST advance (after resume for paused). */
  advanceable: boolean;
  needsResume: boolean;
  events: { seq: number; type: string; at: string; data: unknown }[];
};
export type PollResult = { ok: true; runs: PolledRun[]; pollAfterMs: number | null; throttled?: boolean } | { ok: false; denied: true };

const lastPoll = new Map<string, number>();

export async function pollRuns(db: DB, loader: AuthorityLoader, actorId: string, cursors: PollCursor[], opts: { idleStreak?: number; now?: () => number; /** Current-permission filter for a run's purpose (H9-08): a run the caller may no longer see is treated as missing. */ canView?: (purpose: string, a: Authority) => boolean } = {}): Promise<PollResult> {
  const now = (opts.now ?? Date.now)();
  const a = await authorise(loader, actorId);
  if (!a) {
    lastPoll.delete(actorId);
    return { ok: false, denied: true };
  }
  // Best-effort per-instance guard so a misbehaving tab cannot hammer the DB (the DB-side cap is the poll size below).
  const prev = lastPoll.get(actorId);
  if (prev !== undefined && now >= prev && now - prev < POLL_MIN_GAP_MS) return { ok: true, throttled: true, runs: [], pollAfterMs: POLL_MIN_GAP_MS - (now - prev) + 50 };
  lastPoll.set(actorId, now);
  if (lastPoll.size > 500) lastPoll.clear();

  const want = [...new Map(cursors.filter((c) => /^run_[0-9a-f-]{36}$/.test(c.runId)).map((c) => [c.runId, Math.max(0, Math.min(1_000_000, Math.floor(c.afterSeq) || 0))])).entries()].slice(0, MAX_POLLED_RUNS);
  if (!want.length) return { ok: true, runs: [], pollAfterMs: null };
  const vals = sql.join(want.map(([id, after]) => sql`(${id}, ${after}::int)`), sql`, `);
  // The owner filter is part of the query: another actor's run id yields nothing, exactly like a missing run.
  const allRows = await rows<Record<string, unknown>>(
    db,
    sql`select r.id, r.purpose, r.status, r.stop_reason, r.event_seq,
      (r.status in ('queued','paused') or (r.status = 'running' and (r.lease_until is null or r.lease_until < clock_timestamp()))) as advanceable
    from harness_runs r join (values ${vals}) as c(run_id, after) on c.run_id = r.id where r.actor_id = ${actorId}::uuid`,
  );
  const runRows = opts.canView ? allRows.filter((r) => opts.canView!(r.purpose as string, a)) : allRows;
  const evRows = runRows.length
    ? await rows<Record<string, unknown>>(
        db,
        sql`select e.run_id, e.seq, e.type, e.data, to_char(e.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
        from harness_events e join (values ${vals}) as c(run_id, after) on c.run_id = e.run_id
        join harness_runs r on r.id = e.run_id and r.actor_id = ${actorId}::uuid
        where e.seq > c.after order by e.run_id, e.seq limit 400`,
      )
    : [];
  const runs: PolledRun[] = runRows.map((r) => ({
    runId: r.id as string,
    status: r.status as string,
    stopReason: (r.stop_reason as string | null) ?? null,
    lastSeq: Number(r.event_seq),
    advanceable: r.advanceable === true,
    needsResume: r.status === "paused",
    events: evRows.filter((e) => e.run_id === r.id).map((e) => ({ seq: Number(e.seq), type: e.type as string, at: e.at as string, data: fromJson(e.data) })),
  }));
  const anyActive = runs.some((r) => !isTerminalStatus(r.status) && r.status !== "awaiting_input");
  const anyNew = runs.some((r) => r.events.length > 0);
  return { ok: true, runs, pollAfterMs: anyActive || anyNew ? pollDelayMs(anyNew ? 0 : (opts.idleStreak ?? 0)) : null };
}

/** Test hook: clears the per-instance throttle. */
export const _resetPollThrottle = () => lastPoll.clear();
