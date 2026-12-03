import { cache } from "react";
import { getDb } from "@/db";
import { ensureOccurrences } from "@/server/occurrences";
import type { Scope } from "@/server/scope";

/** What every dashboard section needs: the caller's scope, today's date (IST) and the minute of the day. */
export type DashCtx = { scope: Scope; today: string; nowMin: number };

/**
 * Today's classes are generated from the weekly timetable on demand. Every section that reads occurrences awaits this one memoised promise, so the
 * statement runs once per request however many sections there are (and the sections still stream independently after it).
 */
export const ensureToday = cache(async (branchKey: string, today: string) => {
  const db = await getDb();
  await ensureOccurrences(db, { from: today, to: today, branchIds: branchKey === "*" ? undefined : branchKey.split(",").filter(Boolean) });
});
export const prepareToday = (c: DashCtx) => ensureToday(c.scope.all ? "*" : c.scope.branchIds.join(","), c.today);

export { getDb };

/** Minutes since midnight in India right now. */
export function nowMinIST(now = new Date()): number {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  return Number(p.find((x) => x.type === "hour")!.value) * 60 + Number(p.find((x) => x.type === "minute")!.value);
}
