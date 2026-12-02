export const REOPEN_REASONS = {
  wrong_count: "The drawer was counted wrongly",
  missed_payment: "A payment or refund was missed for that day",
  closed_by_mistake: "The day was closed by mistake",
  other: "Another reason",
} as const;
export type ReopenReason = keyof typeof REOPEN_REASONS;
