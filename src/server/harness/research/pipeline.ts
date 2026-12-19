/**
 * WP-04 research pipeline: search -> read -> quarantined extraction -> citation verification -> reviewable brief.
 *
 * Invariants (each has a test):
 *  - queries are public-only (query.ts) and pass the serializer; the sink re-checks the exact payload (providers.ts);
 *  - a page is only read if a search in THIS run returned its URL, and it passes the SSRF/DNS vetting first;
 *  - every provider call is reserved against the WP-02 ledger before it leaves (spend.ts); a cache hit costs nothing;
 *  - page text is stored as untrusted data and handed only to the tool-less reader; the pipeline has no domain-write path at all;
 *  - the brief says "quoted from source X" and every citation starts `pending` staff review.
 */
import { createHash } from "node:crypto";
import { NotSentError, StopSignal } from "../runtime/errors";
import type { OutboundSerializer } from "../core/contract";
import { buildBrief, injectionSignals, markConflicts, sha256Hex, verifyCitation, type Brief, type Citation, type Rejected, type StoredSource } from "./citations";
import { ProviderError, vetReadUrl, MAX_PAGE_CHARS, type ReaderProvider, type SearchHit, type SearchProvider } from "./providers";
import { POLICY_VERSION, buildPublicQuery, type PublicQuerySpec } from "./query";
import { extractiveRead, quarantinedRead, type ReaderModel } from "./reader";
import { SsrfError, type Resolver } from "./ssrf";
import type { WebSpend } from "./spend";
import type { ResearchStore } from "./store";

export type ResearchDeps = {
  runId: string;
  search: readonly SearchProvider[];
  read: readonly ReaderProvider[];
  store: ResearchStore;
  spend: WebSpend;
  /** Tool-less reader model. Absent: the deterministic extractive reader is used (no model call at all). */
  readerModel?: ReaderModel;
  serializer?: OutboundSerializer;
  /** Student and guardian names loaded server-side, so a typed name can never reach a query. */
  privateTerms?: readonly string[];
  now?: () => Date;
  resolver?: Resolver;
};
const nowOf = (d: ResearchDeps): Date => (d.now ?? (() => new Date()))();
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
export const cacheKey = (provider: string, kind: "search" | "read", opts: unknown, input: string): string => sha(`${POLICY_VERSION}|${provider}|${kind}|${JSON.stringify(opts)}|${input.toLowerCase().replace(/\s+/g, " ").trim()}`);
const allowKey = (runId: string): string => sha(`allow|${runId}`);

export type SearchResult =
  | { status: "ok"; hits: SearchHit[]; cached: boolean; provider: string; webCalls: number; errors: string[] }
  | { status: "refused"; reason: string }
  | { status: "unavailable"; reason: string };

export const NO_KEY_MESSAGE = "Web research is not available because no search provider key is configured. Add your own sources by uploading them instead.";

/** The URLs a search tool returned in this run. read_page may only open these. */
export async function rememberUrls(d: ResearchDeps, urls: readonly string[]): Promise<void> {
  const have = (await d.store.cacheGet<string[]>(allowKey(d.runId), nowOf(d))) ?? [];
  await d.store.cachePut(allowKey(d.runId), [...new Set([...have, ...urls])].slice(0, 200), nowOf(d));
}
export const isUrlReturned = async (d: ResearchDeps, url: string): Promise<boolean> => ((await d.store.cacheGet<string[]>(allowKey(d.runId), nowOf(d))) ?? []).includes(url);

const errText = (e: unknown): string => (e instanceof ProviderError ? `${e.provider}: ${e.message}` : e instanceof Error ? e.message.slice(0, 120) : "failed");

