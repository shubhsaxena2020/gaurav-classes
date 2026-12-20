import type { DB } from "@/db";
import { formatDate, formatINR } from "@/lib/money";

/** What anyone is told about a possible duplicate when they may not see the earlier receipt: no number, no time, no branch. */
export const GENERIC_DUP_WARNING = "A payment with the same student, amount and date was already recorded. Check the receipts before confirming.";
/** The duplicate-payment lookup row: the payment's own branch is needed to decide whether its receipt may be named. */
export type DupRow = { receiptNo: number | string; branchId: string; mins: number };

/**
 * The warning text for an earlier payment with the same student, amount and date. The receipt number and the time are included ONLY when the live gate (`receiptAccess`: the
 * fee permission AND the receipt's own branch) allows this person to see that receipt; otherwise the generic text is used. It is decided here, at the source, so restricted
 * metadata never enters the card payload, preview, refresh or result, and scrubbing or history has nothing to leak.
 */
export async function duplicateWarning(db: DB, userId: string, dup: DupRow, studentName: string, amountPaise: number, receivedOn: string): Promise<string> {
  // Imported lazily: pending.ts reaches the tool registry, which imports this file, so a static import would make a load-time cycle.
  const { receiptAccess } = await import("./pending");
  const a = await receiptAccess(db, userId, { tool: "record_fee", result: { branchId: dup.branchId } });
  if (!a.perm || !a.branch) return GENERIC_DUP_WARNING;
  const ago = dup.mins < 60 ? `${dup.mins} minute${dup.mins === 1 ? "" : "s"}` : `${Math.floor(dup.mins / 60)} hour${Math.floor(dup.mins / 60) === 1 ? "" : "s"}`;
  return `${formatINR(amountPaise)} for ${studentName} on ${formatDate(receivedOn)} was already recorded ${ago} ago (Receipt ${dup.receiptNo}). Confirm only if this is a different payment.`;
}
