/** Persistence for sources, citations, run URL admissions and the 24 h provider cache. Memory implementation for tests; Postgres implementation for real use. */
import { sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import type { DB } from "@/db";
import { fromJson, rows, toJsonb } from "../runtime/db";
import type { Citation, ReviewState, StoredSource } from "./citations";

export interface ResearchStore {
  /** Idempotent: the id is derived from (run, url, text digest), so a retry or resume returns the same row (H4-08). */
  putSource(s: Omit<StoredSource, "id">): Promise<StoredSource>;
  getSource(runId: string, id: string): Promise<StoredSource | null>;
  listSources(runId: string): Promise<StoredSource[]>;
  /** Idempotent on (source, quote digest). */
  putCitation(c: Omit<Citation, "id">): Promise<Citation>;
  /** One atomic statement; returns the committed state of the run's citations. */
  markConflicts(runId: string, ids: string[]): Promise<void>;
  listCitations(runId: string): Promise<Citation[]>;
  /** Staff decision, scoped to the run, only from `pending`, and only while the source digest still matches (H4-17). */
  review(runId: string, citationId: string, actorId: string, state: Exclude<ReviewState, "pending">, now: Date): Promise<boolean>;
  /** Run-scoped, bounded, ordered list of URLs a search returned (H4-21). */
  addRunUrls(runId: string, urls: readonly string[]): Promise<void>;
  listRunUrls(runId: string): Promise<string[]>;
  cacheGet<T>(key: string, now: Date): Promise<T | null>;
  cachePut(key: string, value: unknown, now: Date, ttlMs?: number): Promise<boolean>;
  /** Deletes up to `limit` expired cache rows. */
  purgeExpired(now: Date, limit?: number): Promise<number>;
}
export const CACHE_TTL_MS = 24 * 3600_000;
export const CACHE_MAX_BYTES = 400_000;
export const MAX_RUN_URLS = 60;

const uuidFrom = (...parts: string[]): string => {
  const h = createHash("sha256").update(parts.join("\u0000")).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
export const sourceRowId = (runId: string, url: string, textSha256: string): string => `src_${uuidFrom("src", runId, url, textSha256)}`;
export const citationRowId = (sourceId: string, quoteSha256: string): string => `cit_${uuidFrom("cit", sourceId, quoteSha256)}`;
const tooBig = (v: unknown): boolean => JSON.stringify(v).length > CACHE_MAX_BYTES;

export function memoryStore(): ResearchStore & { sources: Map<string, StoredSource>; citations: Map<string, Citation> } {
  const sources = new Map<string, StoredSource>();
  const citations = new Map<string, Citation>();
  const urls = new Map<string, string[]>();
  const cache = new Map<string, { value: string; exp: number }>();
  const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T; // like a database: callers never share row objects
  return {
    sources,
    citations,
    async putSource(s) {
      const id = sourceRowId(s.runId, s.url, s.textSha256);
      if (!sources.has(id)) sources.set(id, { ...s, id });
      return copy(sources.get(id)!);
    },
    async getSource(runId, id) {
      const s = sources.get(id);
      return s && s.runId === runId ? copy(s) : null;
    },
    async listSources(runId) {
      return [...sources.values()].filter((s) => s.runId === runId).map(copy);
    },
    async putCitation(c) {
      const id = citationRowId(c.sourceId, c.quoteSha256);
      if (!citations.has(id)) citations.set(id, { ...c, id });
      return copy(citations.get(id)!);
    },
    async markConflicts(runId, ids) {
      for (const id of ids) {
        const c = citations.get(id);
        if (c && c.runId === runId) c.conflict = true;
      }
    },
    async listCitations(runId) {
      return [...citations.values()].filter((c) => c.runId === runId).map(copy);
    },
    async review(runId, id, actorId, state, now) {
      const c = citations.get(id);
      const src = c && sources.get(c.sourceId);
      if (!c || c.runId !== runId || c.review !== "pending" || !actorId || !src || src.textSha256 !== c.sourceSha256) return false;
      Object.assign(c, { review: state, reviewedBy: actorId, reviewedAt: now.toISOString() });
      return true;
    },
    async addRunUrls(runId, list) {
      const have = urls.get(runId) ?? [];
      for (const u of list) if (have.length < MAX_RUN_URLS && !have.includes(u)) have.push(u);
      urls.set(runId, have);
    },
    async listRunUrls(runId) {
      return [...(urls.get(runId) ?? [])];
    },
    async cacheGet<T>(key: string, now: Date) {
      const e = cache.get(key);
      return e && e.exp > now.getTime() ? (JSON.parse(e.value) as T) : null;
    },
    async cachePut(key, value, now, ttl = CACHE_TTL_MS) {
      if (tooBig(value)) return false;
      cache.set(key, { value: JSON.stringify(value), exp: now.getTime() + ttl });
      return true;
    },
    async purgeExpired(now, limit = 500) {
      let n = 0;
      for (const [k, e] of cache) if (e.exp <= now.getTime() && n < limit) { cache.delete(k); n++; }
      return n;
    },
  };
}

type SrcRow = Record<string, unknown>;
const toSource = (r: SrcRow): StoredSource => ({ id: r.id as string, runId: r.run_id as string, provider: r.provider as string, url: r.url as string, finalUrl: (r.final_url as string | null) ?? (r.url as string), host: r.host as string, title: r.title as string, text: r.body as string, textSha256: r.text_sha256 as string, bytes: Number(r.bytes), fetchedAt: new Date(r.fetched_at as string).toISOString(), injectionSignals: fromJson<string[]>(r.injection_signals) ?? [] });
const toCitation = (r: SrcRow): Citation => ({ id: r.id as string, runId: r.run_id as string, sourceId: r.source_id as string, claim: r.claim as string, quote: r.quote as string, start: Number(r.start_off), end: Number(r.end_off), quoteSha256: r.quote_sha256 as string, sourceSha256: r.source_sha256 as string, key: (r.claim_key as string | null) ?? undefined, value: (r.claim_value as string | null) ?? undefined, qualifiers: fromJson<string[]>(r.qualifiers) ?? [], conflict: r.conflict as boolean, review: r.review as ReviewState, reviewedBy: (r.reviewed_by as string | null) ?? undefined, reviewedAt: r.reviewed_at ? new Date(r.reviewed_at as string).toISOString() : undefined });

export function pgStore(db: Pick<DB, "execute">): ResearchStore {
  return {
    async putSource(s) {
      const id = sourceRowId(s.runId, s.url, s.textSha256);
      await db.execute(sql`insert into harness_sources (id, run_id, provider, url, final_url, host, title, body, text_sha256, bytes, fetched_at, injection_signals) values (${id}, ${s.runId}, ${s.provider}, ${s.url}, ${s.finalUrl ?? s.url}, ${s.host}, ${s.title}, ${s.text}, ${s.textSha256}, ${s.bytes}, ${s.fetchedAt}::timestamptz, ${toJsonb(s.injectionSignals)}) on conflict (id) do nothing`);
      const r = await rows(db, sql`select * from harness_sources where id = ${id} and run_id = ${s.runId}`);
      return toSource(r[0]);
    },
    async getSource(runId, id) {
      const r = await rows(db, sql`select * from harness_sources where id = ${id} and run_id = ${runId}`);
      return r[0] ? toSource(r[0]) : null;
    },
    async listSources(runId) {
      return (await rows(db, sql`select * from harness_sources where run_id = ${runId} order by created_at, id`)).map(toSource);
    },
    async putCitation(c) {
      const id = citationRowId(c.sourceId, c.quoteSha256);
      await db.execute(sql`insert into harness_citations (id, run_id, source_id, claim, quote, start_off, end_off, quote_sha256, source_sha256, claim_key, claim_value, qualifiers, conflict, review) values (${id}, ${c.runId}, ${c.sourceId}, ${c.claim}, ${c.quote}, ${c.start}, ${c.end}, ${c.quoteSha256}, ${c.sourceSha256}, ${c.key ?? null}, ${c.value ?? null}, ${toJsonb(c.qualifiers)}, ${c.conflict}, ${c.review}) on conflict (id) do nothing`);
      const r = await rows(db, sql`select * from harness_citations where id = ${id} and run_id = ${c.runId}`);
      return toCitation(r[0]);
    },
    async markConflicts(runId, ids) {
      if (!ids.length) return;
      await db.execute(sql`update harness_citations set conflict = true where run_id = ${runId} and id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`);
    },
    async listCitations(runId) {
      return (await rows(db, sql`select * from harness_citations where run_id = ${runId} order by created_at, id`)).map(toCitation);
    },
    async review(runId, id, actorId, state, now) {
      const r = await rows(db, sql`update harness_citations c set review = ${state}, reviewed_by = ${actorId}::uuid, reviewed_at = ${now.toISOString()}::timestamptz
        where c.id = ${id} and c.run_id = ${runId} and c.review = 'pending'
          and exists (select 1 from harness_sources s where s.id = c.source_id and s.run_id = c.run_id and s.text_sha256 = c.source_sha256)
        returning c.id`);
      return r.length > 0;
    },
    async addRunUrls(runId, urls) {
      for (const u of urls) {
        await db.execute(sql`insert into harness_run_urls (run_id, url, seq) select ${runId}, ${u}, coalesce(max(seq), 0) + 1 from harness_run_urls where run_id = ${runId} having count(*) < ${MAX_RUN_URLS} on conflict (run_id, url) do nothing`);
      }
    },
    async listRunUrls(runId) {
      return (await rows<{ url: string }>(db, sql`select url from harness_run_urls where run_id = ${runId} order by seq`)).map((r) => r.url);
    },
    async cacheGet<T>(key: string, now: Date) {
      const r = await rows<{ value: unknown }>(db, sql`select value from harness_web_cache where cache_key = ${key} and expires_at > ${now.toISOString()}::timestamptz`);
      return r[0] ? fromJson<T>(r[0].value) : null;
    },
    async cachePut(key, value, now, ttl = CACHE_TTL_MS) {
      if (tooBig(value)) return false;
      await db.execute(sql`insert into harness_web_cache (cache_key, value, expires_at) values (${key}, ${toJsonb(value)}, ${new Date(now.getTime() + ttl).toISOString()}::timestamptz) on conflict (cache_key) do update set value = excluded.value, expires_at = excluded.expires_at, created_at = now()`);
      return true;
    },
    async purgeExpired(now, limit = 500) {
      const r = await rows(db, sql`delete from harness_web_cache where cache_key in (select cache_key from harness_web_cache where expires_at <= ${now.toISOString()}::timestamptz limit ${limit}) returning cache_key`);
      return r.length;
    },
  };
}
