import { z } from "zod";
import { sql, type SQL } from "drizzle-orm";
import type { DB } from "@/db";
import { rowsOf } from "@/server/rows";
import { addDays, isRealDate } from "@/lib/money";
import type { Audience, Principal } from "./access";

export const TZ = "Asia/Kolkata" as const;
export const MAX_ID_SAMPLE = 50;
export const MAX_WINDOW_DAYS = 366;

export type Window = { from: string; to: string; tz: typeof TZ };
export type SourceRows = { table: string; rows: number; ids: string[]; truncated: boolean };
/** Every answer carries this: which definition, which rows, which time window, as of when, for whom (M-07). */
export type Provenance = {
  metric: string;
  version: number;
  asOf: string;
  window: Window | null;
  scope: { branchIds: string[] | "all"; batchIds: string[] | null; role: string };
  sources: SourceRows[];
  definition: string;
};
export type MetricOutcome<T> = { ok: true; value: T; provenance: Provenance } | { ok: false; code: "denied" | "invalid"; reason: string };
export type MetricEnv = { db: DB; principal: Principal; /** IST calendar date "YYYY-MM-DD" the answer is as of. */ today: string };

export const IsoDate = z.string().refine(isRealDate, "Use a real date as YYYY-MM-DD");
export const WindowInput = z.object({ from: IsoDate, to: IsoDate });

export function checkWindow(w: { from: string; to: string }): string | null {
  if (!isRealDate(w.from) || !isRealDate(w.to)) return "Dates must be real calendar dates (YYYY-MM-DD).";
  if (w.from > w.to) return "The start date is after the end date.";
  if (addDays(w.from, MAX_WINDOW_DAYS - 1) < w.to) return `A window can cover at most ${MAX_WINDOW_DAYS} days.`;
  return null;
}
export const windowOf = (w: { from: string; to: string }): Window => ({ from: w.from, to: w.to, tz: TZ });

/** First and last day of a YYYY-MM month (month ends are real: Feb 28/29, 30 and 31 day months). */
export function monthWindow(month: string): Window | null {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!m) return null;
  const from = `${month}-01`;
  const to = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).toISOString().slice(0, 10);
  return { from, to, tz: TZ };
}

export const uuidList = (ids: string[]): SQL => sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `);
export const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
export const round1 = (n: number): number => Math.round(n * 10) / 10;

export function sample(table: string, rows: number, ids: readonly string[] | null | undefined): SourceRows {
  const list = (ids ?? []).filter(Boolean).slice(0, MAX_ID_SAMPLE);
  return { table, rows, ids: list, truncated: rows > list.length };
}

export function provenance(env: MetricEnv, audience: Audience, p: { metric: string; version: number; window: Window | null; sources: SourceRows[]; definition: string }): Provenance {
  return { metric: p.metric, version: p.version, asOf: `${env.today}`, window: p.window, scope: { branchIds: audience.branchIds, batchIds: audience.batchIds, role: env.principal.role }, sources: p.sources, definition: p.definition };
}

export const run = async <T>(db: DB, q: SQL): Promise<T[]> => rowsOf<T>(await db.execute(q));
export const invalid = (reason: string): { ok: false; code: "invalid"; reason: string } => ({ ok: false, code: "invalid", reason });
export const denied = (reason: string): { ok: false; code: "denied"; reason: string } => ({ ok: false, code: "denied", reason });
