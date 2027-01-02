import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

/**
 * The one seam between the app and a language model. The app only ever calls AiProvider.complete(); which model
 * answers is configuration:
 *  - AI_BASE_URL + AI_API_KEY + AI_MODEL all set: any OpenAI-compatible chat-completions server.
 *  - none set: the deterministic demo provider (canned, realistic drafts), but only outside production or with AI_PROVIDER=demo;
 *    a production process that lost its variables fails with a clear message instead of handing out canned drafts.
 *  - only some set: "misconfigured", which fails with a clear message instead of guessing.
 * No key lives in the repository; it is read from the environment only.
 */
export type AiFeature = "fee_reminder" | "mcq_generator" | "assistant" | "test_generator";

export type AiRequest = {
  feature: AiFeature;
  system: string;
  /** Already pseudonymised. This text, and nothing else, is what goes to the model and into ai_calls. */
  prompt: string;
  /** Structured inputs for the demo provider (the real model reads them from `prompt`). Pseudonymised too. */
  payload?: Record<string, unknown>;
};

export interface AiProvider {
  /** "demo" | "openai-compatible" | "misconfigured" */
  name: string;
  model: string;
  complete(req: AiRequest, opts?: { timeoutMs?: number }): Promise<string>;
}

/** A failure with a short, safe label (no response bodies, no prompt text). */
export class AiProviderError extends Error {}

/** The API key travels in a header, so the endpoint must be https. Plain http is allowed only for the machine itself (localhost, 127.0.0.1, [::1]). */
const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
/** Literal private, link-local, loopback or metadata addresses, which a public AI gateway never is. */
const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[::1\]|\[f[cd]|\[fe80)/i;
/**
 * In production the endpoint must be one of the exact origins listed in AI_ALLOWED_ORIGINS (comma separated, e.g. "https://gw.example.com"), with no
 * credentials, query or fragment in the URL, and never a private or loopback address. Without that list production has no AI endpoint at all.
 * Outside production any https URL works, and plain http only for the machine itself (development).
 */
export function isSafeBaseUrl(raw: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    if (env.NODE_ENV === "production" && env.DEMO_OFFLINE !== "1") { // the laptop kit talks to the AI router on the same laptop
      const allowed = (env.AI_ALLOWED_ORIGINS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
      return u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash && !PRIVATE_HOST.test(u.hostname) && allowed.includes(u.origin);
    }
    if (u.protocol === "https:") return true;
    return u.protocol === "http:" && LOOPBACK.includes(u.hostname);
  } catch {
    return false;
  }
}

/** A redirect from the AI endpoint is never followed (it could carry the key and the prompt to another host): it is an error. */
export const isRedirect = (res: { status: number }) => res.status >= 300 && res.status < 400;

/**
 * AI_EXTRA_HEADERS: optional JSON object of extra request headers (e.g. {"x-opencode-session":"gaurav-classes"} for OpenCode Go).
 * Values must be short strings; names that would override authentication or framing are refused. Never logged.
 */
const ALLOWED_HEADERS = new Set(["x-opencode-session", "x-session-id", "x-title", "http-referer", "openai-organization", "openai-project"]);
export function parseExtraHeaders(raw: string | undefined): Record<string, string> | null {
  if (!raw || !raw.trim()) return {};
  try {
    const o = JSON.parse(raw) as unknown;
    if (!o || typeof o !== "object" || Array.isArray(o)) return null;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(o)) {
      if (!/^[A-Za-z0-9-]{1,64}$/.test(k) || !ALLOWED_HEADERS.has(k.toLowerCase())) return null;
      if (typeof v !== "string" || !v || v.length > 200 || /[\r\n]/.test(v)) return null;
      out[k] = v;
    }
    return out;
  } catch {
    return null;
  }
}

/** "{feature}" in a header value becomes the AI feature name, so a session id can be per feature (e.g. "gaurav-classes-{feature}"). */
export const expandHeaders = (h: Record<string, string> | undefined, feature: string): Record<string, string> =>
  Object.fromEntries(Object.entries(h ?? {}).map(([k, v]) => [k, v.replaceAll("{feature}", feature)]));

export const GO_BASE = "https://opencode.ai/inference/go/openai/v1";
export const directGo = (base: string) => base.replace(/\/+$/, "") === GO_BASE;
export const goSession = new AsyncLocalStorage<string>();

