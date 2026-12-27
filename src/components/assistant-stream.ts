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
  const cancel = () => { void reader.cancel().catch(() => {}); };
  let timeout = setTimeout(cancel, 45_000);
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      const lines = (buffer + decoder.decode(value, { stream: !done })).split("\n");
      buffer = done ? "" : lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        const event: TurnEvent = JSON.parse(line);
        clearTimeout(timeout);
        timeout = setTimeout(cancel, 45_000);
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

class AttachmentError extends Error {}

async function upload(file: File, signal: AbortSignal) {
  const data = new FormData();
  data.set("file", file);
  const response = await fetch("/api/assistant/files", { method: "POST", body: data, signal });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.id) throw new AttachmentError(result?.error || "Couldn’t attach " + file.name + ". Try a different file.");
  return result.id as string;
}

export const emptyReply: Reply = { content: "", cards: [], steps: [], suggestions: [] };

export async function requestTurn(text: string, files: File[], signal: AbortSignal, render: (reply: Reply) => void) {
  const started = performance.now();
  const attachments: string[] = [];
  let reply = emptyReply;
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const stop = () => controller.abort();
    signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(stop, 45_000);
    try {
      signal.throwIfAborted();
      for (const file of files.slice(attachments.length)) attachments.push(await upload(file, controller.signal));
      const response = await fetch("/api/assistant/turn", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, attachments }), signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        const result = await response.json().catch(() => null);
        reply = { ...reply, error: result?.error || "Couldn’t send this message. Please try again." };
        break;
      }
      clearTimeout(timer);
      await readTurn(response.body, event => {
        reply = applyEvent(reply, event);
        render(reply);
      });
      break;
    } catch (error) {
      if (signal.aborted) { reply = { ...reply, error: "Stopped." }; break; }
      if (error instanceof AttachmentError) { reply = { ...reply, error: error.message }; break; }
      // Do not create a second draft or preview if the original is already on screen.
      if (!attempt && !reply.cards.some(c => c.type === "paper" || c.type === "preview")) {
        reply = { ...emptyReply, steps: [{ id: "retry", status: "running", label: "Reconnecting" }] };
        render(reply);
        reply = emptyReply;
        continue;
      }
      reply = { ...reply, error: "The connection was interrupted. Your message is still here." };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      controller.abort();
    }
  }
  return { ...reply, seconds: Math.round((performance.now() - started) / 1000) };
}
