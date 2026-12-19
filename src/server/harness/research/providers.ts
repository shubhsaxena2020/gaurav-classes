/**
 * Search and read providers (WP-04, plan A.2). Firecrawl is primary, Jina Reader the free fallback. Our servers never fetch arbitrary
 * URLs: every request goes to a FIXED provider origin, the response is read with a byte cap and a deadline, and redirects are never
 * followed (a 3xx is an error, and its Location is data we ignore). Keys come from the environment only and are never logged.
 * Responses are validated against a strict envelope; a 200 with the wrong shape is a bad_response, not an empty success.
 */
import { NotSentError } from "../runtime/errors";
import { assertEgress, type EgressEndpoint } from "./query";
import { checkUrlSyntax, raceAbort, resolvePublic, SsrfError, type Resolver } from "./ssrf";

export type SearchHit = { url: string; title: string; snippet: string };
export type PageText = { url: string; /** Identity the provider reports for what it actually fetched (H4-13). */ finalUrl: string; title: string; text: string; provider: string };
export type CallOpts = { limit?: number; privateTerms?: readonly string[]; approvedTokens?: readonly string[]; signal?: AbortSignal };
export interface SearchProvider {
  readonly name: string;
  search(query: string, opts: CallOpts & { limit: number }): Promise<SearchHit[]>;
}
export interface ReaderProvider {
  readonly name: string;
  /** `url` must already be vetted (returned by a search tool in this run, SSRF-checked, host admitted). */
  read(url: string, opts?: CallOpts): Promise<PageText>;
}

export class ProviderError extends Error {
  constructor(readonly provider: string, readonly kind: "http" | "redirect" | "too_large" | "bad_response" | "timeout" | "network" | "identity", message: string, readonly status?: number) {
    super(message);
    this.name = "ProviderError";
  }
}

export const MAX_RESPONSE_BYTES = 1_500_000;
export const MAX_PAGE_CHARS = 120_000;
export const MAX_URL_CHARS = 500;
const TIMEOUT_MS = 40_000;
type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

async function readCapped(res: Response, provider: string, cap: number): Promise<string> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap) {
    await res.body?.cancel().catch(() => undefined);
    throw new ProviderError(provider, "too_large", "response too large");
  }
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

type CallSpec = { provider: string; endpoint: EgressEndpoint; url: string; method: "GET" | "POST"; headers: Record<string, string>; body?: Record<string, unknown>; opts?: CallOpts };
/** The single outbound HTTP path for providers. Egress policy runs here, at the sink, on the exact bytes. */
async function call(f: FetchLike, c: CallSpec): Promise<unknown> {
  try {
    assertEgress({ endpoint: c.endpoint, url: c.url, method: c.method, body: c.body, privateTerms: c.opts?.privateTerms, approvedTokens: c.opts?.approvedTokens });
  } catch (e) {
    throw new NotSentError(e instanceof Error ? e.message : "egress denied");
  }
  if (c.opts?.signal?.aborted) throw new NotSentError("run deadline reached before the request");
  const signal = c.opts?.signal ? AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), c.opts.signal]) : AbortSignal.timeout(TIMEOUT_MS);
  let res: Response;
  try {
    res = await f(c.url, { method: c.method, headers: { Accept: "application/json", ...(c.body ? { "Content-Type": "application/json" } : {}), ...c.headers }, body: c.body ? JSON.stringify(c.body) : undefined, redirect: "manual", signal });
  } catch (e) {
    const timeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new ProviderError(c.provider, timeout ? "timeout" : "network", timeout ? "provider timed out" : "provider unreachable");
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => undefined);
    throw new ProviderError(c.provider, "redirect", "provider redirect refused", res.status);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new ProviderError(c.provider, "http", `provider HTTP ${res.status}`, res.status);
  }
  const text = await readCapped(res, c.provider, MAX_RESPONSE_BYTES);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ProviderError(c.provider, "bad_response", "provider returned non-JSON");
  }
}

