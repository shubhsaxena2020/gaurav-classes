import { beforeEach, it, expect, vi } from "vitest";
import { Boundary, outbound } from "@/server/ai/boundary";
import { GO_BASE, goSession, providerFromEnv } from "@/server/ai/provider";
import { agentConfigFromEnv, openAiChat, resetGatewayProbe, type ChatMessage } from "@/server/ai/agent/llm";

const env: NodeJS.ProcessEnv = {
  NODE_ENV: "production", AI_BASE_URL: GO_BASE, AI_ALLOWED_ORIGINS: "https://opencode.ai",
  AI_API_KEY: "fake", AI_MODEL: "iceman-contributor-free", AI_SAMPLE_DATA: "1",
  AI_FALLBACK_MODEL: "deepseek-v4.1-flash", AI_BACKUP_BASE_URL: "https://unrelated.invalid",
};
beforeEach(resetGatewayProbe);
const reply = () => Response.json({ choices: [{ message: { content: "Done" } }] });

it("uses a training model only where AI_SAMPLE_DATA says the records are invented, hosted or not", () => {
  const hosted = { ...env, DATABASE_URL: "postgres://example", VERCEL: "1", VERCEL_PROJECT_PRODUCTION_URL: "gaurav-classes-demo.vercel.app" };
  expect(agentConfigFromEnv(hosted)).toMatchObject({ model: env.AI_MODEL, fallbackModel: env.AI_FALLBACK_MODEL });
  expect(agentConfigFromEnv(env)?.backup).toBeUndefined();
  expect(providerFromEnv(hosted)).toMatchObject({ model: env.AI_MODEL });
});

it("otherwise refuses it with a log line and answers with the spare model", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  for (const change of [{ AI_SAMPLE_DATA: "" }, { VERCEL_PROJECT_PRODUCTION_URL: "gaurav-classes.vercel.app" }]) {
    const config = agentConfigFromEnv({ ...env, ...change });
    expect(config?.model).toBe(env.AI_FALLBACK_MODEL);
    expect(config?.fallbackModel).toBeUndefined();
    expect(providerFromEnv({ ...env, ...change }).model).toBe(env.AI_FALLBACK_MODEL);
    // A training spare is left out too, and with no other model there is no assistant.
    expect(agentConfigFromEnv({ ...env, ...change, AI_MODEL: env.AI_FALLBACK_MODEL, AI_FALLBACK_MODEL: env.AI_MODEL })?.fallbackModel).toBeUndefined();
    expect(agentConfigFromEnv({ ...env, ...change, AI_FALLBACK_MODEL: "" })).toBeNull();
    expect(providerFromEnv({ ...env, ...change, AI_FALLBACK_MODEL: "" }).name).toBe("misconfigured");
  }
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("iceman-contributor-free refused"));
  warn.mockRestore();
});

it("does not ask a model again once its daily limit is used up, and names the model that really answered", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const asked: string[] = [];
    let open = false;
    const llm = openAiChat(agentConfigFromEnv(env)!, async (_url, init) => {
      const { model } = JSON.parse(String(init!.body));
      asked.push(model);
      return model === env.AI_MODEL && !open ? new Response("limit", { status: 429, headers: { "retry-after": "43598" } }) : reply();
    });
    expect((await llm.chat([])).model).toBe(env.AI_FALLBACK_MODEL);
    await llm.chat([]);
    expect(asked).toEqual([env.AI_MODEL, env.AI_FALLBACK_MODEL, env.AI_FALLBACK_MODEL]);
    open = true;
    vi.advanceTimersByTime(3600_001);
    expect((await llm.chat([])).model).toBe(env.AI_MODEL);
  } finally {
    vi.useRealTimers();
  }
});

it("still tries a busy model twice when it gives no long waiting time", async () => {
  const asked: string[] = [];
  const llm = openAiChat(agentConfigFromEnv(env)!, async (_url, init) => {
    asked.push(JSON.parse(String(init!.body)).model);
    return asked.length === 1 ? new Response("overloaded", { status: 429, headers: { "retry-after": "2" } }) : reply();
  });
  expect((await llm.chat([])).model).toBe(env.AI_MODEL);
  expect(asked).toEqual([env.AI_MODEL, env.AI_MODEL]);
});

