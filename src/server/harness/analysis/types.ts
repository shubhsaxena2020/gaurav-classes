import { z } from "zod";
import { sql, type SQL } from "drizzle-orm";
import type { DB } from "@/db";
import { rowsOf } from "@/server/rows";
import { addDays, isRealDate } from "@/lib/money";
import type { Audience, Principal } from "./access";

export const TZ = "Asia/Kolkata" as const;
export const MAX_ID_SAMPLE = 50;
export const MAX_WINDOW_DAYS = 366;
/** Transaction-local statement timeout applied to every metric query (works through a transaction pooler). */
export const STATEMENT_TIMEOUT_MS = 3000;
/** Rows a list-shaped metric returns; more are reported through a `*Truncated` flag, never silently dropped. */
export const MAX_BATCH_ROWS = 200;

export type Window = { from: string; to: string; tz: typeof TZ };
export type SourceRows = { table: string; rows: number; ids: string[]; truncated: boolean };
/** Every answer carries this: which definition, which rows, which time window, as of when, for whom (M-07). Server-side only: tools send a redacted copy. */
export type Provenance = {
  metric: string;
  version: number;
  asOf: string;
  window: Window | null;
  scope: { branchIds: string[] | "all"; batchIds: string[] | null; role: string; actorId: string };
  sources: SourceRows[];
  definition: string;
};
export type FailCode = "denied" | "invalid" | "unavailable";
export type MetricOutcome<T> = { ok: true; value: T; provenance: Provenance } | { ok: false; code: FailCode; reason: string };
export type MetricEnv = {
  db: DB;
  principal: Principal;
  /** IST calendar date "YYYY-MM-DD" the answer is as of. It is also the ledger cut-off: nothing dated after it is counted. */
  today: string;
  /** Test seam: runs between the audience lookup and the data query (used to prove the data SQL re-checks scope). */
  afterAudience?: () => Promise<void>;
};

export const IsoDate = z.string().refine(isRealDate, "Use a real date as YYYY-MM-DD");
export const WindowInput = z.object({ from: IsoDate, to: IsoDate });

export function checkWindow(w: { from: string; to: string }): string | null {
  if (!isRealDate(w.from) || !isRealDate(w.to)) return "Dates must be real calendar dates (YYYY-MM-DD).";
  if (w.from > w.to) return "The start date is after the end date.";
  if (addDays(w.from, MAX_WINDOW_DAYS - 1) < w.to) return `A window can cover at most ${MAX_WINDOW_DAYS} days.`;
  return null;
}
/** Clamp a requested window to the as-of date. Returns an error when the period has not started yet (H5-12, H5-13). */
export function effectiveWindow(w: { from: string; to: string }, today: string): { ok: true; window: Window } | { ok: false; reason: string } {
  const bad = checkWindow(w);
  if (bad) return { ok: false, reason: bad };
  if (w.from > today) return { ok: false, reason: `That period starts after today (${today}); there is nothing to report yet.` };
  return { ok: true, window: { from: w.from, to: w.to > today ? today : w.to, tz: TZ } };
}
export const windowOf = (w: { from: string; to: string }): Window => ({ from: w.from, to: w.to, tz: TZ });

/** First and last day of a YYYY-MM month (month ends are real: Feb 28/29, 30 and 31 day months). Years outside 1900..2200 are rejected. */
export function monthWindow(month: string): Window | null {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!m) return null;
  const y = Number(m[1]);
  if (y < 1900 || y > 2200) return null;
  const from = `${month}-01`;
  const to = new Date(Date.UTC(y, Number(m[2]), 0)).toISOString().slice(0, 10);
  if (!isRealDate(from) || !isRealDate(to)) return null;
  return { from, to, tz: TZ };
}

export const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
export const round1 = (n: number): number => Math.round(n * 10) / 10;

export function sample(table: string, rows: number, ids: readonly string[] | null | undefined): SourceRows {
  const list = [...new Set((ids ?? []).filter(Boolean))].slice(0, MAX_ID_SAMPLE);
  return { table, rows, ids: list, truncated: rows > list.length };
}

export function provenance(env: MetricEnv, audience: Audience, p: { metric: string; version: number; window: Window | null; sources: SourceRows[]; definition: string }): Provenance {
  return { metric: p.metric, version: p.version, asOf: `${env.today}`, window: p.window, scope: { branchIds: audience.branchIds, batchIds: audience.batchIds, role: env.principal.role, actorId: env.principal.userId }, sources: p.sources, definition: p.definition };
}

/** Thrown by `run` when the database cancelled a statement (timeout); the read boundary turns it into a typed "unavailable" outcome (H5N-11). */
export class MetricUnavailable extends Error {
  constructor() { super("The data store took too long to answer; try again in a moment."); }
}
const isTimeout = (e: unknown): boolean => {
  for (let x: unknown = e, i = 0; x && i < 5; i++, x = (x as { cause?: unknown }).cause) {
    const o = x as { code?: string; message?: string };
    if (o.code === "57014" || /statement timeout|canceling statement/i.test(o.message ?? "")) return true;
  }
  return false;
};
/** One statement, one snapshot, with a transaction-local statement timeout (H5-14). A cancelled statement becomes `MetricUnavailable`. */
export const run = async <T>(db: DB, q: SQL): Promise<T[]> => {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`set local statement_timeout = ${sql.raw(String(STATEMENT_TIMEOUT_MS))}`);
      return rowsOf<T>(await tx.execute(q));
    });
  } catch (e) {
    if (isTimeout(e)) throw new MetricUnavailable();
    throw e;
  }
};
export const unavailable = (reason: string): { ok: false; code: "unavailable"; reason: string } => ({ ok: false, code: "unavailable", reason });
export const invalid = (reason: string): { ok: false; code: "invalid"; reason: string } => ({ ok: false, code: "invalid", reason });
export const denied = (reason: string): { ok: false; code: "denied"; reason: string } => ({ ok: false, code: "denied", reason });
