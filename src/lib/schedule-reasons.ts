/** Why a class was changed. A coded reason (shown to students and parents) plus an optional staff-only note. */
export const SCHEDULE_REASONS = {
  teacher_leave: "Teacher on leave",
  illness: "Illness",
  exam: "Exam or test",
  holiday: "Holiday",
  weather: "Weather",
  room_unavailable: "Room not available",
  other: "Other",
} as const;
export type ScheduleReason = keyof typeof SCHEDULE_REASONS;
export const isScheduleReason = (s: unknown): s is ScheduleReason => typeof s === "string" && s in SCHEDULE_REASONS;
