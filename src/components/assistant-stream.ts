import type { AgentEvent, AgentStep, JobView } from "@/server/ai/agent/events";
import type { TurnCard } from "@/server/ai/agent/loop";
import { clientId } from "@/lib/client-id";

export type TurnEvent = AgentEvent<TurnCard>;
export type Reply = {
  content: string;
  cards: TurnCard[];
  steps: AgentStep[];
  suggestions: string[];
  offline?: boolean;
  interrupted?: boolean;
  error?: string;
  seconds?: number;
  stopped?: boolean;
  /** Where a long order stands. */
  job?: JobView;
};

/** The same draft or file, made again later in a long order, takes the earlier one's place. */
const cardKey = (card: TurnCard) => card.type === "paper" ? "paper " + card.testId : card.type === "file" ? "file " + card.name : JSON.stringify(card);

// These are progress events and hints from our own controls, never the user's text.
export function applyEvent(reply: Reply, event: TurnEvent, activity?: string): Reply {
  switch (event.type) {
    case "step": {
      const steps = [...reply.steps];
      const index = steps.findIndex(s => s.id === event.step.id);
      const step = { ...event.step };
      const internal = /\b[a-z]+(?:_[a-z]+)+\b/i;
      if (activity && ["Checking records", "Creating the file", "Checking your child’s records"].includes(step.label)) step.label = activity;
      if (internal.test(step.label)) step.label = "Preparing your answer";
      if (step.agent && internal.test(step.agent)) delete step.agent;
      if (step.detail && internal.test(step.detail)) delete step.detail;
      if (index < 0) steps.push(step);
      else steps[index] = step;
      return { ...reply, steps };
    }
    case "job": return { ...reply, job: event.job };
    case "text": return { ...reply, content: event.text };
    case "card": return { ...reply, cards: [...reply.cards, event.card] };
    case "suggestions": return { ...reply, suggestions: event.items.filter(item =>
      !reply.cards.some(c => c.type === "choices" && c.options.includes(item))) };
    case "error": return { ...reply, error: event.message };
    case "done": return { ...reply, cards: event.cards ?? reply.cards, offline: event.offline || event.outcome === "offline" };
    default: return reply;
  }
}

/** Transport chunks can end inside a character or contain several events. */
export async function readTurn(body: ReadableStream<Uint8Array>, receive: (event: TurnEvent) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  let timeout = setTimeout(cancel, 45_000);
  const deadline = setTimeout(cancel, 270_000);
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
        if (event.type !== "ping") receive(event);
        if (event.type === "done" || event.type === "error") return;
      }
      if (done) throw new Error("Incomplete answer");
    }
  } finally {
    clearTimeout(timeout);
    clearTimeout(deadline);
    cancel();
  }
}

// Only one read at a time. A healthy heartbeat resets the failure budget.
export function watchReply<T>(read: () => Promise<T>, receive: (next: T) => boolean, problem: (expired: boolean) => void) {
  let active = true, busy = false, delay = 1000, generation = 0;
  let timer: ReturnType<typeof setTimeout>;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    active = false;
    clearTimeout(timer);
    clearTimeout(deadline);
    document.removeEventListener("visibilitychange", schedule);
  };
  function schedule() {
    clearTimeout(timer);
    if (active && !busy && !document.hidden) timer = setTimeout(check, delay);
  }
  async function check() {
    if (document.hidden || !active) return;
    busy = true;
    const current = generation;
    deadline ??= setTimeout(() => {
      if (document.hidden) {
        // A suspended tab may never receive its pending read. Recheck once visible.
        generation++;
        busy = false;
        deadline = undefined;
        delay = 1000;
      } else { stop(); problem(true); }
    }, 60_000);
    try {
      const next = await read();
      if (!active || generation !== current) return;
      clearTimeout(deadline);
      deadline = undefined;
      if (receive(next)) return stop();
      delay = 2000;
    } catch {
      if (!active || generation !== current) return;
      problem(false);
      delay = Math.min(16000, delay * 2);
    }
    busy = false;
    schedule();
  }
  document.addEventListener("visibilitychange", schedule);
  schedule();
  return stop;
}

