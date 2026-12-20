/**
 * WP-11 recurrence: pure date arithmetic on IST calendar days (`YYYY-MM-DD` strings). No clock, no DB, no I/O.
 * The smallest interval is one day: there is no time of day, because the scheduler is driven by a daily tick and on-page triggers.
 */
import { z } from "zod";

export const RuleSchema = z.discriminatedUnion("freq", [
  z.object({ freq: z.literal("daily") }).strict(),
  /** ISO weekday: 1 = Monday ... 7 = Sunday. */
  z.object({ freq: z.literal("weekly"), weekday: z.number().int().min(1).max(7) }).strict(),
  /** 1..28 so every month has the day. */
  z.object({ freq: z.literal("monthly"), day: z.number().int().min(1).max(28) }).strict(),
]);
export type Rule = z.infer<typeof RuleSchema>;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (s: unknown): s is string => typeof s === "string" && DAY_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

const utc = (d: string) => new Date(`${d}T00:00:00Z`);
export const addDaysIso = (d: string, n: number): string => new Date(utc(d).getTime() + n * 86_400_000).toISOString().slice(0, 10);
/** ISO weekday of a calendar day (1 = Monday ... 7 = Sunday). */
export const weekdayOf = (d: string): number => ((utc(d).getUTCDay() + 6) % 7) + 1;

export function matchesRule(rule: Rule, day: string): boolean {
  if (rule.freq === "daily") return true;
  if (rule.freq === "weekly") return weekdayOf(day) === rule.weekday;
  return Number(day.slice(8, 10)) === rule.day;
}

/** Longest gap between two slots of any rule (monthly), plus slack: how far back a catch-up looks. */
export const LOOKBACK_DAYS = 62;

/**
 * The ONE slot that should fire now, or null. Slots are the days matching the rule that are after `lastSlot` (the latest slot already recorded),
 * after the creation day, and not after `today`. Missed slots are not replayed one by one: the most recent due slot fires once and the older
 * ones are dropped (catch-up once). Calling it again after the slot was recorded returns null.
 */
export function latestDueSlot(rule: Rule, o: { createdDay: string; lastSlot: string | null; today: string }): string | null {
  const floor = o.lastSlot && o.lastSlot > o.createdDay ? o.lastSlot : o.createdDay; // slots are strictly after this day
  for (let i = 0; i < LOOKBACK_DAYS; i++) {
    const d = addDaysIso(o.today, -i);
    if (d <= floor) return null;
    if (matchesRule(rule, d)) return d;
  }
  return null;
}

/** The next slot strictly after `from` (used for "next run" on the page). */
export function nextSlotAfter(rule: Rule, from: string): string {
  for (let i = 1; i <= 62; i++) {
    const d = addDaysIso(from, i);
    if (matchesRule(rule, d)) return d;
  }
  return addDaysIso(from, 1);
}

const WEEKDAYS = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
export const describeRule = (r: Rule): string => (r.freq === "daily" ? "Every day" : r.freq === "weekly" ? `Every ${WEEKDAYS[r.weekday]}` : `On the ${ordinal(r.day)} of every month`);

/** Failure backoff: after n consecutive failures the next try waits 1, 2, 4 ... days, never more than a week. */
export const backoffDays = (failures: number): number => Math.min(7, 2 ** Math.max(0, failures - 1));
/** After this many failures in a row the schedule pauses itself and the owner has to turn it back on. */
export const MAX_CONSECUTIVE_FAILURES = 5;