it("never sends one model's reasoning to another: a step answered by the spare goes back to the main model without it", async () => {
  const sent: { model: string; messages: Record<string, unknown>[] }[] = [];
  const llm = openAiChat(agentConfigFromEnv(env)!, async (_url, init) => {
    sent.push(JSON.parse(String(init!.body)));
    if (sent.length <= 2) return new Response("busy", { status: 503 });
    if (sent.length > 3) return reply();
    const stream = [{ reasoning_details: [{ type: "reasoning.encrypted", data: "spare" }] }, { tool_calls: [{ id: "a", function: { name: "read", arguments: "{}" } }] }]
      .map(delta => "data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\n").join("");
    return new Response(stream + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  });
  const boundary = new Boundary();
  const { toolCalls, ...rest } = boundary.inResult(await llm.chat([]));
  await llm.chat(outbound(boundary, [{ role: "assistant", ...rest, tool_calls: toolCalls }, { role: "tool", tool_call_id: "a", content: "answer" }]));
  expect(sent.map(r => r.model)).toEqual([env.AI_MODEL, env.AI_MODEL, env.AI_FALLBACK_MODEL, env.AI_MODEL]);
  expect(sent[3].messages[0]).not.toHaveProperty("reasoning_details");
  expect(sent[3].messages[0]).not.toHaveProperty("reasoning_model");
});

it.each([400,403])("handles HTTP %i and replays opaque reasoning only on tool continuation, keeping a single direct session across fallback", async status => {
  const seen: { url: string; headers: Headers; model: string; messages: ChatMessage[] }[] = [];
  const details = [{ type: "reasoning.encrypted", data: "opaque" }];
  const tool = { id: "a", function: { name: "read", arguments: "{}" } };
  const llm = openAiChat(agentConfigFromEnv(env)!, async (url, init) => {
    seen.push({ url: String(url), headers: new Headers(init!.headers), ...JSON.parse(String(init!.body)) });
    if (seen.length === 1) {
      const stream = [{ reasoning_details: details }, { tool_calls: [tool] }].map(delta =>
        "data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\n").join("");
      return new Response(stream + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    }
    if (seen.length === 2) return new Response("Every provider serving this model trains on request data.", { status });
    return reply();
  });
  const boundary = new Boundary(), onText = vi.fn();
  await goSession.run("thread-one", async () => {
    const result = boundary.inResult(await llm.chat([], { onText }));
    expect(onText).not.toHaveBeenCalled();
    const messages = outbound(boundary, [{ role: "assistant", content: null,
      reasoning_details: result.reasoning_details, reasoning_model: result.reasoning_model, tool_calls: result.toolCalls }, { role: "tool", tool_call_id: "a", content: "answer" }]);
    expect((await llm.chat(messages)).content).toBe("Done");
  });
  await goSession.run("thread-two", () => llm.chat([]));
  expect(seen.map(r => r.model)).toEqual([env.AI_MODEL, env.AI_MODEL, env.AI_FALLBACK_MODEL, env.AI_MODEL]);
  expect(seen.map(r => r.headers.get("x-opencode-session"))).toEqual(["thread-one","thread-one","thread-one","thread-two"]);
  expect(seen[1].messages[0]).toHaveProperty("reasoning_details", details);
  expect(seen[2].messages[0]).not.toHaveProperty("reasoning_details");
  for (const request of seen) {
    expect(request.url).toBe(GO_BASE + "/chat/completions");
    expect(request.headers.get("user-agent")).toBe("gaurav-classes-agent/1.0");
  }
});

it("preserves a mixed name as one opaque reference without joining two full names", () => {
  const b = new Boundary({ names: ["Aditi Tiwari", "Nisha Verma"] });
  const masked = b.out("aditi verma");
  expect(masked).toMatch(/^\[STU_[a-z]{5}_\d+\]$/);
  expect(b.in(masked)).toBe("Aditi Verma");
  expect(b.out("Aditi Tiwari Nisha Verma").split(" ")).toHaveLength(2);
});

it("retries a raw provider tool envelope without displaying it as an answer", async () => {
  const onText = vi.fn();
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "<｜DSML｜ calls>..." } }] }))
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "Verified." } }] }));
  const result = await openAiChat(agentConfigFromEnv(env)!, fetcher).chat([], { onText });
  expect(result.content).toBe("Verified.");
  expect(onText.mock.calls.flat().join("")).not.toContain("DSML");
});

it("waits and asks again when the service says it is overloaded, instead of ending the step", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let sent = 0;
  const llm = openAiChat({ ...agentConfigFromEnv(env)!, fallbackModel: undefined }, async () => ++sent <= 2 ? new Response("The inference service is overloaded", { status: 429 }) : reply());
  vi.stubEnv("AI_FALLBACK_MODEL", "");
  expect((await llm.chat([])).content).toBe("Done");
  expect(sent).toBe(3);
  vi.unstubAllEnvs();
}, 20_000);
