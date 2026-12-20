import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { aiChatMessages, aiPendingActions, aiUserState, userBranches, users } from "@/db/schema";
import type { PreviewLines } from "./tools";

/** Long digit runs (phone numbers) shown as ******1234. */
export const maskDigits = (v: string) => v.replace(/\d{6,}/g, (m) => `${"*".repeat(m.length - 4)}${m.slice(-4)}`);
/** Tolerates a stored preview that is not the shape this server writes (no `lines`, odd values): a scrub must never fail on what it is scrubbing. */
export const maskPreview = (p: PreviewLines): PreviewLines => {
  const o = (p && typeof p === "object" ? p : {}) as Partial<PreviewLines>;
  return { ...o, lines: Array.isArray(o.lines) ? o.lines.map((l) => ({ ...l, value: typeof l?.value === "string" ? maskDigits(l.value) : "" })) : [] } as PreviewLines;
};

/**
 * Once a pending row is confirmed, cancelled, expired or failed it can no longer run, so its personal data goes: the payload is emptied,
 * the preview keeps its lines with phone numbers masked, and the preview card kept in the chat history is masked the same way.
 * Takes a transaction as well as the pool, so the confirmation can do this in the same transaction as the business write.
 */
export async function scrubPending(db: DB, userId: string, id: string) {
  const [row] = await db.select({ preview: aiPendingActions.preview, status: aiPendingActions.status }).from(aiPendingActions).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.userId, userId)));
  if (!row) return;
  // A card that is running or unknown is still open: its origin is what lets it be settled (see advanceCard), so nothing here (retention, clearing the
  // chat, a settlement) may clear it. It is scrubbed once it reaches a terminal status.
  if (row.status === "running" || row.status === "unknown") return;
  // The origin goes with the payload: once a card can no longer run, its turn, call and field provenance have no further use.
  await db.update(aiPendingActions).set({ payload: {}, origin: null, preview: maskPreview(row.preview as PreviewLines) }).where(eq(aiPendingActions.id, id));
  const msgs = await db.select({ id: aiChatMessages.id, cards: aiChatMessages.cards }).from(aiChatMessages).where(and(eq(aiChatMessages.userId, userId), sql`${aiChatMessages.cards} @> ${JSON.stringify([{ type: "preview", actionId: id }])}::jsonb`));
  for (const m of msgs) {
    const cards = (Array.isArray(m.cards) ? (m.cards as { type: string; actionId?: string; preview?: PreviewLines }[]) : []).map((c) => (c && typeof c === "object" && c.type === "preview" && c.actionId === id && c.preview ? { ...c, preview: maskPreview(c.preview) } : c));
    await db.update(aiChatMessages).set({ cards }).where(eq(aiChatMessages.id, m.id));
  }
}

/**
 * The access a card or a stored chat was made under: the live role, the live branch list and the credential version (which every password reset
 * and deactivation moves). Read from the database, never from a request's scope, so every caller computes the same value.
 */
export async function authRevision(db: DB, userId: string): Promise<string> {
  const [[u], bs] = await Promise.all([
    db.select({ role: users.role, active: users.active, deletedAt: users.deletedAt, v: users.sessionVersion }).from(users).where(eq(users.id, userId)),
    db.select({ b: userBranches.branchId }).from(userBranches).where(eq(userBranches.userId, userId)),
  ]);
  const parts = u ? [u.role, u.active && !u.deletedAt ? "on" : "off", String(u.v), bs.map((b) => b.b).sort().join(",")] : ["gone"];
  return createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 32);
}

/** Cancels every open card of a user (history cleared, signed out, access changed) and empties their payloads. */
export async function cancelAllPending(db: DB, userId: string): Promise<number> {
  // Cancel and scrub together: a scrub that fails must not leave cancelled rows with their payload intact.
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    const rows = await tx.update(aiPendingActions).set({ status: "cancelled" }).where(and(eq(aiPendingActions.userId, userId), eq(aiPendingActions.status, "pending"))).returning({ id: aiPendingActions.id });
    for (const r of rows) await scrubPending(tx, userId, r.id);
    return rows.length;
  });
}

/**
 * Keeps the stored chat and the open cards tied to the access they were made under. The first time (no state row yet, e.g. after the migration)
 * and whenever the access changed since, the chat is deleted and the open cards are cancelled. Cheap when nothing changed: one read.
 */
export async function ensureAssistantRev(db: DB, userId: string): Promise<string> {
  const rev = await authRevision(db, userId);
  const [cur] = await db.select({ r: aiUserState.authRev }).from(aiUserState).where(eq(aiUserState.userId, userId));
  if (cur?.r === rev) return rev;
  await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`gc-ai-rev:${userId}`}))`);
    const [again] = await tx.select({ r: aiUserState.authRev }).from(aiUserState).where(eq(aiUserState.userId, userId));
    if (again?.r === rev) return;
    await cancelAllPending(tx, userId);
    await tx.delete(aiChatMessages).where(eq(aiChatMessages.userId, userId));
    await tx.insert(aiUserState).values({ userId, authRev: rev }).onConflictDoUpdate({ target: aiUserState.userId, set: { authRev: rev, updatedAt: new Date() } });
  });
  return rev;
}
