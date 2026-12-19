import { AiProviderError, expandHeaders, isRedirect, isSafeBaseUrl, parseExtraHeaders } from "../provider";

/**
 * The chat-with-tools seam for the assistant and the test generator. OpenAI-compatible (9Router in production):
 * AI_BASE_URL + AI_API_KEY + (AI_AGENT_MODEL or AI_MODEL). Every body sends "stream": false (9Router returns an empty
 * or SSE body otherwise). AI_TEST_PROVIDER=scripted selects the deterministic scripted model used by CI; in a production build it is
 * ignored unless AI_E2E_SCRIPTED=1 is also set (the Playwright run starts `next start`, which is a production build).
 */
export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
export type ToolDef = { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } };
export type ChatResult = { content: string | null; toolCalls: ToolCall[] };

export interface ChatLlm {
  name: string;
  model: string;
  chat(messages: ChatMessage[], opts?: { tools?: ToolDef[]; timeoutMs?: number; maxTokens?: number; json?: boolean; temperature?: number }): Promise<ChatResult>;
}

/** The endpoint cannot be reached at all (laptop off, tunnel down). The UI shows the "offline" message. */
export class AiOfflineError extends AiProviderError {
  constructor() {
    super("offline");
  }
}
export const AI_OFFLINE_MESSAGE = "AI assistant is offline right now. Nothing was changed. You can do this from the normal screens, or try again in a few minutes.";
export const AI_DISABLED_MESSAGE = "The AI assistant has been switched off by the administrator.";

export const agentDisabled = (env: NodeJS.ProcessEnv = process.env) => env.AI_AGENT_DISABLED === "1" || env.AI_AGENT_DISABLED === "true";

export type LlmConfig = { baseUrl: string; apiKey: string; model: string; extraHeaders?: Record<string, string> };

export function agentConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LlmConfig | null {
  const baseUrl = env.AI_BASE_URL;
  const apiKey = env.AI_API_KEY;
  const model = env.AI_AGENT_MODEL || env.AI_MODEL;
  const extraHeaders = parseExtraHeaders(env.AI_EXTRA_HEADERS);
  return baseUrl && apiKey && model && isSafeBaseUrl(baseUrl) && extraHeaders ? { baseUrl, apiKey, model, extraHeaders } : null;
}

/** The scripted stand-in model: never in production, unless the E2E flag is explicitly set too. */
export const scriptedAllowed = (env: NodeJS.ProcessEnv = process.env) => env.AI_TEST_PROVIDER === "scripted" && (env.NODE_ENV !== "production" || env.AI_E2E_SCRIPTED === "1");

const probeCache = new Map<string, { ok: boolean; at: number }>();

/** A fast reachability check of the gateway (3 s). Cached for 20 s when up and 5 s when down, so an outage never makes pages hang. */
export async function gatewayUp(baseUrl: string, apiKey: string, fetchImpl: typeof fetch = fetch, now = Date.now(), extraHeaders: Record<string, string> = {}): Promise<boolean> {
  const hit = probeCache.get(baseUrl);
  if (hit && now - hit.at < (hit.ok ? 20_000 : 5_000)) return hit.ok;
  let ok = false;
  try {
    const res = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/models`, { headers: { "User-Agent": "gaurav-classes/1.0", ...expandHeaders(extraHeaders, "assistant"), Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(3_000), redirect: "manual" });
    ok = !isRedirect(res) && res.status < 500 || res.status === 503; // any answer at all means the gateway is reachable; 502/504 from a dead tunnel are not
  } catch {
    ok = false;
  }
  probeCache.set(baseUrl, { ok, at: now });
  return ok;
}
export const resetGatewayProbe = () => probeCache.clear();

export function openAiChat(cfg: LlmConfig, fetchImpl: typeof fetch = fetch): ChatLlm {
  const base = cfg.baseUrl.replace(/\/+$/, "");
  return {
    name: "openai-compatible",
    model: cfg.model,
    async chat(messages, opts = {}) {
      if (!(await gatewayUp(base, cfg.apiKey, fetchImpl, Date.now(), cfg.extraHeaders))) throw new AiOfflineError();
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 60_000);
      try {
        const body: Record<string, unknown> = { model: cfg.model, stream: false, temperature: opts.temperature ?? 0, max_tokens: opts.maxTokens ?? 2000, messages };
        if (opts.tools?.length) {
          body.tools = opts.tools;
          body.tool_choice = "auto";
        }
        const res = await fetchImpl(`${base}/chat/completions`, { method: "POST", headers: { "User-Agent": "gaurav-classes/1.0", ...expandHeaders(cfg.extraHeaders, "assistant"), "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` }, body: JSON.stringify(body), signal: ctl.signal, redirect: "manual" });
        if (isRedirect(res)) {
          probeCache.delete(base);
          throw new AiProviderError("redirect refused");
        }
        if (!res.ok) {
          probeCache.delete(base);
          throw new AiProviderError(`HTTP ${res.status}`);
        }
        const data = (await res.json()) as { choices?: { message?: { content?: unknown; tool_calls?: unknown } }[] };
        const msg = data.choices?.[0]?.message;
        const toolCalls = (Array.isArray(msg?.tool_calls) ? msg.tool_calls : []).filter((t): t is ToolCall => !!t && typeof t === "object" && typeof (t as ToolCall).function?.name === "string");
        const content = typeof msg?.content === "string" && msg.content.trim() ? msg.content : null;
        if (!content && !toolCalls.length) throw new AiProviderError("empty answer");
        return { content, toolCalls: toolCalls.map((t, i) => ({ id: t.id || `call_${i}`, type: "function" as const, function: { name: t.function.name, arguments: typeof t.function.arguments === "string" ? t.function.arguments : JSON.stringify(t.function.arguments ?? {}) } })) };
      } catch (e) {
        if (e instanceof AiProviderError) throw e;
        if ((e as Error)?.name === "AbortError") throw new AiProviderError("timeout");
        probeCache.delete(base);
        throw new AiOfflineError();
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** The model for this process, or null when the assistant is not configured at all (treated as offline). */
export async function chatLlmFromEnv(env: NodeJS.ProcessEnv = process.env): Promise<ChatLlm | null> {
  if (scriptedAllowed(env)) {
    const { scriptedLlm } = await import("./scripted");
    return scriptedLlm();
  }
  const cfg = agentConfigFromEnv(env);
  return cfg ? openAiChat(cfg) : null;
}
