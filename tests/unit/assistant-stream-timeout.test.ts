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
        }, main ? 3900 : 30);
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
  expect(models.slice(0, 2)).toEqual(["main", fallback || "main"]);
  expect(models).toHaveLength(2);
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

it("ignores keep-alives and reasoning and lets the spare replace a stalled request", async () => {
  vi.useFakeTimers();
  const signals: AbortSignal[] = [], urls: string[] = [];
  const backup = { baseUrl: "https://spare.test/v1", apiKey: "second-fixture", model: "reserve" };
  const llm = openAiChat({ baseUrl: "https://example.com", apiKey: "fixture", model: "main", backup }, async (url, init) => {
    urls.push(String(url));
    signals.push(init!.signal!);
    if (signals.length === 2) return Response.json({ choices: [{ message: { content: "Ready" } }] });
    return new Response(new ReadableStream({
      start(c) {
        const blank = new TextEncoder().encode(': ping\n\ndata: {"choices":[{"delta":{"role":"assistant","reasoning":"wait"}}]}\n\n');
        for (const ms of [1000, 2500, 3700]) setTimeout(() => c.enqueue(blank), ms);
      },
    }), { headers: { "Content-Type": "text/event-stream" } });
  });
  const winners: boolean[] = [];
  const reply = llm.chat([], { onAttempt(event, extra) { if (event === "complete") winners.push(extra); } });
  await vi.advanceTimersByTimeAsync(5999);
  expect(signals).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(51);
  expect(signals).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(5000);
  expect((await reply).content).toBe("Ready");
  expect(winners).toEqual([true]);
  expect(urls.slice(1)).toEqual([backup.baseUrl + "/chat/completions"]);
  expect(signals.every(s => s.aborted)).toBe(true);
});

it("shares the competing request limit across users of a branch", async () => {
  vi.useFakeTimers();
  const starts: boolean[] = [];
  const stop = new AbortController();
  const client = openAiChat({ baseUrl: "https://example.com", apiKey: "fixture", model: "main" }, async (_, init) =>
    new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason))));
  const requests = Array.from({ length: 4 }, () => client.chat([], { branchId: "same", signal: stop.signal,
    onAttempt: (event, extra) => { if (event === "start") starts.push(extra); } }));
  const end = Promise.allSettled(requests);
  await vi.advanceTimersByTimeAsync(9100);
  expect(starts.filter(Boolean)).toHaveLength(1);
  expect(starts).toHaveLength(5);
  stop.abort();
  await end;
});

it("stops a completely silent assistant after twenty seconds, even when both routes stall", async () => {
  vi.useFakeTimers();
  const signals: AbortSignal[] = [];
  const client = openAiChat({ baseUrl: "https://main.test", apiKey: "fixture", model: "main" }, async (_, init) => {
    const signal = init!.signal!;
    signals.push(signal);
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  });
  const result = expect(client.chat([], { feature: "assistant" })).rejects.toThrow(/timeout/i);
  await vi.advanceTimersByTimeAsync(19999);
  expect(signals).toHaveLength(2);
  expect(signals.every(s => !s.aborted)).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  await result;
  expect(signals.every(s => s.aborted)).toBe(true);
});

it("discards a truncated answer and returns the complete backup", async () => {
  vi.stubEnv("AI_FALLBACK_MODEL", "backup");
  const client = openAiChat({ baseUrl: "https://main.test", apiKey: "fixture", model: "main" }, async (_, init) => {
    const main = JSON.parse(String(init?.body)).model === "main";
    return Response.json({ choices: [{ finish_reason: main ? "length" : "stop", message: { content: main ? "Half" : "Complete" } }] });
  });
  expect((await client.chat([])).content).toBe("Complete");
});