/**
 * A model that trains on requests is used only where AI_SAMPLE_DATA=1 says every record is invented (a local demo or the hosted demo).
 * The centre's own production project is refused whatever the setting says.
 */
export function modelAllowed(env: NodeJS.ProcessEnv, model: string) {
  return model !== "iceman-contributor-free" || (directGo(env.AI_BASE_URL ?? "") &&
    env.AI_SAMPLE_DATA === "1" && env.VERCEL_PROJECT_PRODUCTION_URL !== "gaurav-classes.vercel.app");
}

/** Leaves out every model that may not see this data, so a refused main model gives way to the spare. Null when neither may be used. */
export function allowedModels(env: NodeJS.ProcessEnv, model: string, spare?: string) {
  for (const m of new Set([model, spare])) if (m && !modelAllowed(env, m))
    console.warn(`[ai] Model ${m} refused: it trains on requests and this is not a sample-data setup (AI_SAMPLE_DATA=1 with the direct Go address). Using the spare model.`);
  const usable = [model, spare].filter((m): m is string => !!m && modelAllowed(env, m));
  return usable.length ? { model: usable[0], fallback: usable[1] !== usable[0] ? usable[1] : undefined } : null;
}

/** AI_FALLBACK_MODEL, unless it may not see this data. */
export const spareFromEnv = () => {
  const m = process.env.AI_FALLBACK_MODEL;
  return m && modelAllowed(process.env, m) ? m : undefined;
};

export function modelHeaders(base: string, extra: Record<string, string> | undefined, feature: string, session = goSession.getStore() ?? randomUUID()) {
  const headers = expandHeaders(extra, feature);
  if (directGo(base)) {
    for (const k of Object.keys(headers)) if (k.toLowerCase() === "x-opencode-session") delete headers[k];
    headers["x-opencode-session"] = session;
  }
  return { "User-Agent": "gaurav-classes-agent/1.0", ...headers };
}

// Go can deny a training model at the account level even with a valid key.
export const trainingRefused = (reason: string) => reason.includes("trains on request data");

/** One bounded retry. The same timeout, endpoint and credentials apply to both attempts. */
export async function postCompletion(fetchImpl: typeof fetch, url: string, init: RequestInit, body: Record<string, unknown>, fallback = spareFromEnv()) {
  const post = () => fetchImpl(url, { ...init, body: JSON.stringify(body), redirect: "manual", method: "POST" });
  const first = await post();
  if (([401, 402, 403, 404, 429].includes(first.status) || first.status >= 500) && fallback && fallback !== body.model) {
    await first.body?.cancel();
    body.model = fallback;
    return post();
  }
  if (first.status === 400 || first.status === 422) {
    const reason = (await first.text()).slice(0, 4096);
    if (fallback && fallback !== body.model && trainingRefused(reason)) {
      body.model = fallback;
      return post();
    }
    const fields = ["temperature", "max_tokens"].filter(key => key in body && reason.includes(key));
    if (fields.length) {
      for (const key of fields) delete body[key];
      return post();
    }
  }
  return first;
}

