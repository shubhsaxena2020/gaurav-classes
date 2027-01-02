import { it, expect, vi } from "vitest";
import { Boundary, outbound } from "@/server/ai/boundary";
import { GO_BASE, goSession, providerFromEnv } from "@/server/ai/provider";
import { agentConfigFromEnv, openAiChat, type ChatMessage } from "@/server/ai/agent/llm";

const env: NodeJS.ProcessEnv = {
  NODE_ENV: "production", AI_BASE_URL: GO_BASE, AI_ALLOWED_ORIGINS: "https://opencode.ai",
  AI_API_KEY: "fake", AI_MODEL: "iceman-contributor-free", AI_SAMPLE_DATA_ONLY: "1",
  AI_FALLBACK_MODEL: "deepseek-v4.1-flash", AI_BACKUP_BASE_URL: "https://unrelated.invalid",
};
const reply = () => Response.json({ choices: [{ message: { content: "Done" } }] });

it("requires an explicitly fictional local database when either model may train", () => {
  expect(agentConfigFromEnv(env)?.backup).toBeUndefined();
  for (const change of [{ DATABASE_URL: "postgres://example" }, { POSTGRES_URL: "postgres://example" },
    { AI_ALLOWED_ORIGINS: "" }, { AI_SAMPLE_DATA_ONLY: "" }, { VERCEL: "1" },
    { AI_MODEL: "deepseek-v4.1-flash", AI_FALLBACK_MODEL: env.AI_MODEL, AI_SAMPLE_DATA_ONLY: "" }]) {
    expect(agentConfigFromEnv({ ...env, ...change })).toBeNull();
    expect(providerFromEnv({ ...env, ...change }).name).toBe("misconfigured");
  }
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
      reasoning_details: result.reasoning_details, tool_calls: result.toolCalls }, { role: "tool", tool_call_id: "a", content: "answer" }]);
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
  expect(b.in(masked)).toBe("aditi verma");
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
