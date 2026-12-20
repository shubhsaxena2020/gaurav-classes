/**
 * Full-text search over what one person may see: their own memory notes and uploads, plus the centre's typed memory (WP-12).
 * Authorisation happens in the WHERE clause before ranking, paging and snippet assembly, so a row someone may not see is never ranked,
 * counted or excerpted. Snippets are bounded and labelled untrusted; they are for display, never for a prompt.
 */
import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import type { Authority } from "../core/contract";
import { memoryAllowed } from "./store";

export type SearchHit = { source: "memory" | "upload"; id: string; title: string; snippet: string; rank: number };

const clean = (s: string) => s.replace(/\[\[|\]\]|[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 200);

export async function searchOwn(db: DB, auth: Authority | null, query: string, opts: { limit?: number; now: Date }): Promise<SearchHit[]> {
  if (!memoryAllowed(auth)) return [];
  const q = query.normalize("NFKC").replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 100);
  if (q.length < 2) return [];
  const limit = Math.min(Math.max(opts.limit ?? 10, 1), 25);
  const res = await db.execute(sql`
    select source, id, title, snippet, rank from (
      select 'memory' as source, m.id as id, m.key as title,
             ts_headline('english', m.value, websearch_to_tsquery('english', ${q}), 'MaxFragments=1,MaxWords=18,MinWords=3,StartSel=[[,StopSel=]]') as snippet,
             ts_rank(m.tsv, websearch_to_tsquery('english', ${q})) as rank
        from harness_memory m
       where m.status = 'active' and m.expires_at > ${opts.now}
         and (m.scope = 'centre' or (m.scope = 'user' and m.owner_actor = ${auth.actorId}::uuid))
         and m.tsv @@ websearch_to_tsquery('english', ${q})
      union all
      select 'upload', u.id, u.name,
             ts_headline('english', left(u.text, 200000), websearch_to_tsquery('english', ${q}), 'MaxFragments=1,MaxWords=18,MinWords=3,StartSel=[[,StopSel=]]'),
             ts_rank(u.tsv, websearch_to_tsquery('english', ${q}))
        from harness_uploads u
       where u.owner_actor = ${auth.actorId}::uuid and u.expires_at > ${opts.now}
         and u.tsv @@ websearch_to_tsquery('english', ${q})
    ) t order by rank desc, id limit ${limit}`);
  const rows = ((res as unknown as { rows?: unknown[] }).rows ?? (res as unknown as unknown[])) as { source: string; id: string; title: string; snippet: string; rank: number | string }[];
  return rows.map((r) => ({ source: r.source as SearchHit["source"], id: r.id, title: clean(r.title), snippet: clean(r.snippet), rank: Number(r.rank) }));
}