export async function searchWeb(d: ResearchDeps, spec: PublicQuerySpec, limit = 4): Promise<SearchResult> {
  if (!d.search.length) return { status: "unavailable", reason: NO_KEY_MESSAGE };
  const lim = Math.max(1, Math.min(6, Math.floor(limit)));
  const q = buildPublicQuery(spec, { provider: d.search[0].name, serializer: d.serializer, privateTerms: d.privateTerms });
  if (!q.ok) return { status: "refused", reason: q.reason };
  const errors: string[] = [];
  let webCalls = 0;
  for (const p of d.search) {
    const key = cacheKey(p.name, "search", { limit: lim }, q.query);
    const hit = await d.store.cacheGet<SearchHit[]>(key, nowOf(d));
    if (hit) {
      await rememberUrls(d, hit.map((h) => h.url));
      return { status: "ok", hits: hit, cached: true, provider: p.name, webCalls, errors };
    }
    try {
      webCalls += 1;
      const hits = await d.spend.paid(1, () => p.search(q.query, { limit: lim, privateTerms: d.privateTerms }));
      const clean = hits.filter((h) => { try { return new URL(h.url).protocol === "https:"; } catch { return false; } });
      await d.store.cachePut(key, clean, nowOf(d));
      await rememberUrls(d, clean.map((h) => h.url));
      return { status: "ok", hits: clean, cached: false, provider: p.name, webCalls, errors };
    } catch (e) {
      if (e instanceof StopSignal) throw e;
      if (e instanceof NotSentError) return { status: "refused", reason: errText(e) };
      errors.push(errText(e));
    }
  }
  return { status: "unavailable", reason: `Search failed on every provider (${errors.join("; ")}).` };
}

export type PageReadResult =
  | { status: "ok"; source: StoredSource; cached: boolean; webCalls: number }
  | { status: "refused"; reason: string }
  | { status: "unavailable"; reason: string };

export async function readPage(d: ResearchDeps, rawUrl: string): Promise<PageReadResult> {
  if (!d.read.length) return { status: "unavailable", reason: NO_KEY_MESSAGE };
  let url: string;
  try {
    url = await vetReadUrl(rawUrl, d.resolver);
  } catch (e) {
    return { status: "refused", reason: e instanceof SsrfError ? `URL refused (${e.code})` : "URL refused" };
  }
  if (!(await isUrlReturned(d, rawUrl)) && !(await isUrlReturned(d, url))) return { status: "refused", reason: "URL refused: it was not returned by a search in this run" };
  const errors: string[] = [];
  let webCalls = 0;
  for (const p of d.read) {
    const key = cacheKey(p.name, "read", {}, url);
    let page = await d.store.cacheGet<{ title: string; text: string; provider: string }>(key, nowOf(d));
    const cached = !!page;
    if (!page) {
      try {
        webCalls += 1;
        const r = await d.spend.paid(1, () => p.read(url, { privateTerms: d.privateTerms }));
        page = { title: r.title, text: r.text, provider: r.provider };
        await d.store.cachePut(key, page, nowOf(d));
      } catch (e) {
        if (e instanceof StopSignal) throw e;
        if (e instanceof NotSentError) return { status: "refused", reason: errText(e) };
        errors.push(errText(e));
        continue;
      }
    }
    const text = page.text.replace(/\u0000/g, "").slice(0, MAX_PAGE_CHARS);
    const source = await d.store.putSource({ runId: d.runId, provider: page.provider, url, host: new URL(url).hostname, title: page.title.slice(0, 300), text, textSha256: sha256Hex(text), bytes: Buffer.byteLength(text, "utf8"), fetchedAt: nowOf(d).toISOString(), injectionSignals: injectionSignals(text) });
    return { status: "ok", source, cached, webCalls };
  }
  return { status: "unavailable", reason: `Reading failed on every provider (${errors.join("; ")}).` };
}

