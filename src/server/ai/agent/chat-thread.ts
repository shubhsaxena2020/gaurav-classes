import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";
import { aiChatMessages as chat } from "@/db/schema";

// The existing last, private card carries the thread alongside branch and child scope.
// Untagged messages form the original conversation.
export const chatThread = new AsyncLocalStorage<string>();
export const threadKey = sql<string>`coalesce(${chat.cards}->-1->>'thread','')`;
export const inThread = (id = chatThread.getStore() ?? "") => sql`${threadKey} = ${id}`;