export function openAiCompatible(cfg: { baseUrl: string; apiKey: string; model: string; extraHeaders?: Record<string, string> }, fetchImpl: typeof fetch = fetch): AiProvider {
  const url = `${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  return {
    name: "openai-compatible",
    model: cfg.model,
    async complete(req, opts) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), opts?.timeoutMs ?? 25_000);
      try {
        const res = await postCompletion(fetchImpl, url, {
          headers: { ...modelHeaders(cfg.baseUrl, cfg.extraHeaders, req.feature), "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
          signal: ctl.signal,
        }, { model: cfg.model, stream: false, temperature: 0.4, messages: [{ role: "system", content: req.system }, { role: "user", content: req.prompt }] });
        if (isRedirect(res)) throw new AiProviderError("redirect refused");
        if (!res.ok) throw new AiProviderError(`HTTP ${res.status}`);
        const data = (await res.json()) as { choices?: { message?: { content?: unknown } }[] };
        const text = data.choices?.[0]?.message?.content;
        if (typeof text !== "string" || !text.trim()) throw new AiProviderError("empty answer");
        return text;
      } catch (e) {
        if (e instanceof AiProviderError) throw e;
        throw new AiProviderError((e as Error)?.name === "AbortError" ? "timeout" : "network error");
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function providerFromEnv(env: NodeJS.ProcessEnv = process.env): AiProvider {
  const { AI_BASE_URL: baseUrl, AI_API_KEY: apiKey, AI_MODEL: model } = env;
  const broken = (name: string, why: string): AiProvider => ({
    name,
    model: "",
    async complete() {
      throw new AiProviderError(why);
    },
  });
  if (env.AI_PROVIDER === "demo") return demoProvider;
  if (baseUrl && apiKey && model) {
    const use = allowedModels(env, model, env.AI_FALLBACK_MODEL);
    if (!use) return broken("misconfigured", "the model trains on requests and no spare model is set (see AI_SAMPLE_DATA)");
    if (!isSafeBaseUrl(baseUrl, env)) return broken("misconfigured", "AI_BASE_URL must be https (http is only allowed for localhost)");
    const extraHeaders = parseExtraHeaders(env.AI_EXTRA_HEADERS);
    if (!extraHeaders) return broken("misconfigured", "AI_EXTRA_HEADERS must be a JSON object of simple header names and string values");
    return openAiCompatible({ baseUrl, apiKey, model: use.model, extraHeaders });
  }
  if (baseUrl || apiKey || model) return broken("misconfigured", "AI_BASE_URL, AI_API_KEY and AI_MODEL must all be set");
  return env.NODE_ENV === "production" ? broken("unconfigured", "AI is not configured on this server") : demoProvider;
}

// ---------------------------------------------------------------------------------------------
// Demo provider: deterministic, no network. It follows the same contract a real model is asked to follow.
// ---------------------------------------------------------------------------------------------
const FEE_TEMPLATE = "Namaste. This is a gentle reminder from Gaurav Classes that the fee of {amount} for {student} ({batch}) is pending. Please pay at the centre or by UPI whenever convenient. Thank you for your support.";

const words = (s: string) => s.match(/[\p{L}\p{N}]+/gu) ?? [];
const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

type DemoMcq = { type: "mcq_single"; body: string; options: string[]; answer: number[]; explanation: string; difficulty: string };

/** Fill-in-the-blank questions made from the notes themselves: realistic, grounded in the text, and repeatable. */
export function demoMcqs(notes: string, count: number, difficulty: string): DemoMcq[] {
  const sentences = notes
    .split(/(?<=[.!?।])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => words(s).length >= 6 && words(s).length <= 45);
  const pool = [...new Set(words(notes).filter((w) => w.length >= 5 && !/^\d+$/.test(w)).map((w) => w.toLowerCase()))].sort((a, b) => hash(a) - hash(b));
  const out: DemoMcq[] = [];
  for (const sentence of sentences) {
    if (out.length >= count) break;
    const candidates = words(sentence).slice(2).filter((w) => w.length >= 5 && !/^\d+$/.test(w));
    if (!candidates.length) continue;
    const key = candidates.reduce((best, w) => (w.length > best.length ? w : best));
    const distractors = pool.filter((w) => w !== key.toLowerCase() && !sentence.toLowerCase().includes(w)).slice(0, 3);
    if (distractors.length < 3) continue;
    const at = out.length % 4;
    const options = [...distractors];
    options.splice(at, 0, key.toLowerCase());
    out.push({
      type: "mcq_single",
      body: `Complete the statement: ${sentence.replace(new RegExp(`\\b${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`), "_____")}`,
      options: options.map((o) => o.charAt(0).toUpperCase() + o.slice(1)),
      answer: [at],
      explanation: `From the notes: "${sentence}"`,
      difficulty,
    });
  }
  if (!out.length) {
    out.push({ type: "mcq_single", body: "Which habit helps most when revising a chapter?", options: ["Reading it once", "Solving practice questions and checking mistakes", "Skipping the examples", "Memorising without understanding"], answer: [1], explanation: "Practice with feedback is the most reliable way to revise.", difficulty });
  }
  return out;
}

export const demoProvider: AiProvider = {
  name: "demo",
  model: "demo-canned-v1",
  async complete(req) {
    if (req.feature === "fee_reminder") return FEE_TEMPLATE;
    const p = req.payload ?? {};
    return JSON.stringify(demoMcqs(String(p.notes ?? ""), Math.min(Math.max(Number(p.count) || 5, 1), 10), String(p.difficulty ?? "medium")));
  },
};
