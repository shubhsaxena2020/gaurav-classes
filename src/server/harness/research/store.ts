/** Persistence for sources, citations and the 24 h provider cache. Memory implementation for tests; Postgres implementation for real use. */
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { DB } from "@/db";
import { fromJson, rows, toJsonb } from "../runtime/db";
import type { Citation, ReviewState, StoredSource } from "./citations";

export interface ResearchStore {
  putSource(s: Omit<StoredSource, "id">): Promise<StoredSource>;
  getSource(id: string): Promise<StoredSource | null>;
  listSources(runId: string): Promise<StoredSource[]>;
  putCitation(c: Omit<Citation, "id">): Promise<Citation>;
  markConflict(ids: string[]): Promise<void>;
  listCitations(runId: string): Promise<Citation[]>;
  /** Staff decision. Only a real actor id may review. */
  review(citationId: string, actorId: string, state: Exclude<ReviewState, "pending">, now: Date): Promise<boolean>;
  cacheGet<T>(key: string, now: Date): Promise<T | null>;
  cachePut(key: string, value: unknown, now: Date, ttlMs?: number): Promise<void>;
}
export const CACHE_TTL_MS = 24 * 3600_000;
export const newSourceRowId = (): string => `src_${randomUUID()}`;
const newCitationId = (): string => `cit_${randomUUID()}`;

export function memoryStore(): ResearchStore & { sources: Map<string, StoredSource>; citations: Map<string, Citation> } {
  const sources = new Map<string, StoredSource>();
  const citations = new Map<string, Citation>();
  const cache = new Map<string, { value: unknown; exp: number }>();
  return {
    sources,
    citations,
    async putSource(s) {
      const row = { ...s, id: newSourceRowId() };
      sources.set(row.id, row);
      return row;
    },
    async getSource(id) {
      return sources.get(id) ?? null;
    },
    async listSources(runId) {
      return [...sources.values()].filter((s) => s.runId === runId);
    },
    async putCitation(c) {
      const row = { ...c, id: newCitationId() };
      citations.set(row.id, row);
      return row;
    },
    async markConflict(ids) {
      for (const id of ids) {
        const c = citations.get(id);
        if (c) c.conflict = true;
      }
    },
    async listCitations(runId) {
      return [...citations.values()].filter((c) => c.runId === runId);
    },
    async review(id, actorId, state, now) {
      const c = citations.get(id);
      if (!c || !actorId) return false;
      Object.assign(c, { review: state, reviewedBy: actorId, reviewedAt: now.toISOString() });
      return true;
    },
    async cacheGet<T>(key: string, now: Date) {
      const e = cache.get(key);
      return e && e.exp > now.getTime() ? (e.value as T) : null;
    },
    async cachePut(key, value, now, ttl = CACHE_TTL_MS) {
      cache.set(key, { value, exp: now.getTime() + ttl });
    },
  };
}

type SrcRow = Record<string, unknown>;
const toSource = (r: SrcRow): StoredSource => ({ id: r.id as string, runId: r.run_id as string, provider: r.provider as string, url: r.url as string, host: r.host as string, title: r.title as string, text: r.body as string, textSha256: r.text_sha256 as string, bytes: Number(r.bytes), fetchedAt: new Date(r.fetched_at as string).toISOString(), injectionSignals: fromJson<string[]>(r.injection_signals) ?? [] });
const toCitation = (r: SrcRow): Citation => ({ id: r.id as string, runId: r.run_id as string, sourceId: r.source_id as string, claim: r.claim as string, quote: r.quote as string, start: Number(r.start_off), end: Number(r.end_off), quoteSha256: r.quote_sha256 as string, sourceSha256: r.source_sha256 as string, key: (r.claim_key as string | null) ?? undefined, value: (r.claim_value as string | null) ?? undefined, qualifiers: fromJson<string[]>(r.qualifiers) ?? [], conflict: r.conflict as boolean, review: r.review as ReviewState, reviewedBy: (r.reviewed_by as string | null) ?? undefined, reviewedAt: r.reviewed_at ? new Date(r.reviewed_at as string).toISOString() : undefined });

export function pgStore(db: Pick<DB, "execute">): ResearchStore {
  return {
    async putSource(s) {
      const id = newSourceRowId();
      await db.execute(sql`insert into harness_sources (id, run_id, provider, url, host, title, body, text_sha256, bytes, fetched_at, injection_signals) values (${id}, ${s.runId}, ${s.provider}, ${s.url}, ${s.host}, ${s.title}, ${s.text}, ${s.textSha256}, ${s.bytes}, ${s.fetchedAt}::timestamptz, ${toJsonb(s.injectionSignals)})`);
      return { ...s, id };
    },
    async getSource(id) {
      const r = await rows(db, sql`select * from harness_sources where id = ${id}`);
      return r[0] ? toSource(r[0]) : null;
    },
    async listSources(runId) {
      return (await rows(db, sql`select * from harness_sources where run_id = ${runId} order by created_at, id`)).map(toSource);
    },
    async putCitation(c) {
      const id = newCitationId();
      await db.execute(sql`insert into harness_citations (id, run_id, source_id, claim, quote, start_off, end_off, quote_sha256, source_sha256, claim_key, claim_value, qualifiers, conflict, review) values (${id}, ${c.runId}, ${c.sourceId}, ${c.claim}, ${c.quote}, ${c.start}, ${c.end}, ${c.quoteSha256}, ${c.sourceSha256}, ${c.key ?? null}, ${c.value ?? null}, ${toJsonb(c.qualifiers)}, ${c.conflict}, ${c.review})`);
      return { ...c, id };
    },
    async markConflict(ids) {
      for (const id of ids) await db.execute(sql`update harness_citations set conflict = true where id = ${id}`);
    },
    async listCitations(runId) {
      return (await rows(db, sql`select * from harness_citations where run_id = ${runId} order by created_at, id`)).map(toCitation);
    },
    async review(id, actorId, state, now) {
      const r = await rows(db, sql`update harness_citations set review = ${state}, reviewed_by = ${actorId}::uuid, reviewed_at = ${now.toISOString()}::timestamptz where id = ${id} returning id`);
      return r.length > 0;
    },
    async cacheGet<T>(key: string, now: Date) {
      const r = await rows<{ value: unknown }>(db, sql`select value from harness_web_cache where cache_key = ${key} and expires_at > ${now.toISOString()}::timestamptz`);
      return r[0] ? fromJson<T>(r[0].value) : null;
    },
    async cachePut(key, value, now, ttl = CACHE_TTL_MS) {
      await db.execute(sql`insert into harness_web_cache (cache_key, value, expires_at) values (${key}, ${toJsonb(value)}, ${new Date(now.getTime() + ttl).toISOString()}::timestamptz) on conflict (cache_key) do update set value = excluded.value, expires_at = excluded.expires_at, created_at = now()`);
    },
  };
}