/** Quarantined extraction + deterministic verification + persistence + conflict marking for one stored source. */
export async function extractCitations(d: ResearchDeps, source: StoredSource, question: string): Promise<{ citations: Citation[]; rejected: Rejected[]; readerError?: string }> {
  const claims = d.readerModel ? await quarantinedRead(d.readerModel, source, question, { serializer: d.serializer }) : ({ ok: true, claims: extractiveRead(source, question) } as const);
  if (!claims.ok) return { citations: [], rejected: [], readerError: claims.reason };
  const sources = new Map((await d.store.listSources(d.runId)).map((s) => [s.id, s]));
  const citations: Citation[] = [];
  const rejected: Rejected[] = [];
  const seen = new Set<string>();
  for (const c of claims.claims) {
    const v = verifyCitation({ runId: d.runId, sourceId: source.id, ...c }, sources);
    if (!v.ok) {
      rejected.push({ claim: c.claim.slice(0, 120), quote: c.quote.slice(0, 120), sourceId: source.id, reason: v.reason });
      continue;
    }
    if (seen.has(v.citation.quoteSha256)) continue;
    seen.add(v.citation.quoteSha256);
    citations.push(await d.store.putCitation(v.citation));
  }
  const all = await d.store.listCitations(d.runId);
  const before = new Set(all.filter((c) => c.conflict).map((c) => c.id));
  markConflicts(all);
  await d.store.markConflict(all.filter((c) => c.conflict && !before.has(c.id)).map((c) => c.id));
  return { citations, rejected };
}

export type ResearchInput = { topic: string; terms?: readonly string[]; subQuestions?: readonly string[]; maxReads?: number; limit?: number };
export type ResearchResult =
  | { status: "needs_review"; brief: Brief; webCalls: number; cacheHits: number; refusals: string[]; errors: string[]; rejected: Rejected[] }
  | { status: "refused" | "unavailable"; reason: string; webCalls: number };

/** One-shot research over up to 3 public sub-queries. Ends in needs_review: nothing here promotes anything anywhere. */
export async function research(d: ResearchDeps, input: ResearchInput): Promise<ResearchResult> {
  const queries: PublicQuerySpec[] = [{ topic: input.topic, terms: input.terms }, ...(input.subQuestions ?? []).slice(0, 2).map((s) => ({ topic: input.topic, terms: [...(input.terms ?? []), s] }))];
  let webCalls = 0;
  let cacheHits = 0;
  const refusals: string[] = [];
  const errors: string[] = [];
  const hits: SearchHit[] = [];
  for (const spec of queries) {
    const r = await searchWeb(d, spec, input.limit ?? 4);
    if (r.status === "ok") {
      webCalls += r.webCalls;
      if (r.cached) cacheHits += 1;
      errors.push(...r.errors);
      hits.push(...r.hits);
    } else if (r.status === "refused") refusals.push(r.reason);
    else return { status: "unavailable", reason: r.reason, webCalls };
  }
  if (!hits.length) return refusals.length ? { status: "refused", reason: refusals.join(" "), webCalls } : { status: "unavailable", reason: "No search results.", webCalls };
  const urls = [...new Set(hits.map((h) => h.url))].slice(0, Math.max(1, Math.min(3, input.maxReads ?? 2)));
  const sources: StoredSource[] = [];
  const rejected: Rejected[] = [];
  for (const url of urls) {
    const r = await readPage(d, url);
    if (r.status !== "ok") {
      (r.status === "refused" ? refusals : errors).push(r.reason);
      continue;
    }
    webCalls += r.webCalls;
    if (r.cached) cacheHits += 1;
    sources.push(r.source);
    const ex = await extractCitations(d, r.source, input.topic);
    rejected.push(...ex.rejected);
    if (ex.readerError) errors.push(`reader: ${ex.readerError}`);
  }
  const citations = await d.store.listCitations(d.runId);
  const brief = buildBrief(input.topic, sources, citations, [...new Set(citations.filter((c) => c.conflict && c.key).map((c) => c.key!))], rejected.length);
  return { status: "needs_review", brief, webCalls, cacheHits, refusals, errors, rejected };
}

/** URLs a search returned in this run, in the order they were remembered. */
export const allowedUrlList = async (d: ResearchDeps): Promise<string[]> => (await d.store.cacheGet<string[]>(allowKey(d.runId), nowOf(d))) ?? [];
