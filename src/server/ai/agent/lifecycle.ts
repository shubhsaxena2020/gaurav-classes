import { createHash } from "node:crypto";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { aiChatMessages, aiPendingActions, aiUserState, payments, userBranches, users } from "@/db/schema";
import { rowsOf } from "../../rows";
import type { PreviewLines } from "./tools";

import { assistantPaymentKey } from "../key-namespace";
/** What a card is closed with when a payment holds its key but cannot be matched to it: shown on Confirm and in the chat history. */
export const UNVERIFIABLE_PAYMENT = "A payment was recorded under this card's reference but could not be matched to it. Check the receipts list before recording it again.";
/** Tools that call a model or other outside services for minutes: they cannot share a database transaction with their own confirmation. */
export const OUTSIDE_TOOLS = ["generate_test"];
/** A generation claimed more than an hour ago (database clock) and never settled is shown as unknown. */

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

const GENERATION_STALE_RESULT = JSON.stringify({ error: "This run did not report back, so it could not be confirmed. Check the tests list before trying again." });
/** The exact form the claim time is written in (see claimResult in pending.ts, taken from the database clock), with a REAL calendar date: month lengths and leap years are checked, so "2026-02-31" is not a claim time. */
const CLAIM_TIME = "([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9][.][0-9]{3}Z$";
export const CLAIM_RE = `^[0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8]))T${CLAIM_TIME}`;
export const CLAIM_LEAP_RE = `^([0-9]{2}(0[48]|[2468][048]|[13579][26])|(0[048]|[2468][048]|[13579][26])00)-02-29T${CLAIM_TIME}`;
/**
 * Marks generation cards that went quiet as "unknown". ONE bounded statement (at most `limit` rows, oldest first, only the rows that are stale), decided on the
 * DATABASE clock against a claim time the DATABASE wrote, so a skewed or slow app server cannot shift either side. A claim time that is missing or not a real
 * calendar time in the exact form written counts as stale. The candidate rows are taken with FOR UPDATE SKIP LOCKED (a row someone is confirming is left for
 * the next run; this never waits on a lock). Never throws: a failure is logged and the caller carries on (a fee preview must not depend on this).
 * `userId` limits it to one person's cards; the daily retention job runs it for everyone, so it does not wait for a later preview.
 */
export async function reconcileStaleGenerations(db: DB, userId?: string, limit = 25): Promise<number> {
  try {
    const tools = sql.join(OUTSIDE_TOOLS.map((x) => sql`${x}`), sql`, `);
    const rows = rowsOf<{ id: string }>(
      await db.execute(sql`update ai_pending_actions set status = 'unknown', result = ${GENERATION_STALE_RESULT}::jsonb
        where status = 'running' and id in (
          select id from ai_pending_actions
          where status = 'running' and tool in (${tools}) ${userId ? sql`and user_id = ${userId}` : sql``}
            and ((result->>'claimedAt') is null
              or not ((result->>'claimedAt') ~ ${CLAIM_RE} or (result->>'claimedAt') ~ ${CLAIM_LEAP_RE})
              or (result->>'claimedAt') < to_char((now() - interval '1 hour') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
          order by created_at limit ${limit} for update skip locked)
        returning id`),
    );
    return rows.length;
  } catch (e) {
    console.error("generation reconcile failed:", (e as Error)?.name ?? "unknown");
    return 0;
  }
}

