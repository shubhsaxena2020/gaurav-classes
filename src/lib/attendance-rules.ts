/** Below this monthly attendance percentage a student is flagged (SPEC: drop below 75%). */
export const LOW_ATTENDANCE_PERCENT = 75;

/** What a teacher can mark. "present" is the default and is never stored: only the other four are rows (attendance_exceptions). */
export const ATTENDANCE_CODES = ["present", "absent", "late", "leave", "medical"] as const;
export type AttendanceCode = (typeof ATTENDANCE_CODES)[number];

/**
 * The one percentage rule (docs/PHASE-D.md). Every class that has a sheet and is not kept out of the percentage is the denominator; cancelled and
 * moved-away classes have no sheet, so they are not in it. Late counts as attended, and so do leave and medical (excused: they never lower the
 * percentage). Only absent counts against the student. Null when there were no classes.
 */
export function attendancePercent(present: number, late: number, absent: number, leave = 0, medical = 0): number | null {
  const attended = present + late + leave + medical;
  const total = attended + absent;
  if (!total) return null;
  return Math.round((attended / total) * 1000) / 10;
}
