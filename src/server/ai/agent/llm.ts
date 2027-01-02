import { AiProviderError, directGo, goSession, allowedModels, modelAllowed, spareFromEnv, modelHeaders, trainingRefused, isRedirect, isSafeBaseUrl, parseExtraHeaders } from "../provider";

/**
 * The chat-with-tools seam for the assistant and the test generator. OpenAI-compatible:
 * AI_BASE_URL + AI_API_KEY + (AI_AGENT_MODEL or AI_MODEL). AI_TEST_PROVIDER=scripted selects the deterministic scripted model used by CI; in a production build it is
 * ignored unless AI_E2E_SCRIPTED=1 is also set (the Playwright run starts `next start`, which is a production build).
 */
export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; reasoning_details?: unknown[]; reasoning_model?: string; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
export type ToolDef = { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } };
export type ChatResult = { content: string | null; toolCalls: ToolCall[]; reasoning_details?: unknown[]; reasoning_model?: string; /** the model that really answered, which may be the spare */ model?: string };

export interface ChatLlm {
  name: string;
  model: string;
  chat(messages: ChatMessage[], opts?: { onText?: (text: string) => void; signal?: AbortSignal; tools?: ToolDef[]; timeoutMs?: number; maxTokens?: number; json?: boolean; temperature?: number; feature?: string; branchId?: string; onAttempt?: (event: "start" | "complete" | "refused" | "throttled", competing: boolean) => void }): Promise<ChatResult>;
}

/** The endpoint cannot be reached at all (laptop off, tunnel down). The UI shows the "offline" message. */
export class AiOfflineError extends AiProviderError {
  constructor(reason = "offline") {
    super(reason);
  }
}
export const AI_OFFLINE_MESSAGE = "The assistant is offline, please press Retry.";
export const AI_DISABLED_MESSAGE = "The AI assistant has been switched off by the administrator.";

export const agentDisabled = (env: NodeJS.ProcessEnv = process.env) => env.AI_AGENT_DISABLED === "1" || env.AI_AGENT_DISABLED === "true";

type Connection = { baseUrl: string; apiKey: string; model: string; extraHeaders?: Record<string, string> };
export type LlmConfig = Connection & { fallbackModel?: string; backup?: Connection };

export function agentConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LlmConfig | null {
  const baseUrl = env.AI_BASE_URL;
  const apiKey = env.AI_API_KEY;
  const model = env.AI_AGENT_MODEL || env.AI_MODEL;
  const extraHeaders = parseExtraHeaders(env.AI_EXTRA_HEADERS);
  if (!baseUrl || !apiKey || !model || !isSafeBaseUrl(baseUrl, env) || !extraHeaders) return null;
  const use = allowedModels(env, model, env.AI_FALLBACK_MODEL);
  if (!use) return null;
  const config: LlmConfig = { baseUrl, apiKey, model: use.model, extraHeaders };
  if (use.fallback) config.fallbackModel = use.fallback;
  if (directGo(baseUrl)) return config;
  const spare = env.AI_BACKUP_BASE_URL;
  if (spare && env.AI_BACKUP_API_KEY && env.AI_BACKUP_MODEL && modelAllowed(env, env.AI_BACKUP_MODEL) && isSafeBaseUrl(spare, env))
    config.backup = { baseUrl: spare, apiKey: env.AI_BACKUP_API_KEY, model: env.AI_BACKUP_MODEL };
  return config;
}

/** The scripted stand-in model: never in production, unless the E2E flag is explicitly set too. */
export const scriptedAllowed = (env: NodeJS.ProcessEnv = process.env) => env.AI_TEST_PROVIDER === "scripted" && (env.NODE_ENV !== "production" || env.AI_E2E_SCRIPTED === "1");

const probeCache = new Map<string, { ok: boolean; at: number; reason: string }>();

/**
 * Check the gateway twice at most, allowing six seconds per attempt. Cached for 20 s when up and 5 s when down. Only a 2xx answer counts as up:
 * a 401/403 (bad key or missing header), a 404 or a 5xx means a completion would fail too. The feature name goes into the header the same way as on a real call.
 */
