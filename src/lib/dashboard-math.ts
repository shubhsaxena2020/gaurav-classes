import { addDays } from "./money";
import { LOW_ATTENDANCE_PERCENT } from "./attendance-rules";

/** Whole-number percentage of n in d (0 when d is 0). */
export const pctOf = (n: number, d: number) => (d > 0 ? Math.round((n * 100) / d) : 0);

/** One decimal percentage of attended classes (null when there were none). Same rule as attendancePercent: only absences count against the student. */
export function attendedPercent(classes: number, absent: number): number | null {
  return classes > 0 ? Math.round(((classes - absent) * 1000) / classes) / 10 : null;
}

/**
 * "You can miss N more" or "attend the next N": with `attended` of `total` counted classes so far and the 75% line, how many further classes can be missed
 * and still stay at or above it, or how many must be attended in a row to get back to it.
 */
export function classBuffer(attended: number, total: number, min = LOW_ATTENDANCE_PERCENT): { kind: "spare" | "need"; n: number } | null {
  if (total <= 0) return null;
  const r = min / 100;
  if (attended / total >= r) return { kind: "spare", n: Math.max(0, Math.floor(attended / r - total + 1e-9)) };
  return { kind: "need", n: Math.max(1, Math.ceil((r * total - attended) / (1 - r) - 1e-9)) };
}

/** The last `days` calendar days ending on `end` (oldest first), with `values` filled in where the map has them and 0 elsewhere. */
export function fillDays(end: string, days: number, byDay: Map<string, number>): { day: string; value: number }[] {
  const out: { day: string; value: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = addDays(end, -i);
    out.push({ day, value: byDay.get(day) ?? 0 });
  }
  return out;
}

/** The last `n` months ("YYYY-MM") ending on the month of `today`, oldest first. */
export function lastMonths(today: string, n: number): string[] {
  const [y, m] = today.split("-").map(Number);
  return Array.from({ length: n }, (_, i) => {
    const k = y * 12 + (m - 1) - (n - 1 - i);
    return `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, "0")}`;
  });
}

export function inLiveWindow(slot: { startMin: number; endMin: number }, minute = nowMinIST()) {
  return minute >= slot.startMin - 30 && minute < slot.endMin;
}

/** Minutes since midnight in India right now. */
export function nowMinIST(now = new Date()): number {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  return Number(p.find((x) => x.type === "hour")!.value) * 60 + Number(p.find((x) => x.type === "minute")!.value);
}
