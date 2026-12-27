import { readJsonBounded } from "../testgen/web";
import { publicUrl } from "./web-fetch";
import { official } from "./web-reader";

type Hit = { url: string; title: string; official: boolean };

export async function search(query: string, signal?: AbortSignal) {
  const fire = process.env.FIRECRAWL_API_KEY?.trim();
  const jina = process.env.JINA_API_KEY?.trim();
  // Firecrawl's anonymous trial is rate limited and unavailable on some networks.
  const providers = [
    ...(fire ? [{ firecrawl: true, key: fire }] : []),
    ...(jina ? [{ firecrawl: false, key: jina }] : []),
    ...(!fire ? [{ firecrawl: true, key: "" }] : []),
  ];
  let connected = false;
  for (const { firecrawl, key } of providers) {
    signal?.throwIfAborted();
    try {
      const timeout = AbortSignal.timeout(8000);
      const url = firecrawl ? "https://api.firecrawl.dev/v2/search" : "https://s.jina.ai/?q=" + encodeURIComponent(query);
      const response = await fetch(url, {
        method: firecrawl ? "POST" : "GET", redirect: "error",
        headers: { Accept: "application/json", ...(key && { Authorization: "Bearer " + key }),
          ...(firecrawl ? { "Content-Type": "application/json" } : { "X-Respond-With": "no-content" }) },
        body: firecrawl ? JSON.stringify({ query, limit: 8 }) : undefined,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!response.ok) {
        await response.body?.cancel();
        continue;
      }
      const data = await readJsonBounded<{ success?: boolean; data?: unknown[] | { web?: unknown[] } }>(response);
      const rows = Array.isArray(data.data) ? data.data : data.data?.web;
      if (data.success === false || !Array.isArray(rows)) continue;
      connected = true;
      const hits = new Map<string, Hit>();
      for (const row of rows.slice(0, 20)) {
        if (!row || typeof row !== "object" || !("url" in row) || typeof row.url !== "string" || row.url.length > 700) continue;
        try {
          const u = publicUrl(row.url);
          const title = "title" in row && typeof row.title === "string" ? row.title.slice(0, 140) : u.hostname;
          hits.set(u.href, { url: u.href, title, official: official(u.hostname) });
        } catch { /* Skip unsafe links. DNS is checked at read time. */ }
      }
      if (hits.size) return [...hits.values()].sort((a, b) => Number(b.official) - Number(a.official)).slice(0, 6);
    } catch { signal?.throwIfAborted(); }
  }
  return connected ? [] : null;
}
