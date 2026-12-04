import { AsyncLocalStorage } from "node:async_hooks";
import type { DB } from "@/db";
import { auditLog } from "@/db/schema";

/** Work done on a person's behalf by the AI assistant is stamped `via: "ai_assistant"` in every audit row it writes. */
const viaStore = new AsyncLocalStorage<string>();
export const runVia = <T,>(via: string, fn: () => Promise<T>): Promise<T> => viaStore.run(via, fn);

/**
 * Append-only audit trail. `details` must never contain personal data (names, phone numbers):
 * only ids, field names, counts and amounts.
 */
export async function audit(
  db: DB,
  e: { userId?: string | null; userName?: string; branchId?: string | null; action: string; entity?: string; entityId?: string; details?: Record<string, unknown>; ip?: string },
) {
  try {
    await db.insert(auditLog).values({
      userId: e.userId ?? null,
      userName: e.userName ?? "",
      branchId: e.branchId ?? null,
      action: e.action,
      entity: e.entity ?? "",
      entityId: e.entityId ?? "",
      details: viaStore.getStore() ? { ...(e.details ?? {}), via: viaStore.getStore() } : (e.details ?? {}),
      ip: e.ip ?? "",
    });
  } catch (err) {
    console.error("audit write failed for action", e.action, (err as Error).name);
  }
}
