import { postCompletion, AiProviderError, expandHeaders, isRedirect, isSafeBaseUrl, parseExtraHeaders } from "../provider";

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
  chat(messages: ChatMessage[], opts?: { tools?: ToolDef[]; timeoutMs?: number; maxTokens?: number; json?: boolean; temperature?: number; feature?: string }): Promise<ChatResult>;
}

/** The endpoint cannot be reached at all (laptop off, tunnel down). The UI shows the "offline" message. */
export class AiOfflineError extends AiProviderError {
  constructor(reason = "offline") {
    super(reason);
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

const probeCache = new Map<string, { ok: boolean; at: number; reason: string }>();

/**
 * Check the gateway twice at most, allowing six seconds per attempt. Cached for 20 s when up and 5 s when down. Only a 2xx answer counts as up:
 * a 401/403 (bad key or missing header), a 404 or a 5xx means a completion would fail too. The feature name goes into the header the same way as on a real call.
 */
export async function gatewayUp(baseUrl: string, apiKey: string, fetchImpl: typeof fetch = fetch, now = Date.now(), extraHeaders: Record<string, string> = {}, feature = "assistant"): Promise<boolean> {
  const key = `${feature}|${baseUrl}`;
  const hit = probeCache.get(key);
  if (hit && now - hit.at < (hit.ok ? 20_000 : 5_000)) return hit.ok;
  let ok = false;
  let reason = "The AI gateway did not respond.";
  for (let attempt = 0; attempt < 2 && !ok; attempt++) {
    try {
      const res = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/models`, { headers: { "User-Agent": "gaurav-classes/1.0", ...expandHeaders(extraHeaders, feature), Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(6000), redirect: "manual" });
      ok = !isRedirect(res) && res.ok;
      reason = [401, 403].includes(res.status) ? "The AI gateway refused access. Ask the administrator to check the connection." : `The AI gateway returned HTTP ${res.status}.`;
      await res.body?.cancel();
    } catch {
      reason = "The AI gateway did not respond.";
    }
  }
  probeCache.set(key, { ok, at: now, reason });
  return ok;
}
export const resetGatewayProbe = () => probeCache.clear();

export function openAiChat(cfg: LlmConfig, fetchImpl: typeof fetch = fetch): ChatLlm {
  const base = cfg.baseUrl.replace(/\/+$/, "");
  return {
    name: "openai-compatible",
    model: cfg.model,
    async chat(messages, opts = {}) {
      const feature = opts.feature ?? "assistant";
      if (!(await gatewayUp(base, cfg.apiKey, fetchImpl, Date.now(), cfg.extraHeaders, feature))) throw new AiOfflineError(probeCache.get(`${feature}|${base}`)?.reason);
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 60_000);
      try {
        const body: Record<string, unknown> = { model: cfg.model, stream: false, temperature: opts.temperature ?? 0, max_tokens: opts.maxTokens ?? 2000, messages };
        if (opts.tools?.length) {
          body.tools = opts.tools;
          body.tool_choice = "auto";
        }
        const res = await postCompletion(fetchImpl, `${base}/chat/completions`, { headers: { "User-Agent": "gaurav-classes/1.0", ...expandHeaders(cfg.extraHeaders, feature), "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` }, signal: ctl.signal }, body);
        if (isRedirect(res)) {
          probeCache.delete(`${feature}|${base}`);
          throw new AiProviderError("redirect refused");
        }
        if (!res.ok) {
          probeCache.delete(`${feature}|${base}`);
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
        probeCache.delete(`${feature}|${base}`);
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
