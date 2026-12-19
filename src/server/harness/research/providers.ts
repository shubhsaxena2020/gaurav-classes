/**
 * Search and read providers (WP-04, plan A.2). Firecrawl is primary, Jina Reader the free fallback. Our servers never fetch arbitrary
 * URLs: every request goes to a FIXED provider origin, the response is read with a byte cap and a timeout, and redirects are never
 * followed (a 3xx is an error, and its Location is data we ignore). Keys come from the environment only and are never logged.
 */
import { NotSentError } from "../runtime/errors";
import { assertEgress, type EgressEndpoint } from "./query";
import { assertPublicUrl, type Resolver } from "./ssrf";

export type SearchHit = { url: string; title: string; snippet: string };
export type PageText = { url: string; title: string; text: string; provider: string };
export interface SearchProvider {
  readonly name: string;
  search(query: string, opts: { limit: number; privateTerms?: readonly string[] }): Promise<SearchHit[]>;
}
export interface ReaderProvider {
  readonly name: string;
  /** `url` must already be vetted (returned by a search tool, SSRF-checked). */
  read(url: string, opts?: { privateTerms?: readonly string[] }): Promise<PageText>;
}

export class ProviderError extends Error {
  constructor(readonly provider: string, readonly kind: "http" | "redirect" | "too_large" | "bad_response" | "timeout" | "network" | "no_key", message: string, readonly status?: number) {
    super(message);
    this.name = "ProviderError";
  }
}

export const MAX_RESPONSE_BYTES = 1_500_000;
export const MAX_PAGE_CHARS = 120_000;
const TIMEOUT_MS = 40_000;
type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

async function readCapped(res: Response, provider: string, cap: number): Promise<string> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap) throw new ProviderError(provider, "too_large", "response too large");
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      throw new ProviderError(provider, "too_large", "response too large");
    }
    chunks.push(value);
  }
  return new TextDecoder("utf-8").decode(Buffer.concat(chunks));
}

type CallSpec = { provider: string; endpoint: EgressEndpoint; url: string; method: "GET" | "POST"; headers: Record<string, string>; body?: Record<string, unknown>; privateTerms?: readonly string[] };
/** The single outbound HTTP path for providers. Egress policy runs here, at the sink, on the exact bytes. */
async function call(f: FetchLike, c: CallSpec): Promise<unknown> {
  try {
    assertEgress({ endpoint: c.endpoint, url: c.url, method: c.method, body: c.body, privateTerms: c.privateTerms });
  } catch (e) {
    throw new NotSentError(e instanceof Error ? e.message : "egress denied");
  }
  let res: Response;
  try {
    res = await f(c.url, { method: c.method, headers: { Accept: "application/json", ...(c.body ? { "Content-Type": "application/json" } : {}), ...c.headers }, body: c.body ? JSON.stringify(c.body) : undefined, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    const timeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new ProviderError(c.provider, timeout ? "timeout" : "network", timeout ? "provider timed out" : "provider unreachable");
  }
  if (res.status >= 300 && res.status < 400) throw new ProviderError(c.provider, "redirect", "provider redirect refused", res.status);
  const text = await readCapped(res, c.provider, MAX_RESPONSE_BYTES);
  if (!res.ok) throw new ProviderError(c.provider, "http", `provider HTTP ${res.status}`, res.status);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ProviderError(c.provider, "bad_response", "provider returned non-JSON");
  }
}

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const asArray = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null) : []);
const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});

// ---------------------------------------------------------------------------------------------
// Firecrawl (primary)
// ---------------------------------------------------------------------------------------------
export function firecrawl(apiKey: string, f: FetchLike = fetch): SearchProvider & ReaderProvider {
  const headers = { Authorization: `Bearer ${apiKey}` };
  return {
    name: "firecrawl",
    async search(query, opts) {
      const j = obj(await call(f, { provider: "firecrawl", endpoint: "firecrawl.search", url: "https://api.firecrawl.dev/v2/search", method: "POST", headers, body: { query, limit: opts.limit }, privateTerms: opts.privateTerms }));
      const data = obj(j.data);
      const list = Array.isArray(j.data) ? asArray(j.data) : asArray(data.web);
      return list.filter((r) => typeof r.url === "string").map((r) => ({ url: str(r.url, 500), title: str(r.title, 200) || str(r.url, 200), snippet: str(r.description ?? r.snippet, 500) }));
    },
    async read(url, opts) {
      const j = obj(await call(f, { provider: "firecrawl", endpoint: "firecrawl.scrape", url: "https://api.firecrawl.dev/v2/scrape", method: "POST", headers, body: { url, formats: ["markdown"], onlyMainContent: true }, privateTerms: opts?.privateTerms }));
      const d = obj(j.data);
      const text = str(d.markdown, MAX_PAGE_CHARS);
      if (!text) throw new ProviderError("firecrawl", "bad_response", "no page text returned");
      return { url, title: str(obj(d.metadata).title, 200) || url, text, provider: "firecrawl" };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Jina (free fallback). The key is optional for the reader and sent only when present.
// ---------------------------------------------------------------------------------------------
export function jina(apiKey: string | undefined, f: FetchLike = fetch): SearchProvider & ReaderProvider {
  const headers: Record<string, string> = { "X-Retain-Images": "none", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) };
  return {
    name: "jina",
    async search(query, opts) {
      const j = obj(await call(f, { provider: "jina", endpoint: "jina.search", url: `https://s.jina.ai/?q=${encodeURIComponent(query)}`, method: "GET", headers, privateTerms: opts.privateTerms }));
      return asArray(j.data)
        .filter((r) => typeof r.url === "string")
        .slice(0, opts.limit)
        .map((r) => ({ url: str(r.url, 500), title: str(r.title, 200) || str(r.url, 200), snippet: str(r.description ?? r.content, 500) }));
    },
    async read(url, opts) {
      const j = obj(await call(f, { provider: "jina", endpoint: "jina.read", url: `https://r.jina.ai/${url}`, method: "GET", headers, privateTerms: opts?.privateTerms }));
      const d = obj(j.data);
      const text = str(d.content, MAX_PAGE_CHARS);
      if (!text) throw new ProviderError("jina", "bad_response", "no page text returned");
      return { url, title: str(d.title, 200) || url, text, provider: "jina" };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Composition: primary then fallback; the key is read from the environment only
// ---------------------------------------------------------------------------------------------
export type Providers = { search: SearchProvider[]; read: ReaderProvider[] };
export function providersFromEnv(env: Record<string, string | undefined> = process.env, f: FetchLike = fetch): Providers {
  const search: SearchProvider[] = [];
  const read: ReaderProvider[] = [];
  if (env.FIRECRAWL_API_KEY) {
    const p = firecrawl(env.FIRECRAWL_API_KEY, f);
    search.push(p);
    read.push(p);
  }
  // Jina Reader works without a key (rate limited); Jina search needs one, so it is a search fallback only with a key.
  const j = jina(env.JINA_API_KEY || undefined, f);
  read.push(j);
  if (env.JINA_API_KEY) search.push(j);
  return { search, read };
}

/** Vets a URL before any provider sees it: syntax + DNS must be public. Throws SsrfError. */
export const vetReadUrl = async (url: string, resolver?: Resolver): Promise<string> => (await assertPublicUrl(url, {}, resolver)).toString();
