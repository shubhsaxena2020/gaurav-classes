import { AsyncLocalStorage } from "node:async_hooks";
import { and, eq, inArray } from "drizzle-orm";
import type { DB } from "@/db";
import { aiCalls, aiChatMessages as chat, aiPendingActions as pending, tests } from "@/db/schema";
import { AuthzError, UserError } from "@/lib/errors";
import { chatThread } from "./chat-thread";
import type { MemoryCard } from "./memory";

type State = MemoryCard & {
  replyId: string; attachments: string[]; heartbeat: number; stopped?: boolean; done?: boolean;
  previews?: string[]; papers?: string[]; calls?: string[];
};
export type Ticket = { userId: string; id?: string; replyId?: string; stop: AbortController; /** set while this turn owns a long job */ job?: (db: DB, renew: boolean) => Promise<void> };
export const currentTurn = new AsyncLocalStorage<Ticket>();
const stopped = () => new UserError("This message was stopped.");
const owned = (id: string, userId: string) => and(eq(chat.id, id), eq(chat.userId, userId), eq(chat.role, "user"));
async function locked(db: DB, id: string, userId: string) {
  const [row] = await db.select().from(chat).where(owned(id, userId)).for("update");
  return { row, state: (row?.cards as State[])?.[0] };
}
async function discard(db: DB, userId: string, s: State) {
  if (s.previews?.length) await db.update(pending).set({ status: "cancelled", payload: {}, preview: {} })
    .where(and(eq(pending.userId, userId), eq(pending.status, "pending"), inArray(pending.id, s.previews)));
  if (s.papers?.length) await db.update(tests).set({ deletedAt: new Date() })
    .where(and(eq(tests.createdBy, userId), eq(tests.status, "draft"), inArray(tests.id, s.papers)));
  if (s.calls?.length) await db.update(aiCalls).set({ feature: "assistant_cancelled" })
    .where(and(eq(aiCalls.userId, userId), eq(aiCalls.feature, "assistant"), inArray(aiCalls.id, s.calls)));
}

// The caller holds the same row lock as trackTurn and will delete it in this transaction.
export async function discardUnfinished(tx: DB, userId: string, cards: unknown) {
  const state = (cards as State[])[0];
  if (state?.replyId && !state.done) await discard(tx, userId, state);
}

/** A long job keeps the drafts it has already saved, so it can be continued. */
export async function cancelTurn(db: DB, userId: string, id: string, keepDrafts = false) {
  return db.transaction(async raw => {
    const tx = raw as unknown as DB;
    const { state } = await locked(tx, id, userId);
    if (!state?.replyId || state.done) return false;
    await discard(tx, userId, keepDrafts ? { ...state, papers: [] } : state);
    await tx.update(chat).set({ cards: [{ ...state, stopped: true }] }).where(owned(id, userId));
    return true;
  });
}

// Called inside the same short transaction as each saved effect. A stale worker
// cannot commit work after cancellation or takeover, even on a different server.
export async function trackTurn(tx: DB, kind: "previews" | "papers" | "calls" | "done" | "heartbeat", value?: string) {
  const ticket = currentTurn.getStore();
  if (!ticket?.id || !ticket.replyId) return;
  const { id, userId, replyId } = ticket;
  const { state } = await locked(tx, id, userId);
  if (!state || state.replyId !== replyId || state.stopped || state.done) throw stopped();
  if (kind === "done") state.done = true;
  else if (kind !== "heartbeat" && value) (state[kind] ??= []).push(value);
  state.heartbeat = Date.now();
  await tx.update(chat).set({ cards: [state] }).where(owned(id, userId));
}

export async function checkTurn(db: DB) {
  const ticket = currentTurn.getStore();
  await ticket?.job?.(db, false);
  if (!ticket?.id || !ticket.replyId) return;
  const [row] = await db.select({ cards: chat.cards }).from(chat).where(owned(ticket.id, ticket.userId));
  const s = (row?.cards as State[])?.[0];
  if (!s || s.replyId !== ticket.replyId || s.stopped || s.done) throw stopped();
}

export async function acquire(db: DB, ticket: Ticket, content: string, memory: MemoryCard, attachments: string[], now: Date, signal?: AbortSignal) {
  if (!ticket.id) return;
  const id = ticket.id, userId = ticket.userId;
  const next: State = { ...memory, thread: chatThread.getStore(), attachments, replyId: crypto.randomUUID(), heartbeat: Date.now() };
  const [inserted] = await db.insert(chat).values({ id, userId, content, role: "user", createdAt: now, cards: [next] })
    .onConflictDoNothing().returning({ id: chat.id });
  if (inserted) { ticket.replyId = next.replyId; return; }
  const deadline = Date.now() + 260_000;
  do {
    signal?.throwIfAborted();
    const result = await db.transaction(async raw => {
      const tx = raw as unknown as DB;
      const { row, state } = await locked(tx, id, userId);
      if (!state?.replyId || (state.thread ?? "") !== (next.thread ?? "") || row.content !== content || state.child !== memory.child ||
          state.branches.some(b => !memory.branches.includes(b)) || JSON.stringify(state.attachments) !== JSON.stringify(attachments)) throw new AuthzError();
      if (state.stopped) throw stopped();
      const [answer] = await tx.select().from(chat).where(and(eq(chat.id, state.replyId), eq(chat.userId, userId), eq(chat.role, "assistant")));
      if (answer) return answer;
      if (Date.now() - (state.heartbeat ?? +row.createdAt) <= 30_000) return;
      await discard(tx, userId, state);
      next.heartbeat = Date.now();
      await tx.update(chat).set({ cards: [next] }).where(owned(id, userId));
      return "takeover" as const;
    });
    if (result === "takeover") { ticket.replyId = next.replyId; return; }
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 350));
  } while (Date.now() < deadline);
  throw new UserError("The answer is still being prepared. Try again to reconnect.");
}

export async function releaseFailed(db: DB, ticket: Ticket) {
  if (!ticket.id || !ticket.replyId) return;
  const id = ticket.id;
  await db.transaction(async raw => {
    const tx = raw as unknown as DB;
    const { state } = await locked(tx, id, ticket.userId);
    if (!state || state.replyId !== ticket.replyId || state.done || state.stopped) return;
    await discard(tx, ticket.userId, state);
    await tx.update(chat).set({ cards: [{ ...state, heartbeat: 0 }] }).where(owned(id, ticket.userId));
  });
}