const bad = (provider: string, what: string): never => {
  throw new ProviderError(provider, "bad_response", `unexpected response: ${what}`);
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");

/** A hit is kept only if its URL is a clean https URL within the length limit. Over-long URLs are dropped, never truncated into a different resource. */
function cleanHits(provider: string, list: unknown, limit: number): SearchHit[] {
  if (!Array.isArray(list)) return bad(provider, "results is not a list");
  const out: SearchHit[] = [];
  for (const r of list) {
    if (!isObj(r) || typeof r.url !== "string" || r.url.length > MAX_URL_CHARS) continue;
    try {
      checkUrlSyntax(r.url);
    } catch {
      continue;
    }
    out.push({ url: r.url, title: text(r.title, 200) || r.url.slice(0, 200), snippet: text(r.description ?? r.snippet ?? r.content, 500) });
    if (out.length >= limit) break;
  }
  return out;
}

/** The URL a provider says it fetched must be the page we asked for (same host and path, ignoring a trailing slash and the fragment). */
export function sameResource(requested: string, reported: string): boolean {
  try {
    const a = new URL(requested);
    const b = new URL(reported);
    const path = (u: URL) => u.pathname.replace(/\/+$/, "");
    return a.protocol === b.protocol && a.hostname.toLowerCase() === b.hostname.toLowerCase() && path(a) === path(b) && a.search === b.search;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Firecrawl (primary)
// ---------------------------------------------------------------------------------------------
export function firecrawl(apiKey: string, f: FetchLike = fetch): SearchProvider & ReaderProvider {
  const headers = { Authorization: `Bearer ${apiKey}` };
  return {
    name: "firecrawl",
    async search(query, opts) {
      const j = await call(f, { provider: "firecrawl", endpoint: "firecrawl.search", url: "https://api.firecrawl.dev/v2/search", method: "POST", headers, body: { query, limit: opts.limit }, opts });
      if (!isObj(j) || j.success === false) return bad("firecrawl", "not a success envelope");
      const data = j.data;
      const list = Array.isArray(data) ? data : isObj(data) ? data.web : undefined;
      return cleanHits("firecrawl", list, opts.limit);
    },
    async read(url, opts) {
      const j = await call(f, { provider: "firecrawl", endpoint: "firecrawl.scrape", url: "https://api.firecrawl.dev/v2/scrape", method: "POST", headers, body: { url, formats: ["markdown"], onlyMainContent: true }, opts });
      if (!isObj(j) || j.success === false || !isObj(j.data)) return bad("firecrawl", "not a success envelope");
      const meta = isObj(j.data.metadata) ? j.data.metadata : {};
      const status = typeof meta.statusCode === "number" ? meta.statusCode : 200;
      if (status < 200 || status >= 300) throw new ProviderError("firecrawl", "identity", `page returned HTTP ${status}`, status);
      const reported = typeof meta.sourceURL === "string" ? meta.sourceURL : typeof meta.url === "string" ? meta.url : url;
      if (!sameResource(url, reported)) throw new ProviderError("firecrawl", "identity", "fetched page identity does not match the request");
      const body = text(j.data.markdown, MAX_PAGE_CHARS);
      if (!body) return bad("firecrawl", "no page text");
      return { url, finalUrl: reported, title: text(meta.title, 200) || url, text: body, provider: "firecrawl" };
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
      const j = await call(f, { provider: "jina", endpoint: "jina.search", url: `https://s.jina.ai/?q=${encodeURIComponent(query)}`, method: "GET", headers, opts });
      if (!isObj(j)) return bad("jina", "not an object");
      return cleanHits("jina", j.data, opts.limit);
    },
    async read(url, opts) {
      const j = await call(f, { provider: "jina", endpoint: "jina.read", url: `https://r.jina.ai/${url}`, method: "GET", headers, opts });
      if (!isObj(j) || !isObj(j.data)) return bad("jina", "not a success envelope");
      const reported = typeof j.data.url === "string" ? j.data.url : url;
      if (!sameResource(url, reported)) throw new ProviderError("jina", "identity", "fetched page identity does not match the request");
      const body = text(j.data.content, MAX_PAGE_CHARS);
      if (!body) return bad("jina", "no page text");
      return { url, finalUrl: reported, title: text(j.data.title, 200) || url, text: body, provider: "jina" };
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

/**
 * Hosts a provider may be asked to read (H4-04). Our DNS check cannot control what the provider's own resolver sees, so until the
 * upstream target contract is verified, reads are limited to this server-owned catalogue of public education sources. Widening it is a
 * deliberate code or deps change (`readHosts`), never a runtime string from a user or a model.
 */
export const DEFAULT_READ_HOSTS: readonly string[] = ["nic.in", "gov.in", "cbse.gov.in", "cisce.org", "icseindia.org", "nios.ac.in", "nta.ac.in", "ugc.gov.in", "ac.in", "edu.in", "wikipedia.org", "khanacademy.org", "britannica.com"];

/** Syntax check with NO I/O: scheme, host shape, admitted host. Throws SsrfError. */
export const checkReadUrlSyntax = (url: string, readHosts: readonly string[] = DEFAULT_READ_HOSTS): URL => checkUrlSyntax(url, { allowHosts: readHosts });

/** DNS check, bounded by the run's cancellation signal. Call only AFTER run membership has been established (H4-05). */
export async function vetReadUrlDns(u: URL, resolver?: Resolver, signal?: AbortSignal): Promise<void> {
  await raceAbort(resolvePublic(u.hostname.replace(/\.$/, ""), resolver, signal), signal);
}
export { SsrfError };
