/**
 * WP-04 research pipeline: search -> read -> quarantined extraction -> citation verification -> reviewable brief.
 *
 * Invariants (each has a test):
 *  - queries are public-only (allowlist vocabulary, query.ts) and the EXACT serialized text is what is sent, per provider (H4-06);
 *  - a page is only read if a search in THIS run returned its exact URL, checked BEFORE any DNS lookup (H4-05), the host is in the
 *    server-owned catalogue (H4-04) and the target components are admitted (checkReadTarget);
 *  - every provider call is reserved against the WP-02 ledger before it leaves (spend.ts); a cache hit costs nothing;
 *  - after each provider response `checkpoint()` re-checks fence, gate and authority BEFORE anything is stored (H4-08);
 *  - writes are idempotent (deterministic row ids), so a retry or resume cannot duplicate sources or citations;
 *  - page text is stored as untrusted data and handed only to the tool-less reader; the pipeline has no domain-write path at all;
 *  - the brief says "quoted from source X" and every citation starts `pending` staff review.
 */
import { createHash } from "node:crypto";
import { NotSentError, StopSignal } from "../runtime/errors";
import type { OutboundSerializer } from "../core/contract";
import { buildBrief, injectionSignals, markConflicts, sha256Hex, verifyCitation, type Brief, type Citation, type Rejected, type StoredSource } from "./citations";
import { ProviderError, MAX_PAGE_CHARS, checkReadUrlSyntax, sameResource, vetReadUrlDns, DEFAULT_READ_HOSTS, type ReaderProvider, type SearchHit, type SearchProvider } from "./providers";
import { POLICY_VERSION, buildPublicQuery, checkReadTarget, type PublicQuerySpec } from "./query";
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
  /** Reserves one model call per reader attempt. A reader model without this is never called. */
  modelSpend?: WebSpend;
  serializer?: OutboundSerializer;
  /** Student and guardian names loaded server-side: an extra deny list on top of the allowlist vocabulary. */
  privateTerms?: readonly string[];
  /** Server-approved extra topic tokens (lower-case), e.g. from the centre syllabus table. */
  approvedTokens?: readonly string[];
  /** Server-owned host catalogue for reads. Default: DEFAULT_READ_HOSTS. */
  readHosts?: readonly string[];
  /** Run deadline / cancellation: bounds DNS, HTTP and the reader. */
  signal?: AbortSignal;
  /** StepCtx.checkpoint: re-checks fence, gate and authority; throws a StopSignal. Called after every provider response, before storing. */
  checkpoint?: () => Promise<void>;
  now?: () => Date;
  resolver?: Resolver;
};
const nowOf = (d: ResearchDeps): Date => (d.now ?? (() => new Date()))();
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
/** Search keys are case-insensitive (the query is public vocabulary); read keys keep the exact URL, case included (H4-12). */
export const cacheKey = (provider: string, kind: "search" | "read", opts: unknown, input: string): string => sha(`${POLICY_VERSION}|${provider}|${kind}|${JSON.stringify(opts)}|${kind === "search" ? input.toLowerCase().replace(/\s+/g, " ").trim() : input}`);

/** Bounded, non-leaking error code for results and logs (H4-20). */
export function errCode(e: unknown): string {
  if (e instanceof ProviderError) return `${e.provider}:${e.kind}${e.status ? `:${e.status}` : ""}`;
  if (e instanceof NotSentError) return "not_sent";
  if (e instanceof SsrfError) return `url:${e.code}`;
  return "internal_error";
}

export const NO_KEY_MESSAGE = "Web research is not available because no search provider key is configured. Add your own sources by uploading them instead.";

export type SearchResult =
  | { status: "ok"; hits: SearchHit[]; cached: boolean; provider: string; webCalls: number; errors: string[] }
  | { status: "refused"; reason: string; webCalls: number }
  | { status: "unavailable"; reason: string; webCalls: number };

const cacheRead = async <T>(d: ResearchDeps, key: string): Promise<T | null> => {
  try {
    return await d.store.cacheGet<T>(key, nowOf(d));
  } catch {
    return null; // a failing cache is a miss, never a provider failure
  }
};
const cacheWrite = async (d: ResearchDeps, key: string, value: unknown): Promise<void> => {
  try {
    await d.store.cachePut(key, value, nowOf(d));
  } catch {
    /* best effort: a storage failure must not trigger a second paid call */
  }
};