export async function gatewayUp(baseUrl: string, apiKey: string, fetchImpl: typeof fetch = fetch, now = Date.now(), extraHeaders: Record<string, string> = {}, feature = "assistant", backup = false): Promise<boolean> {
  const key = `${feature}|${baseUrl}|${backup}`;
  const hit = probeCache.get(key);
  if (hit && now - hit.at < (hit.ok ? 20_000 : 5_000)) return hit.ok;
  let ok = false;
  let reason = "The AI gateway did not respond.";
  for (let attempt = 0; attempt < 2 && !ok; attempt++) {
    try {
      const res = await fetchImpl(directGo(baseUrl) ? "https://opencode.ai/inference/go/v1/models" : `${baseUrl.replace(/\/+$/, "")}/models`, { headers: { ...modelHeaders(baseUrl, extraHeaders, feature), Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(6000), redirect: "manual" });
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
export const resetGatewayProbe = () => {
  probeCache.clear();
  blockedUntil.clear();
};

/** Models that said "come back later than a minute" (a used-up daily limit), by address and model. Checked again after an hour at most. */
const blockedUntil = new Map<string, number>();
const routeKey = (c: Connection) => c.baseUrl + "|" + c.model;
const isBlocked = (c: Connection) => (blockedUntil.get(routeKey(c)) ?? 0) > Date.now();
function noteLimit(c: Connection, res: Response) {
  const after = res.headers.get("retry-after");
  const seconds = after ? Number(after) || (Date.parse(after) - Date.now()) / 1000 : 0;
  if (!(seconds > 60)) return false;
  blockedUntil.set(routeKey(c), Date.now() + Math.min(seconds, 3600) * 1000);
  return true;
}

export async function chatAvailable(config: LlmConfig, fetchImpl: typeof fetch = fetch) {
  for (const route of [config, config.backup])
    if (route && await gatewayUp(route.baseUrl, route.apiKey, fetchImpl, Date.now(), route.extraHeaders, "assistant", route === config.backup)) return true;
  return false;
}

type Chunk = {
  reasoning_details?: unknown[];
  content?: string;
  tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: unknown } }[];
};

/** OpenAI streams interleave fragments of several tool calls. Never expose reasoning deltas. */
async function completion(res: Response, onText: (text: string) => void, progress: () => void): Promise<ChatResult> {
  const calls = new Map<number, ToolCall>();
  let content = "";
  const details: unknown[] = [];
  function accept(chunk?: Chunk) {
    if (Array.isArray(chunk?.reasoning_details) && chunk.reasoning_details.length) {
      details.push(...chunk.reasoning_details);
      progress();
    }
    if (chunk?.content?.trim() || chunk?.tool_calls?.some(c => c.function?.name || c.function?.arguments)) progress();
    if (typeof chunk?.content === "string") {
      content += chunk.content;
      // Some providers emit an unparsed tool request as prose. Retry it as a protocol error.
      if (content.includes("<｜DSML｜")) throw new AiOfflineError("unparsed tool call");
      if (!calls.size && !"<｜DSML｜".startsWith(content.trimStart())) onText?.(content);
    }
    for (const [i, delta] of (chunk?.tool_calls ?? []).entries()) {
      const index = delta.index ?? i;
      const call = calls.get(index) ?? { id: "", type: "function", function: { name: "", arguments: "" } };
      if (delta.id) call.id = delta.id;
      call.function.name += delta.function?.name ?? "";
      const args = delta.function?.arguments;
      if (args != null) call.function.arguments += typeof args === "string" ? args : JSON.stringify(args);
      calls.set(index, call);
    }
  }
  if (res.body && res.headers.get("content-type")?.includes("text/event-stream")) {
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "", finished = false;
    try {
      while (!finished) {
        const { done, value } = await reader.read();
        const lines = (buffer + (value ?? "")).split("\n");
        buffer = done ? "" : lines.pop()!;
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") { finished = true; break; }
          if (!data) continue;
          const event = JSON.parse(data);
          if (event.error) throw new AiOfflineError();
          const choice = event.choices?.[0];
          accept(choice?.delta ?? choice?.message);
          if (choice?.finish_reason === "length") throw new AiOfflineError("interrupted");
          if (choice?.finish_reason) finished = true;
        }
        if (done && !finished) throw new AiOfflineError("interrupted");
      }
    } finally {
      void reader.cancel().catch(() => {});
    }
  } else {
    const choice = (await res.json()).choices?.[0];
    if (choice?.finish_reason === "length") throw new AiOfflineError("interrupted");
    accept(choice?.message);
  }
  const toolCalls = [...calls.entries()].sort(([a], [b]) => a - b).flatMap(([i, call]) =>
    call.function.name ? [{ ...call, id: call.id || "call_" + i }] : []);
  if (!content.trim() && !toolCalls.length) throw new AiOfflineError("empty answer");
  return { content: content || null, toolCalls, ...(details.length && toolCalls.length ? { reasoning_details: details } : {}) };
}

// One racing turn per branch in this process, with at most two competitors.
const racingBranches = new Set<string>();

const BUSY_WAITS_MS = [1000, 3000, 6000];
const pause = (ms: number, signal: AbortSignal) => new Promise<void>((done, stop) => {
  const timer = setTimeout(done, ms);
  signal.addEventListener("abort", () => { clearTimeout(timer); stop(signal.reason); }, { once: true });
});

export function openAiChat(cfg: LlmConfig, fetchImpl: typeof fetch = fetch, secondary = false): ChatLlm {
  return {
    name: "openai-compatible",
    model: cfg.model,
    async chat(messages, opts = {}) {
      const body: Record<string, unknown> = {
        model: cfg.model, messages, stream: true, temperature: opts.temperature ?? 0,
        max_tokens: opts.maxTokens ?? 2000, reasoning_effort: process.env.AI_REASONING_EFFORT || "low",
      };
      if (opts.tools?.length) Object.assign(body, { tools: opts.tools, tool_choice: "auto" });
      const fallback = cfg.fallbackModel ?? spareFromEnv();
      const session = goSession.getStore() ?? crypto.randomUUID();
      const spare: Connection | undefined = secondary ? undefined : cfg.backup ?? (fallback && fallback !== cfg.model ? { ...cfg, model: fallback } : undefined);
      // A main model whose limit is used up is not asked again until it reopens: the spare gets both tries.
      const spareOnly = !!spare && isBlocked(cfg) && !isBlocked(spare);
      const connections: Connection[] = secondary ? [cfg] : spareOnly ? [spare, spare] : spare ? [cfg, cfg, spare] : [cfg, cfg];
      const budget = AbortSignal.timeout(opts.timeoutMs ?? 60_000);
      const silence = new AbortController();
      // Go may spend the first 20 seconds reasoning before either model emits text.
      // Keep the per-call deadline and let a working fallback finish in that window.
      const firstPiece = !secondary && opts.feature === "assistant" && !directGo(cfg.baseUrl)
        ? setTimeout(() => silence.abort(new AiProviderError("timeout")), 20_000) : undefined;
      const parent = AbortSignal.any([budget, silence.signal, ...(opts.signal ? [opts.signal] : [])]);
      const primary = new AbortController(), alternate = new AbortController();
      const signal = AbortSignal.any([parent, primary.signal]);
      const stalled = Promise.withResolvers<ChatResult>();
      let timer: ReturnType<typeof setTimeout>, racing = false, visible = false;
      let attempts = 0;
      const branch = opts.branchId ?? "default";
      // One competing request per branch in this process. Only a complete reply can
      // replace an in-flight stream, and a failed competitor cannot cancel it.
      const watch = (ms = 8000) => {
        clearTimeout(timer);
        if (secondary || spareOnly || racing || signal.aborted || attempts >= 3) return;
        timer = setTimeout(() => {
          if (signal.aborted || racing || attempts >= 3 || racingBranches.has(branch)) return;
          racingBranches.add(branch);
          racing = true;
          const model = fallback || cfg.model;
          const other = openAiChat(cfg.backup ?? { ...cfg, model }, fetchImpl, true);
          void goSession.run(session, () => other.chat(messages, { ...opts, signal: AbortSignal.any([parent, alternate.signal]), onText: undefined }))
            .then(result => {
              if (signal.aborted) return;
              if (visible) opts.onText?.("");
              if (result.content) opts.onText?.(result.content);
              stalled.resolve(result);
            }, error => {
              if (!alternate.signal.aborted) stalled.reject(error);
            });
        }, ms);
      };
      const run = async () => {
        let unavailable = false, busy = 0;
        const queue = [...connections];
        for (let at = 0; at < queue.length; at++) {
          const connection = queue[at];
          if (unavailable && connection === cfg) continue;
          if (racing) return stalled.promise;
          const url = connection.baseUrl.replace(/\/+$/, "") + "/chat/completions";
          const headers = { ...modelHeaders(connection.baseUrl, connection.extraHeaders, opts.feature ?? "assistant", session), "Content-Type": "application/json", Authorization: "Bearer " + connection.apiKey };
          body.model = connection.model;
          // Provider reasoning is opaque and valid only for the model that wrote it: another model's reasoning makes the whole request fail with HTTP 400.
          body.messages = messages.map(m => {
            if (m.role !== "assistant" || !m.reasoning_details) return m;
            const own = m.reasoning_model === connection.model && connection.model === "iceman-contributor-free";
            return { role: m.role, content: m.content, tool_calls: m.tool_calls, ...(own ? { reasoning_details: m.reasoning_details } : {}) };
          });
          const post = async () => {
            opts.onAttempt?.("start", secondary);
            const response = await fetchImpl(url, { method: "POST", headers, redirect: "manual", signal, body: JSON.stringify(body) });
            if (response.status === 429) opts.onAttempt?.("throttled", secondary);
            else if ([401, 402, 403].includes(response.status)) opts.onAttempt?.("refused", secondary);
            return response;
          };
          attempts++;
          watch(6000);
          let partial = false, why = "";
          try {
            let res = await post();
            if (res.status === 400 || res.status === 422) {
              const reason = (await res.text()).slice(0, 4096);
              why = ": " + reason.slice(0, 100);
              if (directGo(connection.baseUrl) && trainingRefused(reason)) {
                unavailable = true;
                continue;
              }
              const fields = ["temperature", "max_tokens"].filter(k => k in body && reason.includes(k));
              if (res.status === 400 && "reasoning_effort" in body) fields.push("reasoning_effort");
              if (fields.length) {
                for (const key of fields) delete body[key];
                res = await post();
              }
            }
            if (!res.ok) {
              if (!res.bodyUsed) await res.body?.cancel();
              // A model that says to come back much later is not asked again; one that is only overloaded is free a moment later.
              const limited = res.status === 429 && noteLimit(connection, res);
              // Another try already queued (the same model again, then the spare) is taken at once; only before the last is there a wait.
              const overloaded = (res.status === 429 || res.status === 503) && !cfg.backup && !limited;
              if (overloaded && at < queue.length - 1) continue;
              if (overloaded && busy < BUSY_WAITS_MS.length) {
                console.error("[ai-busy] model=" + connection.model + " status=" + res.status + " wait=" + BUSY_WAITS_MS[busy]);
                await pause(BUSY_WAITS_MS[busy++], signal);
                queue.push(connection);
                continue;
              }
              if (res.status >= 500 || res.status === 429 && !cfg.backup && !limited) continue;
              if ([401, 402, 403, 404, 429].includes(res.status)) {
                unavailable = true;
                continue;
              }
              throw new AiProviderError(isRedirect(res) ? "redirect refused" : "HTTP " + res.status + why);
            }
            const result = await completion(res, text => {
              if (signal.aborted) return;
              visible = partial = true;
              opts.onText?.(text);
            }, () => { clearTimeout(firstPiece); watch(); });
            if (!signal.aborted) opts.onAttempt?.("complete", secondary);
            return { ...result, model: connection.model, ...(result.reasoning_details ? { reasoning_model: connection.model } : {}) };
          } catch (e) {
            if (signal.aborted) throw signal.reason instanceof AiProviderError ? signal.reason : new AiProviderError("timeout");
            if (partial) { visible = false; opts.onText?.(""); }
            opts.signal?.throwIfAborted();
            if (budget.aborted) throw new AiProviderError("timeout");
            if (e instanceof AiProviderError && !(e instanceof AiOfflineError)) throw e;
          }
        }
        if (racing) return stalled.promise;
        throw new AiOfflineError();
      };
      try {
        return await Promise.race([run(), stalled.promise.catch(() => {
          // A failed hedge leaves the original stream a chance to finish.
          return new Promise<ChatResult>((_, reject) => {
            if (parent.aborted) reject(new AiProviderError("timeout"));
            else parent.addEventListener("abort", () => reject(new AiProviderError("timeout")), { once: true });
          });
        })]);
      } finally {
        clearTimeout(firstPiece);
        clearTimeout(timer!);
        if (racing) racingBranches.delete(branch);
        primary.abort();
        alternate.abort();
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