/** What the ledger says about a payment card: nothing under its key, a payment that is this card's, one that is not, or one that cannot be checked (the card no longer says what it was for). */
export async function ledgerFor(db: DB, cardId: string, payload: unknown) {
  const [pay] = await db.select({ id: payments.id, receiptNo: payments.receiptNo, amountPaise: payments.amountPaise, branchId: payments.branchId, enrolmentId: payments.enrolmentId, mode: payments.mode, receivedOn: payments.receivedOn, reference: payments.reference }).from(payments).where(eq(payments.idempotencyKey, assistantPaymentKey(cardId)));
  if (!pay) return { state: "none" as const };
  const p = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  // Every part of the payment the card asked for must be on the card to be compared: a missing branch or date is not a wildcard, it makes the row unverifiable.
  if (typeof p.enrolmentId !== "string" || p.amountPaise === undefined || typeof p.mode !== "string" || typeof p.branchId !== "string" || typeof p.receivedOn !== "string") return { state: "unverifiable" as const, pay };
  const ref = (v: unknown) => (typeof v === "string" ? v : "").trim().slice(0, 60);
  // The key alone proves nothing: the row must be this card's enrolment (so student), amount, mode, branch, payment date and reference.
  const same = pay.enrolmentId === p.enrolmentId && pay.amountPaise === Number(p.amountPaise) && pay.mode === p.mode && pay.branchId === p.branchId && pay.receivedOn === p.receivedOn && pay.reference === ref(p.reference);
  return same ? { state: "match" as const, pay } : { state: "mismatch" as const, pay };
}

const ABANDONED = "This was left open and has been closed after a week without finishing. Check the tests list before trying again.";
/**
 * A card that is still "running" or "unknown" a week after it was made will never settle: it is given a terminal status and scrubbed now, so retention never
 * deletes (or keeps) an open card with personal data in it. A payment card is closed from the ledger (the receipt, if the payment exists and is this card's).
 * Each card is handled in its OWN transaction with its row locked (FOR UPDATE SKIP LOCKED: a card someone is settling is left for the next run) and the ledger is
 * read INSIDE that transaction, after the lock, so a payment that committed since the candidate list was read is seen, never closed over. A card whose
 * ledger cannot be read (an error) is left open and untouched, and is not counted.
 */
export async function closeAbandonedCards(db: DB, olderThan: Date, limit: number): Promise<number> {
  const rows = await db.select({ id: aiPendingActions.id, userId: aiPendingActions.userId }).from(aiPendingActions).where(and(inArray(aiPendingActions.status, ["running", "unknown"]), lt(aiPendingActions.createdAt, olderThan))).orderBy(aiPendingActions.createdAt).limit(limit);
  let closed = 0;
  for (const r of rows) {
    try {
      const done = await db.transaction(async (rawTx) => {
        const tx = rawTx as unknown as DB;
        const [cur] = await tx.select({ id: aiPendingActions.id, tool: aiPendingActions.tool, payload: aiPendingActions.payload }).from(aiPendingActions).where(and(eq(aiPendingActions.id, r.id), inArray(aiPendingActions.status, ["running", "unknown"]))).for("update", { skipLocked: true });
        if (!cur) return false; // settled or locked by someone else since the list was read
        let failed = false;
        let result: Record<string, unknown> = { error: ABANDONED };
        if (cur.tool === "record_fee") {
          const l = await ledgerFor(tx, cur.id, cur.payload);
          if (l.state === "match") result = { message: `This payment was already recorded. Receipt ${l.pay.receiptNo}.`, link: { href: `/receipts/${l.pay.id}`, label: "Open receipt" }, branchId: l.pay.branchId };
          else if (l.state === "unverifiable") result = { error: UNVERIFIABLE_PAYMENT };
          else { failed = true; result = { error: "This did not finish and nothing was saved." }; }
        }
        const upd = await tx.update(aiPendingActions).set(failed ? { status: "failed", result } : { status: "cancelled", result }).where(and(eq(aiPendingActions.id, cur.id), inArray(aiPendingActions.status, ["running", "unknown"]))).returning({ id: aiPendingActions.id });
        if (!upd.length) return false;
        await scrubPending(tx, r.userId, cur.id);
        return true;
      });
      if (done) closed++;
    } catch (e) {
      console.error("abandoned card close failed:", (e as Error)?.name ?? "unknown");
    }
  }
  return closed;
}
