import { eq } from "drizzle-orm";
import type { DB } from "@/db";
import { aiPendingActions } from "@/db/schema";
import { confirmPending } from "@/server/ai/agent/pending";
import type { Scope } from "@/server/scope";

/**
 * Confirms a card with the revision token currently stored on it, as a client that rendered the current card would. Tests that exercise a stale
 * token pass `rev` themselves to `confirmPending`.
 */
export async function confirmCurrent(db: DB, scope: Scope, id: string, opts: Omit<Parameters<typeof confirmPending>[3], "rev"> = {}) {
  const [row] = await db.select({ origin: aiPendingActions.origin }).from(aiPendingActions).where(eq(aiPendingActions.id, id));
  const rev = ((row?.origin ?? {}) as { rev?: string }).rev ?? "";
  return confirmPending(db, scope, id, { ...opts, rev });
}
