import type { ChatCard } from "@/server/ai/agent/loop";

export type Msg = { id: string; role: "user" | "assistant"; content: string; cards: ChatCard[]; offline?: boolean };
export type Reply = { text: string; cards: ChatCard[]; offline?: boolean; stale?: boolean };

/**
 * The messages after a reply to a pressed choice. The pressed label is echoed as the user's message only when the server really took the choice: an old or
 * unknown card (stale) and a reply that never reached the server's history (offline, or a failed request) echo nothing, so the screen never shows a
 * message the server does not have.
 */
export function afterChoice(msgs: Msg[], r: Reply | null, label: string, ids: { user: string; assistant: string }): Msg[] {
  const reply: Msg = r ? { id: ids.assistant, role: "assistant", content: r.text, cards: r.cards, offline: r.offline } : { id: ids.assistant, role: "assistant", content: "We could not reach the assistant. Nothing was changed. Please try again.", cards: [], offline: true };
  const accepted = !!r && !r.stale && !r.offline;
  return [...msgs, ...(accepted ? [{ id: ids.user, role: "user" as const, content: label, cards: [] }] : []), reply];
}

/**
 * The answer whose choices are live on the server: the latest one the server stored. An offline or failed reply is not stored, so it does not retire the
 * buttons of the answer before it (they are still live).
 */
export const liveAssistant = (msgs: Msg[]): Msg | undefined => [...msgs].reverse().find((m) => m.role === "assistant" && !m.offline);
