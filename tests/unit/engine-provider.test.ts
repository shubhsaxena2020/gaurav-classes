import { describe, expect, it, vi } from "vitest";
import { agentConfigFromEnv, chatAvailable, gatewayUp, openAiChat, resetGatewayProbe } from "@/server/ai/agent/llm";

const ok = () => Response.json({ choices: [{ message: { content: "Hello" } }] });
const config = { baseUrl: "https://model.test/v1", apiKey: "test", model: "primary" };

describe("assistant provider", () => {
  const backup = { baseUrl: "https://spare.test/v1", apiKey: "spare-fixture", model: "reserve" };

  it("requires a complete spare on a listed origin", () => {
    const env = { NODE_ENV: "production" as const, AI_BASE_URL: config.baseUrl, AI_API_KEY: config.apiKey, AI_MODEL: config.model,
      AI_ALLOWED_ORIGINS: "https://model.test", AI_BACKUP_BASE_URL: backup.baseUrl, AI_BACKUP_API_KEY: backup.apiKey, AI_BACKUP_MODEL: backup.model };
    expect(agentConfigFromEnv(env)?.backup).toBeUndefined();
    env.AI_ALLOWED_ORIGINS += ",https://spare.test";
    expect(agentConfigFromEnv(env)?.backup).toEqual(backup);
    expect(agentConfigFromEnv({ ...env, AI_BACKUP_MODEL: "" })?.backup).toBeUndefined();
  });

  it.each([401, 402, 403, 429, 503, "network"])("switches connections after %s without sharing credentials or headers", async status => {
    const calls: string[] = [];
    const llm = openAiChat({ ...config, extraHeaders: { "X-Session": "primary" }, backup }, async (url, init) => {
      const headers = new Headers(init?.headers);
      calls.push(String(url));
      if (url === backup.baseUrl + "/chat/completions") {
        expect(headers.get("Authorization")).toBe("Bearer " + backup.apiKey);
        expect(headers.has("X-Session")).toBe(false);
        expect(JSON.parse(String(init?.body)).model).toBe(backup.model);
        return ok();
      }
      expect(headers.get("Authorization")).toBe("Bearer " + config.apiKey);
      if (typeof status !== "number") throw new TypeError();
      return new Response(null, { status });
    });
    expect((await llm.chat([])).content).toBe("Hello");
    expect(calls).toHaveLength(status === 503 || status === "network" ? 3 : 2);
  });

  it("stays available when only the second account on the same gateway works", async () => {
    resetGatewayProbe();
    const route = { ...backup, baseUrl: config.baseUrl };
    const fetcher: typeof fetch = async (_, init) => new Response(null, {
      status: new Headers(init?.headers).get("Authorization") === "Bearer " + backup.apiKey ? 200 : 401,
    });
    expect(await chatAvailable({ ...config, backup: route }, fetcher)).toBe(true);
  });

  it("retries a failed probe once", async () => {
    resetGatewayProbe();
    const fetcher = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValueOnce(new Response());
    expect(await gatewayUp(config.baseUrl, config.apiKey, fetcher)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each(["temperature", "max_tokens", "reasoning_effort"])("drops unsupported %s without probing", async reason => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(reason, { status: 400 })).mockResolvedValueOnce(ok());
    const text = vi.fn();
    expect((await openAiChat(config, fetcher).chat([], { onText: text })).content).toBe("Hello");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(text).toHaveBeenCalledWith("Hello");
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ stream: true, reasoning_effort: process.env.AI_REASONING_EFFORT || "low" });
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).not.toHaveProperty(reason);
    expect(fetcher.mock.calls[0][0]).toMatch(/chat\/completions$/);
  });

  it.each([429, 503, "network", "empty"])("retries %s once, then uses fallback", async problem => {
    vi.stubEnv("AI_FALLBACK_MODEL", "secondary");
    try {
      const models: string[] = [];
      const llm = openAiChat(config, async (_, init) => {
        models.push(JSON.parse(String(init?.body)).model);
        if (models.length === 3) return ok();
        if (problem === "network") throw new TypeError("offline");
        return typeof problem === "number" ? new Response(null, { status: problem }) : Response.json({ choices: [] });
      });
      expect((await llm.chat([])).content).toBe("Hello");
      expect(models).toEqual(["primary", "primary", "secondary"]);
    } finally { vi.unstubAllEnvs(); }
  });

  it.each([401, 403, 404])("skips straight to the fallback on HTTP %s", async status => {
    vi.stubEnv("AI_FALLBACK_MODEL", "secondary");
    try {
      const fetcher = vi.fn().mockResolvedValueOnce(new Response(null, { status })).mockResolvedValueOnce(ok());
      expect((await openAiChat(config, fetcher).chat([])).content).toBe("Hello");
      expect(fetcher.mock.calls.map(c => JSON.parse(c[1].body).model)).toEqual(["primary", "secondary"]);
    } finally { vi.unstubAllEnvs(); }
  });

  it("clears partial text before another attempt", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('data: {"choices":[{"delta":{"content":"Wrong"}}]}\n',
      { headers: { "Content-Type": "text/event-stream" } })).mockResolvedValueOnce(ok());
    const shown: string[] = [];
    await openAiChat(config, fetcher).chat([], { onText: t => shown.push(t) });
    expect(shown).toEqual(["Wrong", "", "Hello"]);
  });

  it("decodes split SSE and interleaved tools without showing reasoning", async () => {
    const chunks = [
      { reasoning_content: "secret" }, { content: "Fee " }, { content: "₹" },
      { tool_calls: [{ index: 1, id: "b", function: { name: "list", arguments: "{" } }] },
      { tool_calls: [{ index: 0, id: "a", function: { name: "query", arguments: "{}" } }, { index: 1, function: { name: "_tests", arguments: "}" } }] },
    ];
    const source = chunks.map(delta => "data: " + JSON.stringify({ choices: [{ delta }] }) + "\r\n\r\n").join("") + "data: [DONE]";
    const bytes = new TextEncoder().encode(source);
    const llm = openAiChat(config, async () => new Response(new ReadableStream({
      start(c) { for (const byte of bytes) c.enqueue(Uint8Array.of(byte)); c.close(); },
    }), { headers: { "Content-Type": "text/event-stream" } }));
    const shown: string[] = [];
    const out = await llm.chat([], { onText: t => shown.push(t) });
    expect(shown).toEqual(["Fee ", "Fee ₹"]);
    expect(out.toolCalls.map(c => [c.id, c.function.name, c.function.arguments])).toEqual([["a", "query", "{}"], ["b", "list_tests", "{}"]]);
  });
});