export async function searchWeb(d: ResearchDeps, spec: PublicQuerySpec, limit = 4): Promise<SearchResult> {
  if (!d.search.length) return { status: "unavailable", reason: NO_KEY_MESSAGE, webCalls: 0 };
  const lim = Math.max(1, Math.min(6, Math.floor(limit)));
  const errors: string[] = [];
  let webCalls = 0;
  for (const p of d.search) {
    // The serializer authorises THIS provider; the text it returns is exactly what is sent (H4-06).
    const q = buildPublicQuery(spec, { provider: p.name, serializer: d.serializer, privateTerms: d.privateTerms, approvedTokens: d.approvedTokens });
    if (!q.ok) return { status: "refused", reason: q.reason, webCalls };
    const sendText = q.serialized.parts[0].text;
    const key = cacheKey(p.name, "search", { limit: lim }, sendText);
    const hit = await cacheRead<SearchHit[]>(d, key);
    if (hit) {
      try {
        await d.store.addRunUrls(d.runId, hit.map((h) => h.url));
      } catch {
        return { status: "unavailable", reason: "storage_error", webCalls };
      }
      return { status: "ok", hits: hit.slice(0, lim), cached: true, provider: p.name, webCalls, errors };
    }
    let hits: SearchHit[];
    try {
      webCalls += 1;
      hits = await d.spend.paid(1, () => p.search(sendText, { limit: lim, privateTerms: d.privateTerms, approvedTokens: d.approvedTokens, signal: d.signal }));
      await d.checkpoint?.();
    } catch (e) {
      if (e instanceof StopSignal) throw e;
      if (e instanceof NotSentError) {
        webCalls -= 1;
        return { status: "refused", reason: errCode(e), webCalls };
      }
      errors.push(errCode(e));
      continue;
    }
    const clean = hits.slice(0, lim);
    await cacheWrite(d, key, clean);
    try {
      await d.store.addRunUrls(d.runId, clean.map((h) => h.url));
    } catch {
      return { status: "unavailable", reason: "storage_error", webCalls };
    }
    return { status: "ok", hits: clean, cached: false, provider: p.name, webCalls, errors };
  }
  return { status: "unavailable", reason: `Search failed on every provider (${errors.join(", ")}).`, webCalls };
}

export type PageReadResult =
  | { status: "ok"; source: StoredSource; cached: boolean; webCalls: number }
  | { status: "refused"; reason: string; webCalls: number }
  | { status: "unavailable"; reason: string; webCalls: number };

type PageEnvelope = { url: string; finalUrl: string; title: string; text: string; provider: string; fetchedAt: string; sha256: string };
const validEnvelope = (e: PageEnvelope | null, url: string): e is PageEnvelope => !!e && e.url === url && typeof e.text === "string" && sha256Hex(e.text) === e.sha256 && sameResource(url, e.finalUrl);

