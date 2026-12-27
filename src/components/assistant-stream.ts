import type { AgentEvent, AgentStep } from "@/server/ai/agent/events";
import type { TurnCard } from "@/server/ai/agent/loop";

export type TurnEvent = AgentEvent<TurnCard>;
export type Reply = {
  content: string;
  cards: TurnCard[];
  steps: AgentStep[];
  suggestions: string[];
  offline?: boolean;
  error?: string;
  seconds?: number;
};

export function applyEvent(reply: Reply, event: TurnEvent): Reply {
  switch (event.type) {
    case "step": {
      const steps = [...reply.steps];
      const index = steps.findIndex(s => s.id === event.step.id);
      if (index < 0) steps.push(event.step);
      else steps[index] = event.step;
      return { ...reply, steps };
    }
    case "text": return { ...reply, content: event.text };
    case "card": return { ...reply, cards: [...reply.cards, event.card] };
    case "suggestions": return { ...reply, suggestions: event.items.filter(item =>
      !reply.cards.some(c => c.type === "choices" && c.options.includes(item))) };
    case "error": return { ...reply, error: event.message };
    case "done": return { ...reply, offline: event.offline || event.outcome === "offline" };
    default: return reply;
  }
}

/** Transport chunks can end inside a character or contain several events. */
export async function readTurn(body: ReadableStream<Uint8Array>, receive: (event: TurnEvent) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  // Match the turn route's five-minute limit even if the connection never closes.
  const cancel = () => { void reader.cancel().catch(() => {}); };
  const timeout = setTimeout(cancel, 300_000);
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      const lines = (buffer + decoder.decode(value, { stream: !done })).split("\n");
      buffer = done ? "" : lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        const event: TurnEvent = JSON.parse(line);
        receive(event);
        if (event.type === "done" || event.type === "error") return;
      }
      if (done) throw new Error("Incomplete answer");
    }
  } finally {
    clearTimeout(timeout);
    cancel();
  }
}
