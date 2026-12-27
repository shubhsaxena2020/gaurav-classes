import { afterEach, expect, it, vi } from "vitest";
import { openAiChat } from "@/server/ai/agent/llm";

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
const chunk = (s: string) => new TextEncoder().encode("data: " + JSON.stringify({ choices: [{ delta: { content: s } }] }) + "\n\n");
it.each(["no headers", "stalled", "slow"])("handles a %s provider and cancels the losing request", async mode => {
  vi.useFakeTimers();
  vi.stubEnv("AI_FALLBACK_MODEL", "backup");
  const signals: AbortSignal[] = [], shown: string[] = [];
  const fake: typeof fetch = async (_, init) => {
    const signal = init!.signal!;
    signals.push(signal);
    const main = signals.length === 1;
    if (main && mode === "no headers") return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    return new Response(new ReadableStream({
      start(c) {
        if (main && mode === "stalled") { c.enqueue(chunk("Partial")); return; }
        setTimeout(() => {
          c.enqueue(chunk(main ? "Slow but valid" : "Recovered"));
          c.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
          c.close();
        }, main ? 4100 : 30);
      },
    }), { headers: { "Content-Type": "text/event-stream" } });
  };
  const llm = openAiChat({ baseUrl: "https://example.com", apiKey: "fixture", model: "main" }, fake);
  const reply = llm.chat([{ role: "user", content: "Hello" }], { onText: t => shown.push(t) });
  await vi.advanceTimersByTimeAsync(8100);
  expect(signals).toHaveLength(mode === "slow" ? 1 : 2);
  expect((await reply).content).toBe(mode === "slow" ? "Slow but valid" : "Recovered");
  if (mode !== "slow") expect(signals[0].aborted).toBe(true);
  if (mode === "stalled") expect(shown).toEqual(["Partial", "", "Recovered"]);
});

it.each(["", "main", "backup"])("lets a nine-second response win even with fallback %s also slow", async fallback => {
  vi.useFakeTimers();
  vi.stubEnv("AI_FALLBACK_MODEL", fallback);
  const models: string[] = [];
  const llm = openAiChat({ baseUrl: "https://example.com", apiKey: "fixture", model: "main" }, async (_, init) => {
    models.push(JSON.parse(String(init?.body)).model);
    await new Promise<void>(resolve => setTimeout(resolve, 9000));
    return Response.json({ choices: [{ message: { content: "Completed" } }] });
  });
  const answer = llm.chat([]);
  await vi.advanceTimersByTimeAsync(9100);
  expect((await answer).content).toBe("Completed");
  expect(models).toEqual(["main", fallback || "main"]);
});

it("ends two silent requests at the shared deadline", async () => {
  vi.useFakeTimers();
  vi.stubEnv("AI_FALLBACK_MODEL", "backup");
  const budget = new AbortController();
  let calls = 0;
  const llm = openAiChat({ baseUrl: "https://example.com", apiKey: "fixture", model: "main" }, async (_, init) => {
    calls++;
    return new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)));
  });
  const answer = expect(llm.chat([], { signal: budget.signal })).rejects.toThrow(/timeout/i);
  await vi.advanceTimersByTimeAsync(59000);
  expect(calls).toBe(2);
  budget.abort();
  await answer;
});