export async function readPage(d: ResearchDeps, rawUrl: string): Promise<PageReadResult> {
  if (!d.read.length) return { status: "unavailable", reason: NO_KEY_MESSAGE, webCalls: 0 };
  // 1. syntax and host catalogue: no I/O
  let u: URL;
  try {
    u = checkReadUrlSyntax(rawUrl, d.readHosts ?? DEFAULT_READ_HOSTS);
  } catch (e) {
    return { status: "refused", reason: `URL refused (${errCode(e)})`, webCalls: 0 };
  }
  const url = u.toString();
  // 2. run membership BEFORE any DNS (H4-05): the exact URL a search in this run returned
  let admitted = false;
  try {
    admitted = (await d.store.listRunUrls(d.runId)).includes(rawUrl);
  } catch {
    return { status: "unavailable", reason: "storage_error", webCalls: 0 };
  }
  if (!admitted) return { status: "refused", reason: "URL refused: it was not returned by a search in this run", webCalls: 0 };
  // 3. target components, then DNS (bounded by the run deadline)
  const tgt = checkReadTarget(url);
  if (tgt) return { status: "refused", reason: `URL refused (${tgt})`, webCalls: 0 };
  try {
    await vetReadUrlDns(u, d.resolver, d.signal);
  } catch (e) {
    return { status: "refused", reason: `URL refused (${errCode(e)})`, webCalls: 0 };
  }
  const errors: string[] = [];
  let webCalls = 0;
  for (const p of d.read) {
    const key = cacheKey(p.name, "read", {}, url);
    let env = await cacheRead<PageEnvelope>(d, key);
    if (env && !validEnvelope(env, url)) env = null; // a malformed or mismatched cache entry is a miss
    const cached = !!env;
    if (!env) {
      try {
        webCalls += 1;
        const r = await d.spend.paid(1, () => p.read(url, { privateTerms: d.privateTerms, signal: d.signal }));
        await d.checkpoint?.();
        const text = r.text.replace(/\u0000/g, "").slice(0, MAX_PAGE_CHARS);
        env = { url, finalUrl: r.finalUrl, title: r.title, text, provider: r.provider, fetchedAt: nowOf(d).toISOString(), sha256: sha256Hex(text) };
      } catch (e) {
        if (e instanceof StopSignal) throw e;
        if (e instanceof NotSentError) {
          webCalls -= 1;
          return { status: "refused", reason: errCode(e), webCalls };
        }
        errors.push(errCode(e));
        continue;
      }
      await cacheWrite(d, key, env);
    }
    try {
      const source = await d.store.putSource({ runId: d.runId, provider: env.provider, url, finalUrl: env.finalUrl, host: u.hostname, title: env.title.slice(0, 300), text: env.text, textSha256: env.sha256, bytes: Buffer.byteLength(env.text, "utf8"), fetchedAt: env.fetchedAt, injectionSignals: injectionSignals(env.text) });
      return { status: "ok", source, cached, webCalls };
    } catch {
      return { status: "unavailable", reason: "storage_error", webCalls };
    }
  }
  return { status: "unavailable", reason: `Reading failed on every provider (${errors.join(", ")}).`, webCalls };
}

/** Quarantined extraction + deterministic verification + persistence + conflict marking for one stored source. */
export async function extractCitations(d: ResearchDeps, source: StoredSource, question: string): Promise<{ citations: Citation[]; rejected: Rejected[]; readerError?: string }> {
  const claims = d.readerModel
    ? await quarantinedRead(d.readerModel, source, question, { serializer: d.serializer, privateTerms: d.privateTerms, approvedTokens: d.approvedTokens, modelSpend: d.modelSpend, signal: d.signal })
    : ({ ok: true, claims: extractiveRead(source, question) } as const);
  if (!claims.ok) return { citations: [], rejected: [], readerError: claims.reason };
  const sources = new Map((await d.store.listSources(d.runId)).map((s) => [s.id, s]));
  const mine: string[] = [];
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
    mine.push((await d.store.putCitation(v.citation)).id);
  }
  // Conflicts are grouped by canonical source URL and committed in one statement; what we return is the committed state (H4-16).
  const all = await d.store.listCitations(d.runId);
  const before = new Set(all.filter((c) => c.conflict).map((c) => c.id));
  markConflicts(all, (c) => sources.get(c.sourceId)?.url ?? c.sourceId);
  await d.store.markConflicts(d.runId, all.filter((c) => c.conflict && !before.has(c.id)).map((c) => c.id));
  const committed = new Map((await d.store.listCitations(d.runId)).map((c) => [c.id, c]));
  return { citations: mine.map((id) => committed.get(id)!).filter(Boolean), rejected };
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
    webCalls += r.webCalls;
    if (r.status === "ok") {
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
    webCalls += r.webCalls;
    if (r.status !== "ok") {
      (r.status === "refused" ? refusals : errors).push(r.reason);
      continue;
    }
    if (r.cached) cacheHits += 1;
    sources.push(r.source);
    const ex = await extractCitations(d, r.source, input.topic);
    rejected.push(...ex.rejected);
    if (ex.readerError) errors.push(`reader:${ex.readerError}`);
  }
  const citations = await d.store.listCitations(d.runId);
  const brief = buildBrief(input.topic, sources, citations, [...new Set(citations.filter((c) => c.conflict && c.key).map((c) => c.key!))], rejected.length);
  return { status: "needs_review", brief, webCalls, cacheHits, refusals, errors, rejected };
}

/** URLs a search returned in this run, in the order they were admitted. */
export const allowedUrlList = (d: ResearchDeps): Promise<string[]> => d.store.listRunUrls(d.runId);
