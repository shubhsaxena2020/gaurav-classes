import { describe, expect, it, vi } from "vitest";
import { gatewayUp, openAiChat, resetGatewayProbe } from "@/server/ai/agent/llm";

const ok = () => Response.json({ choices: [{ message: { content: "Hello" } }] });
const config = { baseUrl: "https://model.test/v1", apiKey: "test", model: "primary" };

describe("assistant provider", () => {
  it("retries a failed probe once", async () => {
    resetGatewayProbe();
    const fetcher = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValueOnce(new Response());
    expect(await gatewayUp(config.baseUrl, config.apiKey, fetcher)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each(["temperature", "max_tokens", "429", "503"])("handles %s with one retry", async reason => {
    resetGatewayProbe();
    vi.stubEnv("AI_FALLBACK_MODEL", "secondary");
    try {
      const status = Number(reason) || 400;
      const fetcher = vi.fn().mockResolvedValueOnce(new Response()).mockResolvedValueOnce(new Response(reason, { status })).mockResolvedValueOnce(ok());
      expect((await openAiChat(config, fetcher).chat([])).content).toBe("Hello");
      expect(fetcher).toHaveBeenCalledTimes(3);
      const body = JSON.parse(fetcher.mock.calls[2][1].body);
      expect(body.stream).toBe(false);
      if (status === 400) expect(body).not.toHaveProperty(reason);
      else expect(body.model).toBe("secondary");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