class AttachmentError extends Error {}

async function shrink(file: File) {
  if (file.size <= 4 * 1024 * 1024 || !/\.(jpe?g|png|webp)$/i.test(file.name)) return file;
  const image = await createImageBitmap(file).catch(() => null);
  if (!image) throw new AttachmentError("I couldn’t open " + file.name + ". Choose a JPG, PNG or WebP photo.");
  try {
    const scale = Math.min(1, 2200 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const jpg = await new Promise<Blob | null>(done => canvas.toBlob(done, "image/jpeg", 0.86));
    if (!jpg || jpg.size > 5 * 1024 * 1024) throw new AttachmentError("Please crop " + file.name + " to just the page.");
    return new File([jpg], file.name.replace(/\.[^.]+$/, ".jpg"), { type: "image/jpeg" });
  } finally {
    image.close();
  }
}

async function upload(file: File, signal: AbortSignal) {
  const data = new FormData();
  data.set("file", await shrink(file));
  const response = await fetch("/api/assistant/files", { method: "POST", body: data, signal });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.id) throw new AttachmentError(result?.error || "Couldn’t attach " + file.name + ". Try a different file.");
  return result.id as string;
}

export const emptyReply: Reply = { content: "", cards: [], steps: [], suggestions: [] };

export async function requestTurn(text: string, files: File[], signal: AbortSignal, render: (reply: Reply) => void, id = clientId(), attachments: string[] = [], thread?: string, previous?: Reply, activity?: string, carry?: string) {
  const started = performance.now();
  let reply: Reply = previous ? { ...emptyReply, cards: previous.cards, content: previous.content, job: previous.job } : emptyReply;
  const finished = new Map(reply.cards.map(card => [cardKey(card), card]));
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const stop = () => controller.abort();
    signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(stop, 45_000);
    let paint: ReturnType<typeof setTimeout> | undefined;
    try {
      signal.throwIfAborted();
      for (const file of files.slice(attachments.length)) {
        const label = "Uploading " + (attachments.length + 1) + " of " + files.length + " · " + file.name;
        render({ ...reply, steps: [{ id: "upload", label, status: "running" }] });
        attachments.push(await upload(file, controller.signal));
      }
      const response = await fetch("/api/assistant/turn", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(carry ? { continue: carry, thread } : { text, attachments, clientId: id, thread: thread || undefined }), signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        const result = await response.json().catch(() => null);
        reply = { ...reply, error: result?.error || "Couldn’t send this message. Please try again." };
        break;
      }
      clearTimeout(timer);
      await readTurn(response.body, event => {
        reply = applyEvent(reply, event, activity);
        // A retry may replay the same card events before its authoritative done event.
        if (event.type === "card") finished.set(cardKey(event.card), event.card);
        if ((event.type !== "done" || reply.offline) && finished.size) reply = { ...reply, cards: [...finished.values()] };
        // Text events are cumulative. Paint at most once per frame-sized interval,
        // but never delay a correction, card, progress change or final result.
        if (event.type === "text" && event.text) {
          paint ??= setTimeout(() => { paint = undefined; render(reply); }, 32);
        } else {
          clearTimeout(paint);
          paint = undefined;
          render(reply);
        }
      });
      break;
    } catch (error) {
      if (signal.aborted) { reply = { ...reply, error: "Stopped." }; break; }
      if (error instanceof AttachmentError) { reply = { ...reply, error: error.message }; break; }
      // A continuation is not posted twice: the saved job says where it stands.
      if (!attempt && !carry) {
        reply = { ...reply, steps: [{ id: "retry", status: "running", label: "Reconnecting" }] };
        render(reply);
        continue;
      }
      reply = { ...reply, interrupted: attachments.length === files.length, error: "The connection was interrupted. Your message is still here." };
    } finally {
      clearTimeout(timer);
      clearTimeout(paint);
      signal.removeEventListener("abort", stop);
      controller.abort();
    }
  }
  return { ...reply, seconds: Math.round((performance.now() - started) / 1000) };
}
